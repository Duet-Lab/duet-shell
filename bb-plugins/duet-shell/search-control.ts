// One place for everything done to a search page, from the page's form and from `bb duet search`:
// changes go through one queue per page and land on its latest definition, so neither undoes the
// other; one run at a time per page; and each run that ends leaves its results in the ticket.

import type { SearchEvent, SearchRoot, Skipped, SkipReason, FileHits } from "./search-engine.ts";
import { compileQuery } from "./search-pattern.ts";
import { renderReport, type ReportState, type SearchReport } from "./search-report.ts";
import type { createSearchRuns, RunPortion } from "./search-runs.ts";
import { isSearchPage, type IntentTab, type OpenPage, type SearchPage } from "./tabs.ts";

/** A change of some fields of a search; a field left out stays as it is. */
export interface SearchPatch {
  query?: string;
  in?: string[];
  regex?: boolean;
  case?: boolean;
  word?: boolean;
  include?: string[];
  exclude?: string[];
}

export type SearchErrorCode = "not_found" | "search_busy" | "invalid_value" | "pages_unknown";

export class SearchError extends Error {
  readonly code: SearchErrorCode;
  constructor(message: string, code: SearchErrorCode) {
    super(message);
    this.code = code;
  }
}

export interface ControlDeps {
  /** The tabs as Duet has just described them; throws when it didn't answer. */
  freshTabs(): Promise<readonly IntentTab[]>;
  /** Change an open search in its place; returns what is open once it is on disk. */
  updatePage(ticket: string, page: SearchPage): Promise<readonly OpenPage[]>;
  /** The one address of a folder that is there; throws otherwise. */
  folder(address: string): Promise<string>;
  /** Where the places are on this machine; those that aren't are reported as left out. */
  resolve(addresses: readonly string[]): Promise<{ roots: SearchRoot[]; unresolved: Skipped[] }>;
  /** Keep a report in the ticket; returns its address. */
  writeReport(ticket: string, id: string, text: string): Promise<string>;
  /** Tell the windows that the results of a search changed. */
  resultsChanged(ticket: string, id: string): void;
  runs: ReturnType<typeof createSearchRuns>;
  now?: () => Date;
}

export interface RunOutcome {
  runId: string;
  report: SearchReport;
  /** Where the results are kept, or why they aren't. */
  saved: { address: string } | { error: string };
}

/** The search `id` of the tab, as Duet has it now. */
export function searchOf(tab: IntentTab, id: string): SearchPage {
  if (tab.open.length === 0 && tab.errors.length > 0) {
    throw new SearchError(`What is open in ${tab.id} is unknown: ${tab.errors.join(" ")}`, "pages_unknown");
  }
  const page = tab.open.find((row): row is SearchPage => isSearchPage(row) && row.search === id);
  if (!page) throw new SearchError(`Search ${id} isn't open in ${tab.id}.`, "not_found");
  return page;
}

export function createSearchControl(deps: ControlDeps) {
  const queues = new Map<string, Promise<unknown>>();
  const active = new Map<string, string>();
  const keyOf = (ticket: string, id: string) => `${ticket} ${id}`;

  /** Run `work` after everything queued for this page. */
  function queued<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = queues.get(key) ?? Promise.resolve();
    const next = before.catch(() => {}).then(work);
    queues.set(key, next);
    void next.finally(() => { if (queues.get(key) === next) queues.delete(key); }).catch(() => {});
    return next;
  }

  async function current(ticket: string, id: string): Promise<SearchPage> {
    const tab = (await deps.freshTabs()).find((row) => row.id === ticket);
    if (!tab) throw new SearchError(`${ticket} has no Workspace Tab.`, "not_found");
    return searchOf(tab, id);
  }

  /** Change some fields of an open search. New places must be folders that are there; the others stay as they are. */
  function patch(ticket: string, id: string, change: SearchPatch): Promise<SearchPage> {
    return queued(keyOf(ticket, id), async () => {
      const before = await current(ticket, id);
      let places = before.in;
      if (change.in) {
        if (change.in.length === 0) throw new SearchError("A search needs at least one folder.", "invalid_value");
        places = [];
        for (const address of change.in) {
          const known = before.in.includes(address);
          const one = known ? address : await deps.folder(address).catch((error: unknown) => {
            throw new SearchError(`${address}: ${error instanceof Error ? error.message : String(error)}`, "invalid_value");
          });
          if (!places.includes(one)) places.push(one);
        }
      }
      const next: SearchPage = {
        ...before, ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)), in: places,
      };
      const open = await deps.updatePage(ticket, next);
      const saved = open.find((row): row is SearchPage => isSearchPage(row) && row.search === id);
      if (!saved) throw new SearchError(`Search ${id} was closed meanwhile; nothing was changed.`, "not_found");
      return saved;
    });
  }

  /**
   * Start a run of the search as Duet has it now. One run at a time per page: another start meanwhile
   * is refused with `search_busy`, and nobody's run is stopped. Returns at once with the run's ID;
   * `finished` settles when the run is over and its results are kept, or failed to be.
   */
  async function start(ticket: string, id: string): Promise<{ runId: string; finished: Promise<RunOutcome> }> {
    const key = keyOf(ticket, id);
    if (active.has(key)) throw new SearchError(`Search ${id} is running already. Wait for it, or stop it where it was started.`, "search_busy");
    active.set(key, "starting");
    try {
      // After every change queued before it: the run looks for what was saved.
      const page = await queued(key, () => current(ticket, id));
      const compiled = compileQuery(page);
      if ("error" in compiled) throw new SearchError(compiled.error, "invalid_value");
      const started = (deps.now ?? (() => new Date()))().toISOString();
      const { roots, unresolved } = await deps.resolve(page.in);
      const runId = deps.runs.start(roots, page, unresolved);
      active.set(key, runId);
      const finished = (async (): Promise<RunOutcome> => {
        try {
          const portion = await deps.runs.wait(runId);
          const report = reportOf(page, started, (deps.now ?? (() => new Date()))().toISOString(), portion);
          let saved: RunOutcome["saved"];
          try {
            saved = { address: await deps.writeReport(ticket, id, renderReport(report)) };
            deps.resultsChanged(ticket, id);
          } catch (error) {
            saved = { error: error instanceof Error ? error.message : String(error) };
          }
          return { runId, report, saved };
        } finally {
          active.delete(key);
        }
      })();
      return { runId, finished };
    } catch (error) {
      active.delete(key);
      throw error;
    }
  }

  return { patch, start, isRunning: (ticket: string, id: string) => active.has(keyOf(ticket, id)) };
}

/** A report of what a run found. A stopped run knows only what it saw: no totals, the counts it observed. */
export function reportOf(page: SearchPage, started: string, finished: string, portion: RunPortion): SearchReport {
  const hits: FileHits[] = [];
  const skipped: Skipped[] = [];
  for (const event of portion.events as SearchEvent[]) {
    if (event.type === "hits") hits.push(event.file);
    else skipped.push(event.entry);
  }
  const observed: Partial<Record<SkipReason, number>> = {};
  for (const entry of skipped) observed[entry.reason] = (observed[entry.reason] ?? 0) + 1;
  const state: ReportState = portion.state === "failed" ? "failed" : portion.state === "stopped" ? "stopped"
    : portion.limit ? "limit" : "done";
  return {
    page, started, finished, state,
    filesRead: portion.totals?.filesRead ?? null,
    matches: portion.totals?.matches ?? hits.reduce((sum, file) => sum + file.lines.reduce((n, line) => n + line.count, 0), 0),
    skippedCounts: portion.totals?.skipped ?? observed,
    error: portion.error,
    hits, skipped,
  };
}
