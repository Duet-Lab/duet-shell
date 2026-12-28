// Search pages in this window: making one, saving what it looks for, and the runs it started.
// A run lives here, not in the page's component, so leaving the page and coming back finds its
// results and a search that is still going. Only the person starts a run.

import type { BbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { intentSubPath } from "./intent-pages";
import type { FileHits, Skipped, SkipReason, SearchTotals } from "./search-engine";
import type { RunState } from "./search-runs";
import type { rpcContract } from "./server";
import type { OpenPage, SearchPage } from "./tabs";

/** The plugin's calls, as `useRpc` gives them. */
export type SearchRpc = ReturnType<typeof useRpc<typeof rpcContract>>;

export function newSearchId(): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `s_${[...bytes].map((byte) => letters[byte % letters.length]).join("")}`;
}

export function showSearch(navigate: Pick<BbNavigate, "toPluginPanel">, intentId: string, id: string) {
  navigate.toPluginPanel("search", { subPath: intentSubPath(intentId, id) });
}

/** Open a new search page over these places and put it in front. Returns the open pages. */
export async function createSearch(
  rpc: SearchRpc, navigate: Pick<BbNavigate, "toPluginPanel">, intentId: string, places: readonly string[],
): Promise<OpenPage[]> {
  const page: SearchPage = {
    search: newSearchId(), in: [...places], query: "", regex: false, case: false, word: false, include: [], exclude: [],
  };
  const { open } = await rpc.call("setPageOpen", { ticket: intentId, page, open: true });
  focusQueryOf.add(page.search);
  showSearch(navigate, intentId, page.search);
  return open;
}

/** Pages whose phrase field takes the cursor when they first show: the ones just made. */
export const focusQueryOf = new Set<string>();

/** A change of some fields of a search, as the plugin's server takes it. */
export type SearchPatch = Partial<Omit<SearchPage, "search">>;

/** The fields of `next` that differ from `before`. */
export function changedFields(before: SearchPage, next: SearchPage): SearchPatch {
  const patch: Record<string, unknown> = {};
  for (const key of ["query", "in", "regex", "case", "word", "include", "exclude"] as const) {
    if (JSON.stringify(before[key]) !== JSON.stringify(next[key])) patch[key] = next[key];
  }
  return patch as SearchPatch;
}

/**
 * Save the fields that changed. The plugin's server puts them on the latest definition, after any change
 * an agent made meanwhile. Returns the search as saved; throws with the reason it isn't.
 */
export async function patchSearch(rpc: SearchRpc, intentId: string, id: string, patch: SearchPatch): Promise<SearchPage> {
  const answer = await rpc.call("patchSearchPage", { ticket: intentId, id, patch });
  if ("error" in answer) throw new Error(answer.error);
  return answer.page;
}

export interface RunView {
  /** Which run of the page this is: a later one replaces it, and the earlier one stops writing. */
  token: object;
  runId: string | null;
  /** What this run looked for: the search as it was saved when the run started. */
  page: SearchPage | null;
  state: RunState | "starting";
  hits: FileHits[];
  skipped: Skipped[];
  totals: SearchTotals | null;
  complete: boolean;
  limit: boolean;
  error: string | null;
  /** Where the results are kept in the ticket, or why they aren't; null until the run is over. */
  saved: { address: string } | { error: string } | null;
  /** For results read back from the ticket: when that run ended. */
  finished?: string;
  /** For results read back from the ticket: all entries left unread by reason, when there are no totals. */
  counts?: Partial<Record<SkipReason, number>>;
}

const runs = new Map<string, RunView>();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };

export const runKey = (intentId: string, id: string) => `${intentId} ${id}`;
export const runOf = (key: string): RunView | undefined => runs.get(key);
export function subscribeRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** How many entries of each reason the run left unread so far. */
export function skippedCounts(run: RunView): Partial<Record<SkipReason, number>> {
  if (run.totals) return run.totals.skipped;
  if (run.counts) return run.counts;
  const counts: Partial<Record<SkipReason, number>> = {};
  for (const entry of run.skipped) counts[entry.reason] = (counts[entry.reason] ?? 0) + 1;
  return counts;
}

const isLive = (run: RunView | undefined) => run?.state === "running" || run?.state === "starting";

/**
 * Show the results the ticket keeps for this search, unless a run of this window is going. Reads only
 * the results file: the folders of the search are read again only when someone runs it.
 */
export async function loadReport(rpc: SearchRpc, intentId: string, id: string): Promise<void> {
  const key = runKey(intentId, id);
  if (isLive(runs.get(key))) return;
  const answer = await rpc.call("searchReport", { ticket: intentId, id });
  if (isLive(runs.get(key))) return;
  if ("missing" in answer) return;
  const token = {};
  if ("error" in answer) {
    runs.set(key, {
      token, runId: null, page: null, state: "failed", hits: [], skipped: [], totals: null, complete: false, limit: false,
      error: answer.error, saved: { address: answer.address },
    });
  } else {
    const { report } = answer;
    runs.set(key, {
      token, runId: null, page: report.page, state: report.state === "limit" ? "done" : report.state, hits: report.hits,
      skipped: report.skipped, limit: report.state === "limit", complete: report.state === "done", error: report.error,
      // A stopped run didn't say how many files it read: no totals, rather than a made-up zero.
      totals: report.filesRead === null ? null : { filesRead: report.filesRead, bytesRead: 0, matches: report.matches,
        filesWithMatches: report.hits.length, skipped: report.skippedCounts },
      counts: report.skippedCounts,
      saved: { address: answer.address }, finished: report.finished,
    });
  }
  emit();
}

const POLL_MS = 200;

/** Start a run of the search as it is saved. `page` is that saved search. */
export async function startRun(rpc: SearchRpc, intentId: string, page: SearchPage): Promise<void> {
  const key = runKey(intentId, page.search);
  const token = {};
  runs.set(key, {
    token, runId: null, page, state: "starting", hits: [], skipped: [], totals: null, complete: false, limit: false, error: null,
    saved: null,
  });
  emit();
  const current = () => { const run = runs.get(key); return run?.token === token ? run : undefined; };
  /** Change this run, if it is still the page's. Each change is a fresh object, so components see it. */
  const update = (change: Partial<RunView>) => {
    const run = current();
    if (!run) return false;
    runs.set(key, { ...run, ...change });
    emit();
    return true;
  };
  let started: { runId: string } | { error: string; code: string };
  try {
    started = await rpc.call("searchStart", { ticket: intentId, id: page.search });
  } catch (error) {
    update({ state: "failed", error: error instanceof Error ? error.message : String(error) });
    return;
  }
  if ("error" in started) { update({ state: "failed", error: started.error }); return; }
  if (!update({ runId: started.runId, state: "running" })) return;
  let cursor = 0;
  let afterEnd = 0;
  while (current()) {
    let portion: Awaited<ReturnType<typeof pollOnce>>;
    try {
      portion = await pollOnce(rpc, started.runId, cursor);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS * 5));
      continue;
    }
    if (!portion) { update({ state: "failed", error: "The search is gone: the plugin may have restarted." }); return; }
    cursor = portion.cursor;
    const run = current();
    if (!run) return;
    const hits = [...run.hits, ...portion.events.flatMap((event) => event.type === "hits" ? [event.file] : [])];
    const skipped = [...run.skipped, ...portion.events.flatMap((event) => event.type === "skipped" ? [event.entry] : [])];
    const still = update({
      hits, skipped, state: portion.state, totals: portion.totals, complete: portion.complete, limit: portion.limit,
      error: portion.error, saved: portion.saved,
    });
    // After the run is over the results are being kept: ask until the server says where they went.
    if (!still || (portion.state !== "running" && portion.saved)) return;
    if (portion.state !== "running" && ++afterEnd > 150) {
      update({ saved: { error: "No word from Duet about keeping the results." } });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

const pollOnce = (rpc: SearchRpc, runId: string, cursor: number) => rpc.call("searchPoll", { runId, cursor });

export function stopRun(rpc: SearchRpc, key: string): void {
  const view = runs.get(key);
  if (!view) return;
  if (view.runId && view.state === "running") void rpc.call("searchStop", { runId: view.runId }).catch(() => {});
}
