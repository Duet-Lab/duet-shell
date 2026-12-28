import { cliCommand, PluginCliError } from "@get-bb/plugin-sdk";
import { describeSearch, invalid, resolveWorkspace, workspaceOption, type PageDeps } from "./page-cli.ts";
import { SearchError, searchOf, type createSearchControl, type SearchPatch } from "./search-control.ts";
import { compileQuery, splitMasks } from "./search-pattern.ts";
import type { SearchReport } from "./search-report.ts";
import { isSearchPage, type SearchPage } from "./tabs.ts";

/** What the search commands need from the plugin and from Duet. */
export interface SearchCliDeps extends Pick<PageDeps, "tabs" | "callerTab" | "setOpen"> {
  /** The one address of a folder that is there. Throws when there is none. */
  folder(address: string): Promise<string>;
  control: ReturnType<typeof createSearchControl>;
  /** Stop a run: what Ctrl+C on `search run` does. */
  stop(runId: string): void;
  newId(): string;
}

/** Lines of found text that `search run` prints without `--json`; a limit of the output, not of the search. */
export const PRINTED_LINES = 200;
const PRINTED_SKIPPED = 20;
const SEARCH_ID = /^s_[a-z0-9]{6,32}$/;

const onOff = { type: "enum", values: ["on", "off"] } as const;

/**
 * Masks as given: each `--include` holds one or more, separated by commas. One empty value, `--include=""`,
 * clears the list; no flag at all is `undefined`.
 */
function masks(values: readonly string[]): string[] | undefined {
  if (values.length === 0) return undefined;
  const list = values.flatMap(splitMasks);
  for (const mask of list) if (mask.length > 200 || /[\x00-\x1f\x7f]/.test(mask)) invalid(`The mask "${mask}" is not one short line.`);
  return [...new Set(list)];
}

function query(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  if (text.length > 1000 || /[\x00-\x1f\x7f]/.test(text)) invalid("The phrase must be one line of at most 1000 characters.");
  return text;
}

function checkPattern(page: Pick<SearchPage, "query" | "regex" | "case" | "word" | "include" | "exclude">) {
  if (!page.query) return;
  const compiled = compileQuery(page);
  if ("error" in compiled) invalid(`The phrase isn't a pattern the search can use: ${compiled.error}`);
}

function searchId(raw: string): string {
  const id = raw.trim();
  if (!SEARCH_ID.test(id)) invalid(`"${raw}" is not a search ID.`, "Find the IDs with bb duet page list.");
  return id;
}

function fail(error: unknown): never {
  if (error instanceof PluginCliError) throw error;
  if (error instanceof SearchError) {
    throw new PluginCliError(error.message, {
      code: error.code,
      ...(error.code === "search_busy" ? { hint: "Wait for that run to end; nobody's run is stopped." } : {}),
      ...(error.code === "not_found" ? { hint: "Find the open searches with bb duet page list." } : {}),
    });
  }
  throw new PluginCliError(error instanceof Error ? error.message : String(error), { code: "duet_refused" });
}

/** The folders of a search, each checked to be a folder that is there, under its one address, before anything is written. */
async function folders(deps: SearchCliDeps, addresses: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const raw of addresses) {
    const address = raw.trim().replace(/\/+$/, "");
    if (!address.startsWith("@")) invalid(`"${raw}" is not an alpha path.`, "Pass folders such as @ABC001/notes.");
    try {
      const one = await deps.folder(address);
      if (!found.includes(one)) found.push(one);
    } catch (error) {
      throw new PluginCliError(`Nothing changed: ${address}: ${error instanceof Error ? error.message : String(error)}`, {
        code: "not_found", hint: "A search looks in folders that are there.",
      });
    }
  }
  return found;
}

function printReport(report: SearchReport, saved: { address: string } | { error: string }): string {
  const lines: string[] = [];
  const status = report.state === "done" ? "complete" : report.state === "limit" ? "incomplete: stopped at 10,000 matches"
    : report.state === "stopped" ? "incomplete: stopped" : `failed: ${report.error ?? "unknown"}`;
  lines.push(`${describeSearch(report.page)}`,
    `${report.matches} matches in ${report.hits.length} files${report.filesRead === null ? "" : `, ${report.filesRead} files read`} · ${status}`);
  let printed = 0;
  let total = 0;
  if (report.hits.length) lines.push("", "Found:");
  for (const file of report.hits) {
    total += file.lines.length;
    if (printed >= PRINTED_LINES) continue;
    lines.push(file.address);
    for (const hit of file.lines) {
      if (printed >= PRINTED_LINES) break;
      lines.push(`  ${hit.line}: ${hit.text}${hit.count > 1 ? `  (${hit.count} matches)` : ""}`);
      printed++;
    }
  }
  if (total > printed) lines.push(`… ${total - printed} more lines not printed. Use --json, or read the kept results.`);
  const reasons = Object.entries(report.skippedCounts).filter(([, count]) => (count ?? 0) > 0);
  if (reasons.length) {
    lines.push("", "Not searched:");
    for (const [reason, count] of reasons) {
      const names = report.skipped.filter((entry) => entry.reason === reason);
      lines.push(`  ${reason}: ${count}`);
      for (const entry of names.slice(0, PRINTED_SKIPPED)) lines.push(`    ${entry.address}${entry.detail ? ` — ${entry.detail}` : ""}`);
      if ((count ?? 0) > Math.min(names.length, PRINTED_SKIPPED)) lines.push(`    … ${(count ?? 0) - Math.min(names.length, PRINTED_SKIPPED)} more`);
    }
  }
  lines.push("", "address" in saved ? `Kept in ${saved.address}` : `Not kept in the ticket: ${saved.error}`);
  return lines.join("\n");
}

export function searchCliCommands(deps: SearchCliDeps) {
  const workspace = (option: string | undefined, threadId: string | undefined, signal?: AbortSignal) =>
    resolveWorkspace(deps, option, threadId, signal);

  return {
    "search open": cliCommand({
      summary: "Open a search page over folders in a workspace's sidebar, for the person to see.",
      description:
        "Adds a search page to the workspace's sidebar, under the folder its folders share. It doesn't run the search " +
        "and doesn't change the page in front of the person, or their tab. Pass alpha paths of folders that exist. " +
        "Masks: each --include or --exclude takes one or more, separated by commas. Example: " +
        "bb duet search open @ABC001/notes @Lab/docs --query \"Basket\" --include \"*.md\" --exclude \".git,node_modules\"",
      positionals: [{ name: "folder", description: "An alpha path of a folder to search in.", required: true, variadic: true }],
      options: {
        query: { type: "string", description: "What to find; it can be set later with search edit." },
        regex: { type: "boolean", description: "The phrase is a regular expression (JavaScript)." },
        case: { type: "boolean", description: "Match case." },
        word: { type: "boolean", description: "Whole words only, letters and digits of any script." },
        include: { type: "string", repeatable: true, description: "Only files that match these masks, e.g. \"*.md,*.txt\"." },
        exclude: { type: "string", repeatable: true, description: "Leave out files and folders that match these masks, e.g. \".git\"." },
        workspace: workspaceOption,
        json: { type: "boolean", description: "Print the workspace and the search as Duet saved it, as JSON." },
      },
      async run({ options, positionals }, { threadId, signal }) {
        const draft = {
          query: query(options.query) ?? "", regex: options.regex, case: options.case, word: options.word,
          include: masks(options.include) ?? [], exclude: masks(options.exclude) ?? [],
        };
        checkPattern(draft);
        const tab = await workspace(options.workspace, threadId?.trim() || undefined, signal);
        const places = await folders(deps, positionals.folder as string[]);
        const page: SearchPage = { search: deps.newId(), in: places, ...draft };
        let open;
        try {
          open = await deps.setOpen(tab.id, page, true);
        } catch (error) {
          fail(error);
        }
        const saved = open.find((row): row is SearchPage => isSearchPage(row) && row.search === page.search);
        if (!saved) throw new PluginCliError(`Duet didn't keep the search open in ${tab.id}.`, { code: "duet_refused" });
        if (options.json) return { exitCode: 0, stdout: JSON.stringify({ workspace: tab.id, page: saved }) };
        return { exitCode: 0, stdout: `Open in ${tab.id}: ${describeSearch(saved)}` };
      },
    }),
    "search edit": cliCommand({
      summary: "Change what an open search looks for; the fields not given stay as they are.",
      description:
        "Changes the given fields of a search page and keeps the rest as they are now, also what the person changed " +
        "meanwhile. --in replaces the folders (repeat it, one alpha path each); --include and --exclude replace their " +
        "masks, and an empty value clears them; --query \"\" clears the phrase. A closed search stays closed. It doesn't " +
        "run the search. Example: bb duet search edit s_7k2m9q --query \"Cart\" --regex off",
      positionals: [{ name: "id", description: "The search, as bb duet page list shows it.", required: true }],
      options: {
        query: { type: "string", description: "What to find." },
        in: { type: "string", repeatable: true, description: "A folder to search in; repeat for more. Replaces the list." },
        regex: { ...onOff, description: "The phrase is a regular expression: on or off." },
        case: { ...onOff, description: "Match case: on or off." },
        word: { ...onOff, description: "Whole words only: on or off." },
        include: { type: "string", repeatable: true, description: "Masks of the files to search; replaces the list, \"\" clears it." },
        exclude: { type: "string", repeatable: true, description: "Masks to leave out; replaces the list, \"\" clears it." },
        workspace: workspaceOption,
        json: { type: "boolean", description: "Print the workspace and the search as Duet saved it, as JSON." },
      },
      async run({ options, positionals }, { threadId, signal }) {
        const id = searchId(positionals.id as string);
        const flag = (value: "on" | "off" | undefined) => value === undefined ? undefined : value === "on";
        const patch: SearchPatch = Object.fromEntries(Object.entries({
          query: query(options.query), regex: flag(options.regex), case: flag(options.case), word: flag(options.word),
          include: masks(options.include), exclude: masks(options.exclude),
        }).filter(([, value]) => value !== undefined));
        const places = options.in as string[];
        if (places.length === 0 && Object.keys(patch).length === 0) {
          invalid("Nothing to change.", "Pass at least one of --query, --in, --regex, --case, --word, --include, --exclude.");
        }
        const tab = await workspace(options.workspace, threadId?.trim() || undefined, signal);
        let before: SearchPage;
        try {
          before = searchOf(tab, id);
        } catch (error) {
          fail(error);
        }
        if (places.length) patch.in = await folders(deps, places);
        checkPattern({ ...before, ...patch });
        let saved: SearchPage;
        try {
          saved = await deps.control.patch(tab.id, id, patch);
        } catch (error) {
          fail(error);
        }
        if (options.json) return { exitCode: 0, stdout: JSON.stringify({ workspace: tab.id, page: saved }) };
        return { exitCode: 0, stdout: `Changed in ${tab.id}: ${describeSearch(saved)}` };
      },
    }),
    "search run": cliCommand({
      summary: "Run an open search, as its Search button does, and print what it found.",
      description:
        "Runs the search as it is saved and keeps the results in the ticket, searches/<id>.md, where the person's page " +
        "shows them too. One run at a time per search: while one is going, this refuses with search_busy and stops " +
        "nobody's run. Ctrl+C stops this run. Each run replaces the previous report; closing the search page " +
        "deletes it unless the report file is pinned (bb duet page open @ABC001/searches/<id>.md keeps it). It reads the files on the machine of the BB server, and reading a file that a cloud " +
        "drive keeps online only may download it. Prints at most 200 lines found; --json lifts that limit of the " +
        "output, not the limits of the search (10,000 matches; at most 2,000 entries listed per reason left " +
        "unsearched, counted in full). In JSON, check saved to confirm that the report was written, complete for " +
        "whether the search finished, and skippedComplete for whether every entry left unsearched is listed. " +
        "Example: bb duet search run s_7k2m9q",
      positionals: [{ name: "id", description: "The search, as bb duet page list shows it.", required: true }],
      options: {
        workspace: workspaceOption,
        json: { type: "boolean", description: "Print the search, its results and what wasn't searched, as JSON." },
      },
      async run({ options, positionals }, { threadId, signal }) {
        const id = searchId(positionals.id as string);
        const tab = await workspace(options.workspace, threadId?.trim() || undefined, signal);
        let page: SearchPage;
        try {
          page = searchOf(tab, id);
        } catch (error) {
          fail(error);
        }
        if (!page.query) invalid(`Search ${id} has no phrase yet.`, `Set one with bb duet search edit ${id} --query "…".`);
        checkPattern(page);
        signal?.throwIfAborted();
        let started;
        try {
          started = await deps.control.start(tab.id, id);
        } catch (error) {
          fail(error);
        }
        const abort = () => deps.stop(started.runId);
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
        const outcome = await started.finished.finally(() => signal?.removeEventListener("abort", abort));
        const { report, saved } = outcome;
        const exitCode = report.state === "failed" ? 1 : 0;
        if (options.json) {
          const unreachable = (report.skippedCounts.unresolved ?? 0) + (report.skippedCounts.unreadable ?? 0) + (report.skippedCounts.folder ?? 0);
          return {
            exitCode,
            stdout: JSON.stringify({
              workspace: tab.id, page: report.page, state: report.state, complete: report.state === "done",
              someUnreachable: unreachable > 0, truncated: false,
              skippedComplete: Object.entries(report.skippedCounts).every(([reason, count]) =>
                report.skipped.filter((entry) => entry.reason === reason).length >= (count ?? 0)),
              matches: report.matches, filesRead: report.filesRead,
              hits: report.hits, skippedCounts: report.skippedCounts, skipped: report.skipped, error: report.error, saved,
            }),
          };
        }
        return { exitCode, stdout: printReport(report, saved) };
      },
    }),
  };
}
