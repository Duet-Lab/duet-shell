import { cliCommand, PluginCliError } from "@get-bb/plugin-sdk";
import { focusTicket, isSearchPage, type IntentTab, type OpenPage, type SearchPage } from "./tabs.ts";
import { reportAddress } from "./search-report.ts";

/** What the page commands need from the plugin and from Duet. */
export interface PageDeps {
  /**
   * The tabs as Duet has just described them. Throws a `PluginCliError` when Duet is unavailable or
   * didn't answer this time: an earlier answer may be out of date.
   */
  tabs(): Promise<readonly IntentTab[]>;
  /** The workspace of the calling thread, by its BB section. */
  callerTab(threadId: string, tabs: readonly IntentTab[], signal?: AbortSignal): Promise<string>;
  /** Open or close a page in a workspace's sidebar; a search closes by its ID. Returns what is open once it is on disk. */
  setOpen(ticket: string, page: OpenPage | SearchRef, open: boolean): Promise<readonly OpenPage[]>;
  /** The one address of a file or a folder that is there. Throws when nothing is. */
  existing(address: string): Promise<string>;
  /**
   * Close a search page. Duet deletes its report unless the report itself is pinned in the workspace, and says
   * what it deleted, or why a report that should have gone is still there.
   */
  closeSearch(ticket: string, id: string): Promise<{ open: readonly OpenPage[]; deleted: readonly string[]; deleteError?: string }>;
}

const NOTEPAD_FILE = "Notepad.md";
/** What Duet stores at most. */
const MAX_ADDRESS_LENGTH = 8192;
/** The longest address BB's desktop browser loads; it ignores a longer one without a word. */
export const MAX_BROWSER_URL_LENGTH = 4096;

type Purpose = "open" | "close";
type Kept = Extract<OpenPage, { file: string }> | Extract<OpenPage, { url: string }>;
/** A search page by its ID: what `page close` takes, and how Duet closes it. */
export type SearchRef = { search: string };
type Named = Kept | SearchRef;

const SEARCH_ID = /^s_[a-z0-9]{6,32}$/;

export function invalid(message: string, hint?: string): never {
  throw new PluginCliError(message, { code: "invalid_value", ...(hint ? { hint } : {}) });
}

function detail(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error: /, "");
}

const notepadOf = (ticket: string) => `@${ticket}/${NOTEPAD_FILE}`;
// Duet compares the notepad without regard to case, as it does.
const isNotepad = (ticket: string, page: OpenPage | Named) =>
  "file" in page && page.file.toLowerCase() === notepadOf(ticket).toLowerCase();

/** The pages this command speaks of. Duet may keep other kinds of pages open too. */
const isKept = (page: OpenPage): page is Kept => "file" in page || "url" in page;
const describe = (page: Named) => "search" in page ? `search ${page.search}` : "file" in page ? page.file : page.url;

/** A search page in one line: `search s_7k2m9q "Basket" in @A, @B · regex · include *.md`. */
export function describeSearch(page: SearchPage): string {
  const traits = [
    ...(page.regex ? ["regex"] : []), ...(page.case ? ["match case"] : []), ...(page.word ? ["whole word"] : []),
    ...(page.include.length ? [`include ${page.include.join(", ")}`] : []),
    ...(page.exclude.length ? [`exclude ${page.exclude.join(", ")}`] : []),
  ];
  return [`search ${page.search} ${JSON.stringify(page.query)} in ${page.in.join(", ")}`, ...traits].join(" · ");
}

const webAddress = (value: string) => {
  try {
    return new URL(value).href;
  } catch {
    return null;
  }
};

/**
 * A page as the person keeps it open: a document or a folder by its alpha path, or a website. It is
 * checked here as Duet would check it, so that a bad one stops the command before anything is written.
 * A thread is a page too, but its BB section keeps it, so it is never opened here. A search is named by
 * its ID, to close it; it is opened with `bb duet search open`.
 */
export function parsePage(raw: string, purpose: Purpose = "open"): Named {
  const text = raw.trim();
  if (!text) invalid("A page must not be blank.");
  if (text.length > MAX_ADDRESS_LENGTH) invalid(`A page address is longer than ${MAX_ADDRESS_LENGTH} characters.`);
  // Duet refuses these; a lone surrogate is half a character.
  if (/[\x00-\x1f\x7f]|\p{Surrogate}/u.test(text)) {
    invalid("A page address must be one line of text without control characters.");
  }
  if (text.startsWith("@")) {
    const [head, ...rest] = text.slice(1).split(/[\\/]+/);
    if (!head) invalid(`"${text}" has no project, ticket or repository after the @.`);
    if ([head, ...rest].some((segment) => segment === "." || segment === "..")) {
      invalid(`"${text}" contains . or .. segments.`, "Write the alpha path without them.");
    }
    // One spelling, as Duet writes it: single slashes, none at the end.
    return { file: `@${[head, ...rest.filter(Boolean)].join("/")}` };
  }
  if (SEARCH_ID.test(text)) {
    if (purpose === "open") invalid(`"${text}" is a search.`, "A search page is opened with bb duet search open.");
    return { search: text };
  }
  if (/^thr_[A-Za-z0-9]+$/.test(text)) {
    invalid("A thread is not opened with bb duet page.",
      "A thread's BB section keeps it in its workspace. Start one with bb duet spawn.");
  }
  if (/^[A-Za-z]:[\\/]|^\\\\|^\/|^~\//.test(text)) {
    invalid(`"${text}" is a path on disk.`, "Pass the alpha path of the file, such as @ABC001/Report.md.");
  }
  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      invalid(`"${text}" is not a web address.`);
    }
    if (!url.hostname) invalid(`"${text}" has no host.`);
    if (url.username || url.password) invalid("A web address must not contain a login.");
    const limit = purpose === "open" ? MAX_BROWSER_URL_LENGTH : MAX_ADDRESS_LENGTH;
    if (url.href.length > limit) {
      invalid(`The web address is ${url.href.length} characters long; at most ${limit} can be opened.`,
        purpose === "open" ? "BB's browser doesn't load longer addresses. Find a shorter link to the page." : undefined);
    }
    return { url: url.href };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(text)) invalid(`"${text}" is not a web page.`, "Only http:// and https:// addresses open.");
  invalid(`"${text}" is neither an alpha path nor a web address.`,
    "Pass an alpha path such as @ABC001/Report.md, or a full web address such as https://example.com/.");
}

/**
 * A web page as the tab already keeps it, under every spelling it was saved with: Duet compares whole
 * objects, and an earlier page may lack the trailing slash or carry a scroll.
 */
function asStored(tab: IntentTab, page: Kept): Kept[] {
  if (!("url" in page)) return [page];
  const stored = tab.open.filter((other): other is Kept => "url" in other && webAddress(other.url) === page.url);
  return stored.length ? stored : [page];
}

export const workspaceOption = {
  type: "string",
  description: "Focus ticket of the workspace, e.g. ABC001. Defaults to the calling thread's workspace.",
  aliases: ["tab"],
} as const;

/**
 * The workspace a command acts in: `--workspace`, or the one of the calling thread by its BB section. Refuses a
 * tab Duet doesn't know or one without a section: pages opened there couldn't be seen.
 */
export async function resolveWorkspace(deps: Pick<PageDeps, "tabs" | "callerTab">, option: string | undefined,
  threadId: string | undefined, signal?: AbortSignal): Promise<IntentTab> {
  let explicit: string | undefined;
  if (option !== undefined) {
    explicit = focusTicket(option.trim());
    if (!explicit) invalid(`Invalid --workspace "${option}". Use a focus ticket such as ABC001.`);
  } else if (!threadId) {
    invalid("Outside a BB thread, specify --workspace.");
  }
  const tabs = await deps.tabs();
  const ticket = explicit ?? await deps.callerTab(threadId!, tabs, signal);
  const tab = tabs.find(({ id }) => id === ticket);
  if (!tab) {
    throw new PluginCliError(`${ticket} has no Workspace Tab.`, {
      code: "not_found", hint: "Ask the person to open the ticket from the navigator first.",
    });
  }
  if (tab.sectionId === null) {
    throw new PluginCliError(`The Workspace Tab of ${ticket} can't open: ${tab.errors[0] ?? "it has no BB section."}`, {
      code: "tab_unavailable", hint: "Report this to the user. Pages opened there could not be seen.",
    });
  }
  return tab;
}

export function pageCliCommands(deps: PageDeps) {
  const workspace = (option: string | undefined, threadId: string | undefined, signal?: AbortSignal) =>
    resolveWorkspace(deps, option, threadId, signal);

  /**
   * Duet lists nothing for a ticket or a file it couldn't read, and names the trouble in the tab's errors.
   * An empty list with an error is not known to be empty. A write needs no such check: Duet itself refuses
   * to replace a file it can't read.
   */
  function confirmedOpen(tab: IntentTab): readonly OpenPage[] {
    if (tab.open.length === 0 && tab.errors.length > 0) {
      throw new PluginCliError(`What is open in ${tab.id} is unknown: ${tab.errors.join(" ")}`, {
        code: "pages_unknown", hint: "Report this to the user.",
      });
    }
    return tab.open;
  }

  /**
   * Apply the pages one by one. A failure on the way says what was done before it. Each item is the page
   * as reported and the stored spellings to write: closing one web address may take several.
   */
  async function apply(tab: IntentTab, pages: ReadonlyArray<{ page: Named; writes: readonly Named[] }>, open: boolean,
    signal?: AbortSignal) {
    const lines: string[] = [];
    for (const { page, writes } of pages) {
      try {
        signal?.throwIfAborted();
        if (open && isNotepad(tab.id, page)) {
          lines.push(`Always open in ${tab.id}: ${describe(page)}`);
          continue;
        }
        let now: readonly OpenPage[] = tab.open;
        let consequence = "";
        if (!open && "search" in page) {
          const closed = await deps.closeSearch(tab.id, page.search);
          now = closed.open;
          consequence = closed.deleted.length ? ` · deleted ${closed.deleted.join(", ")}`
            : closed.deleteError ? ` · ${closed.deleteError}` : "";
        } else {
          for (const write of writes) now = await deps.setOpen(tab.id, write, open);
        }
        // The answer is the list on disk; it says what is open, not who opened it. Files are compared as
        // Duet spells them: two names that differ in case are two files on some systems.
        const stated = "search" in page
          ? now.some((other) => isSearchPage(other) && other.search === page.search)
          : "url" in page
          ? now.some((other) => "url" in other && webAddress(other.url) === webAddress(page.url))
          : now.some((other) => "file" in other && other.file === page.file);
        lines.push(`${stated ? "Open" : "Not open"} in ${tab.id}: ${describe(page)}${consequence}`);
      } catch (error) {
        const done = lines.length ? `${lines.join("\n")}\n` : "";
        throw new PluginCliError(`${done}Stopped at ${describe(page)}: ${detail(error)}`, {
          code: error instanceof PluginCliError ? error.code : "duet_refused",
          hint: "The pages listed before the stop are done; the rest were not tried.",
        });
      }
    }
    return lines.join("\n");
  }

  return {
    "page list": cliCommand({
      summary: "List the files, folders, web pages and searches open in a workspace's sidebar.",
      description:
        "Lists the documents, folders and web pages open in the workspace's sidebar: the ticket's notepad, always " +
        "open, then the rest in the order they were opened (the sidebar arranges files as a tree), then the search " +
        "pages with their IDs, what they look for, and the file of their last results. Not listed: the workspace's threads, which their BB section " +
        "keeps, and the web pages built into every sidebar. The workspace in front of the person may be another one. " +
        "Example: bb duet page list",
      options: {
        workspace: workspaceOption,
        json: { type: "boolean", description: "Print the workspace and its pages as JSON." },
      },
      async run({ options }, { threadId, signal }) {
        const tab = await workspace(options.workspace, threadId?.trim() || undefined, signal);
        const seen = new Set<string>();
        const listed = confirmedOpen(tab);
        const searches = listed.filter(isSearchPage);
        const pages: Kept[] = [{ file: notepadOf(tab.id) }, ...listed.filter(isKept).filter((page) => {
          const key = "url" in page ? `url ${webAddress(page.url)}` : `file ${page.file}`;
          if (isNotepad(tab.id, page) || seen.has(key)) return false;
          seen.add(key);
          return true;
        })];
        // The results of a search are named only when the file is there.
        const results = await Promise.all(searches.map((page) =>
          deps.existing(reportAddress(tab.id, page.search)).then((address) => address, () => null)));
        if (options.json) {
          const listedSearches = searches.map((page, at) => results[at] ? { ...page, results: results[at] } : page);
          return { exitCode: 0, stdout: JSON.stringify({ workspace: tab.id, pages: [...pages, ...listedSearches] }) };
        }
        const lines = [...pages.map((page, at) => at === 0 ? `${describe(page)}  (always open)` : describe(page)),
          ...searches.map((page, at) => `${describeSearch(page)}${results[at] ? ` · results ${results[at]}` : ""}`)];
        const note = "Threads and built-in web pages are not listed.";
        return { exitCode: 0, stdout: [`Open in ${tab.id}:`, ...lines, note].join("\n") };
      },
    }),
    "page open": cliCommand({
      summary: "Open files, folders or web pages in a workspace's sidebar, for the person to see.",
      description:
        "Adds each page to the sidebar of the workspace. It doesn't change the page in front of the person, " +
        "or their tab. Pass alpha paths of files or folders that exist, or full http(s) addresses of at most " +
        `${MAX_BROWSER_URL_LENGTH} characters. Every page is checked before any is opened. Reports what is open ` +
        "afterwards, not who opened it. Open what the person needs to look at, not every file you make. " +
        "Example: bb duet page open @ABC001/Report.md https://example.com/",
      positionals: [{ name: "page", description: "An alpha path or a web address.", required: true, variadic: true }],
      options: { workspace: workspaceOption },
      async run({ options, positionals }, { threadId, signal }) {
        // A search is refused by the parser: it is opened with bb duet search open.
        const asked = (positionals.page as string[]).map((raw) => parsePage(raw, "open") as Kept);
        const tab = await workspace(options.workspace, threadId?.trim() || undefined, signal);
        const pages: Array<{ page: Kept; writes: Kept[] }> = [];
        for (const page of asked) {
          if (!("file" in page)) {
            // Already kept under another spelling, it stays as it is: the first spelling is written again.
            pages.push({ page, writes: asStored(tab, page).slice(0, 1) });
            continue;
          }
          try {
            const file = { file: await deps.existing(page.file) };
            pages.push({ page: file, writes: [file] });
          } catch (error) {
            throw new PluginCliError(`Nothing opened: ${detail(error)}`, {
              code: "not_found", hint: "Check the alpha path. Only a file or a folder that is there can be opened.",
            });
          }
        }
        return { exitCode: 0, stdout: await apply(tab, pages, true, signal) };
      },
    }),
    "page close": cliCommand({
      summary: "Close files, folders, web pages or searches in a workspace's sidebar.",
      description:
        "Removes each page from the sidebar of the workspace. The file stays where it is, and it need not exist " +
        "any more. A search page is named by its ID, as page list shows it; closing it deletes its report, " +
        "searches/<id>.md in the ticket, unless that report file is itself pinned in this workspace (pinning a parent " +
        "folder doesn't count). To keep a report, pin it first: bb duet page open @ABC001/searches/<id>.md. A command " +
        "that closes a search and unpins its report at once is refused. The ticket's notepad is always open. " +
        "Close what you opened, or what the person asked you to close. " +
        "Example: bb duet page close @ABC001/Report.md s_7k2m9q",
      positionals: [{ name: "page", description: "An alpha path, a web address, or a search ID.", required: true, variadic: true }],
      options: { workspace: workspaceOption },
      async run({ options, positionals }, { threadId, signal }) {
        const asked = (positionals.page as string[]).map((raw) => parsePage(raw, "close"));
        const tab = await workspace(options.workspace, threadId?.trim() || undefined, signal);
        const locked = asked.find((page) => isNotepad(tab.id, page));
        if (locked) invalid(`${describe(locked)} is always open. Nothing was closed.`);
        const pages: Array<{ page: Named; writes: Named[] }> = [];
        for (const page of asked) {
          if ("search" in page) {
            // Duet closes a search by its ID; one that isn't open closes as nothing.
            pages.push({ page, writes: [page] });
            continue;
          }
          if (!("file" in page)) {
            pages.push({ page, writes: asStored(tab, page) });
            continue;
          }
          // The report speaks of the file's one address; the write sends it as written, so that Duet closes
          // both spellings at once. A file that is gone has only the spelling it was written with.
          const file = { file: await deps.existing(page.file).catch(() => page.file) };
          if (isNotepad(tab.id, file)) invalid(`${describe(file)} is always open. Nothing was closed.`);
          pages.push({ page: file, writes: [page] });
        }
        // Closing a search takes its report unless the report is pinned, so unpinning the report in the same
        // command would make the outcome depend on the order of the arguments.
        const reports = new Set(pages.flatMap(({ page }) => "search" in page ? [reportAddress(tab.id, page.search).toLowerCase()] : []));
        const both = pages.find(({ page }) => "file" in page && reports.has(page.file.toLowerCase()));
        if (both) {
          invalid(`This command closes a search and also unpins its report ${describe(both.page)}. Nothing was closed.`,
            "Run two commands in the order you mean: unpinning the report first lets closing the search delete it.");
        }
        return { exitCode: 0, stdout: await apply(tab, pages, false, signal) };
      },
    }),
  };
}
