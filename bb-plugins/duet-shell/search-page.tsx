import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  experimental_Icon as Icon,
  experimental_showErrorToast as showErrorToast,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalPageTitle,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { showOpenPages, useActiveIntent } from "./active-intent";
import { CopyAddressButton, isKeptOpen, PinButton, showAddress } from "./file-explorer";
import { compileQuery, splitMasks } from "./search-pattern";
import { leavesOf, resultTree, type TreeFolder, type TreeLeaf } from "./search-tree";
import type { FileHits, Skipped, SkipReason } from "./search-engine";
import {
  changedFields, focusQueryOf, loadReport, patchSearch, runKey, runOf, skippedCounts, startRun, stopRun, subscribeRuns,
  type RunView,
} from "./search-store";
import { decodeSubPath, setActiveMainView } from "./workspace-viewers";
import { isSearchPage, type SearchPage } from "./tabs";
import type { rpcContract } from "./server";

/** The channel on which the plugin's server says that the results of a search changed (`SEARCH_RESULTS_CHANNEL`). */
const SEARCH_RESULTS_CHANNEL = "search-results";

/** The viewer opens no text larger than this, so a match in a larger file can't be shown at its line. */
const VIEWABLE_BYTES = 2 * 1024 * 1024;
/** How many entries of each reason the search lists by name (`MAX_SKIPPED_LISTED` of the engine). */
const MAX_LISTED = 2_000;

function decodeSearchRoute(subPath: string): { intentId: string; id: string } | null {
  const [prefix, intentId, id] = decodeSubPath(subPath).split("/");
  return prefix === "intent" && intentId && id ? { intentId, id } : null;
}

export function useSearchPageTitle({ subPath }: PluginNavPanelProps): ExperimentalPageTitle | null {
  const tab = useActiveIntent();
  const route = decodeSearchRoute(subPath);
  const page = tab && route && tab.id === route.intentId
    ? tab.open.find((row): row is SearchPage => isSearchPage(row) && row.search === route.id) : undefined;
  const title = page?.query ? `Search: ${page.query}` : "New search";
  return { title, windowTitle: `${title} · Duet` };
}

export function SearchPanel({ subPath }: PluginNavPanelProps) {
  const route = decodeSearchRoute(subPath);
  const tab = useActiveIntent();
  if (!route) return <Notice text="This isn't a search page." />;
  if (!tab || tab.id !== route.intentId) return <Notice text="This search belongs to another tab." />;
  const page = tab.open.find((row): row is SearchPage => isSearchPage(row) && row.search === route.id);
  if (!page) return <Notice text="This search is closed." />;
  return <SearchView key={`${route.intentId} ${route.id}`} intentId={route.intentId} saved={page} />;
}

function Notice({ text }: { text: string }) {
  return <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">{text}</div>;
}

const joinMasks = (masks: readonly string[]) => masks.join(", ");

const INCLUDE_FILLERS: readonly { label: string; masks: string[] }[] = [
  { label: "Markdown", masks: ["*.md"] },
  { label: "Text", masks: ["*.md", "*.txt"] },
  { label: "Code", masks: ["*.ts", "*.tsx", "*.js", "*.py", "*.json", "*.yaml", "*.yml"] },
];
const EXCLUDE_FILLERS: readonly { label: string; masks: string[] }[] = [
  { label: "Media and archives", masks: ["*.mp4", "*.mov", "*.mp3", "*.m4a", "*.zip", "*.png", "*.jpg", "*.pdf"] },
  { label: "Tool folders", masks: [".git", "node_modules", ".venv", "dist"] },
];

const CHEAT_SHEET: readonly [string, string][] = [
  [".", "any character"], ["\\d", "a digit"], ["\\w", "a Latin letter, digit, or _"], ["\\p{L}", "a letter of any script"],
  ["\\s", "a space or tab"], ["^  $", "start, end of the line"], ["*  +  ?", "0 or more, 1 or more, 0 or 1"],
  ["{2,5}", "2 to 5 times"], ["[abc]", "one of these"], ["[^abc]", "none of these"], ["(a|b)", "either"],
  ["\\.", "a dot itself; also \\( \\[ \\*"],
];
const EXAMPLES: readonly [string, string][] = [
  ["a date", "\\d{4}-\\d{2}-\\d{2}"], ["TODO or FIXME", "TODO|FIXME"], ["a Markdown heading", "^#{1,6} "],
  ["a ticket number", "[A-Z]{3}[A-Z0-9]\\d{2}"], ["a word starting with Корз", "Корз\\p{L}*"],
];

const REASONS: readonly { reason: SkipReason; title: string; hint: string }[] = [
  { reason: "mask", title: "Left out by a mask", hint: "Your include or exclude masks keep these out." },
  { reason: "binary", title: "Looks binary", hint: "A zero byte in the first 8 KB. A rule of thumb: UTF-16 text looks binary too." },
  { reason: "settings", title: "Search page settings", hint: "The open pages of a ticket hold the phrase itself." },
  { reason: "report", title: "Search results", hint: "Reports of searches in a ticket's searches folder: each run would find the last one." },
  { reason: "longLine", title: "A line over 1 MB", hint: "Read up to that line; the rest of the file wasn't searched." },
  { reason: "link", title: "Symbolic links", hint: "The search doesn't follow links." },
  { reason: "special", title: "Not a regular file", hint: "Sockets, devices, and the like." },
  { reason: "unreadable", title: "Couldn't be read", hint: "" },
  { reason: "folder", title: "Folders that couldn't be read", hint: "How many files are inside is unknown." },
  { reason: "unresolved", title: "Places not found", hint: "The alpha path leads nowhere on this machine." },
];

function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const TOGGLE = "inline-flex h-7 min-w-7 items-center justify-center rounded-md border px-1.5 font-mono text-xs transition-colors";
const CHIP = "inline-flex h-6 items-center gap-1 rounded-md border border-border bg-muted/40 px-2 text-xs";
const FILLER = "inline-flex h-6 items-center rounded-md border border-dashed border-border px-2 text-xs text-muted-foreground " +
  "transition-colors hover:border-solid hover:bg-muted hover:text-foreground";

function SearchView({ intentId, saved }: { intentId: string; saved: SearchPage }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const key = runKey(intentId, saved.search);
  const run = useSyncExternalStore(subscribeRuns, () => runOf(key), () => undefined);
  const [query, setQuery] = useState(saved.query);
  const [regex, setRegex] = useState(saved.regex);
  const [matchCase, setMatchCase] = useState(saved.case);
  const [word, setWord] = useState(saved.word);
  const [places, setPlaces] = useState<string[]>(saved.in);
  const [include, setInclude] = useState(joinMasks(saved.include));
  const [exclude, setExclude] = useState(joinMasks(saved.exclude));
  const [adding, setAdding] = useState("");
  const [view, setView] = useState<"found" | "skipped">("found");
  const queryRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setActiveMainView({ kind: "search", intentId, id: saved.search });
    return () => setActiveMainView(null);
  }, [intentId, saved.search]);
  useEffect(() => {
    if (focusQueryOf.delete(saved.search)) queryRef.current?.focus();
  }, [saved.search]);

  // The search as the form last took it from Duet. When the saved search changes, by an agent or in
  // another window, each field the person hasn't touched follows; a field they edited keeps their text.
  const base = useRef(saved);
  useEffect(() => {
    const before = base.current;
    base.current = saved;
    const follow = <T,>(mine: T, was: T, now: T, set: (value: T) => void) => {
      if (JSON.stringify(mine) === JSON.stringify(was) && JSON.stringify(was) !== JSON.stringify(now)) set(now);
    };
    follow(query, before.query, saved.query, setQuery);
    follow(regex, before.regex, saved.regex, setRegex);
    follow(matchCase, before.case, saved.case, setMatchCase);
    follow(word, before.word, saved.word, setWord);
    follow(places, before.in, saved.in, setPlaces);
    follow(splitMasks(include), before.include, saved.include, (masks) => setInclude(joinMasks(masks)));
    follow(splitMasks(exclude), before.exclude, saved.exclude, (masks) => setExclude(joinMasks(masks)));
  }, [JSON.stringify(saved)]);

  // Results kept in the ticket come back when this window has no run of its own, and when a run ends elsewhere.
  useEffect(() => { void loadReport(rpc, intentId, saved.search).catch(() => {}); }, [rpc, intentId, saved.search]);
  useRealtime(SEARCH_RESULTS_CHANNEL, (payload) => {
    const said = payload as { ticket?: string; id?: string } | null;
    if (said?.ticket === intentId && said.id === saved.search) void loadReport(rpc, intentId, saved.search).catch(() => {});
  });

  const page: SearchPage = useMemo(() => ({
    search: saved.search, in: places, query, regex, case: matchCase, word,
    include: splitMasks(include), exclude: splitMasks(exclude),
  }), [saved.search, places, query, regex, matchCase, word, include, exclude]);
  const problem = query ? (() => { const compiled = compileQuery(page); return "error" in compiled ? compiled.error : null; })() : null;
  const running = run?.state === "running" || run?.state === "starting";

  /** Save what changed, then run the search as saved: the results answer what is written down. */
  const go = async () => {
    if (!query || problem || places.length === 0 || running) return;
    const patch = changedFields(saved, page);
    let current = saved;
    if (Object.keys(patch).length > 0) {
      try {
        current = await patchSearch(rpc, intentId, saved.search, patch);
      } catch (error) {
        showErrorToast({ error, fallbackMessage: "The search isn't saved." });
        return;
      }
    }
    setView("found");
    void startRun(rpc, intentId, current);
  };
  const addMasks = (current: string, set: (text: string) => void, masks: readonly string[]) => {
    const have = splitMasks(current);
    set(joinMasks([...have, ...masks.filter((mask) => !have.includes(mask))]));
  };
  const openHit = async (file: FileHits, line: number) => {
    try {
      const result = await rpc.call("alphaTarget", { intentId, address: `${file.address} # ${line}` });
      if ("folder" in result) showAddress(navigate, intentId, result.folder);
      else if (!navigate.experimental_openFilePreview(result.location ? { ...result, opener: "alpha-source" } : result))
        throw new Error("BB did not open the side tab.");
    } catch (error) {
      showErrorToast({ error, fallbackMessage: "The file isn't opened at that line." });
    }
  };

  const counts = run ? skippedCounts(run) : {};
  const skippedTotal = Object.values(counts).reduce((sum, count) => sum + (count ?? 0), 0);
  const matchTotal = run ? run.hits.reduce((sum, file) => sum + file.lines.reduce((n, line) => n + line.count, 0), 0) : 0;

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground">
      <div className="shrink-0 space-y-2 border-b border-border px-4 py-3">
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void go(); }}>
          <div className={`flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border px-2 ${problem ? "border-destructive" : "border-border focus-within:border-primary"}`}>
            <Icon name="Search" className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              ref={queryRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={regex ? "Regular expression" : "Text to find"}
              aria-label="What to find"
              className={`min-w-0 flex-1 bg-transparent text-sm outline-none ${regex ? "font-mono" : ""}`}
            />
          </div>
          <button type="button" title="Match case" aria-pressed={matchCase} onClick={() => setMatchCase(!matchCase)}
            className={`${TOGGLE} ${matchCase ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground"}`}>Aa</button>
          <button type="button" title="Whole word: letters and digits of any script" aria-pressed={word} onClick={() => setWord(!word)}
            className={`${TOGGLE} ${word ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground"}`}><u>ab</u></button>
          <button type="button" title="Regular expression (JavaScript)" aria-pressed={regex} onClick={() => setRegex(!regex)}
            className={`${TOGGLE} ${regex ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground"}`}>.*</button>
          {running ? (
            <button type="button" onClick={() => stopRun(rpc, key)}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border px-3 text-sm hover:bg-muted">
              <Icon name="Square" className="size-3.5" aria-hidden="true" />Stop
            </button>
          ) : (
            <button type="submit" disabled={!query || !!problem || places.length === 0}
              className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm text-primary-foreground disabled:opacity-40">
              Search
            </button>
          )}
        </form>
        {problem ? <p role="alert" className="text-xs text-destructive">{problem}</p> : null}
        {regex ? (
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
            <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-x-4 gap-y-0.5">
              {CHEAT_SHEET.map(([token, meaning]) => (
                <div key={token} className="flex items-baseline gap-2">
                  <code className="w-14 shrink-0 font-mono text-foreground">{token}</code>
                  <span className="text-muted-foreground">{meaning}</span>
                </div>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground">Try:</span>
              {EXAMPLES.map(([label, pattern]) => (
                <button key={label} type="button" title={pattern} className={FILLER}
                  onClick={() => { setQuery(pattern); queryRef.current?.focus(); }}>
                  {label} <code className="ml-1 font-mono">{pattern}</code>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <Row label="In">
          {places.map((place) => (
            <span key={place} className={CHIP} title={place}>
              <Icon name="Folder" className="size-3 text-muted-foreground" aria-hidden="true" />
              <span className="max-w-[280px] truncate">{place}</span>
              <button type="button" aria-label={`Don't search ${place}`} className="text-muted-foreground hover:text-foreground"
                onClick={() => setPlaces(places.filter((other) => other !== place))}>×</button>
            </span>
          ))}
          <form onSubmit={(event) => {
            event.preventDefault();
            const address = adding.trim().replace(/\/+$/, "");
            if (address.startsWith("@") && !places.includes(address)) setPlaces([...places, address]);
            setAdding("");
          }}>
            <input value={adding} onChange={(event) => setAdding(event.target.value)} placeholder="+ alpha path"
              aria-label="Add a place to search" className="h-6 w-36 rounded-md border border-dashed border-border bg-transparent px-2 text-xs outline-none focus:border-solid" />
          </form>
        </Row>
        <Row label="Files">
          <MaskInput label="include" value={include} onChange={setInclude} placeholder="all files" />
          {INCLUDE_FILLERS.map((filler) => (
            <button key={filler.label} type="button" className={FILLER} title={filler.masks.join(", ")}
              onClick={() => addMasks(include, setInclude, filler.masks)}>+ {filler.label}</button>
          ))}
        </Row>
        <Row label="">
          <MaskInput label="exclude" value={exclude} onChange={setExclude} placeholder="nothing" />
          {EXCLUDE_FILLERS.map((filler) => (
            <button key={filler.label} type="button" className={FILLER} title={filler.masks.join(", ")}
              onClick={() => addMasks(exclude, setExclude, filler.masks)}>+ {filler.label}</button>
          ))}
        </Row>
      </div>
      {run ? (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2 text-xs">
            <Summary run={run} matches={matchTotal} />
            <span className="ml-auto inline-flex rounded-md border border-border p-0.5">
              <Segment active={view === "found"} onClick={() => setView("found")}>Found {run.hits.length}</Segment>
              <Segment active={view === "skipped"} onClick={() => setView("skipped")}>Not searched {skippedTotal}</Segment>
            </span>
          </div>
          <ResultsSource run={run} page={page} intentId={intentId} />
          <div className="min-h-0 flex-1 overflow-auto px-2 py-2">
            {view === "found"
              ? <FoundList run={run} onOpen={openHit} />
              : <SkippedList run={run} counts={counts} />}
          </div>
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
          Type what to find and press Enter.
        </div>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="w-10 shrink-0 pt-1 text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

function MaskInput({ label, value, onChange, placeholder }: {
  label: string; value: string; onChange: (text: string) => void; placeholder: string;
}) {
  return (
    <label className="flex h-6 min-w-[260px] flex-1 items-center gap-1.5 rounded-md border border-border px-2 text-xs focus-within:border-primary">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent font-mono outline-none" />
    </label>
  );
}

function Segment({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={`h-6 rounded px-2 ${active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
      {children}
    </button>
  );
}

function Summary({ run, matches }: { run: RunView; matches: number }) {
  const files = run.hits.length;
  const read = run.totals?.filesRead;
  const parts = [`${matches} ${matches === 1 ? "match" : "matches"} in ${files} ${files === 1 ? "file" : "files"}`];
  if (read !== undefined) parts.push(`${read} read`);
  const state = run.state === "starting" || run.state === "running" ? "searching…"
    : run.state === "failed" ? `failed: ${run.error ?? "unknown"}`
    : run.state === "stopped" ? "stopped — incomplete"
    : run.limit ? "stopped at 10,000 matches — incomplete, narrow the search"
    : null;
  return (
    <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
      {run.state === "running" || run.state === "starting"
        ? <Icon name="Loader" className="size-3.5 animate-spin" aria-hidden="true" /> : null}
      <span>{parts.join(" · ")}</span>
      {state ? <span className={run.state === "failed" || run.limit || run.state === "stopped" ? "text-amber-600 dark:text-amber-400" : ""}>· {state}</span> : null}
    </span>
  );
}

/** What the results answer and where they are kept: they may be of another phrase than the form shows now. */
function ResultsSource({ run, page, intentId }: { run: RunView; page: SearchPage; intentId: string }) {
  const navigate = useBbNavigate();
  const tab = useActiveIntent();
  const asked = run.page;
  const other = asked && JSON.stringify({ ...asked, search: "" }) !== JSON.stringify({ ...page, search: "" });
  const when = run.finished ? new Date(run.finished) : null;
  const parts: ReactNode[] = [];
  if (other) {
    parts.push(<span key="other" className="text-amber-600 dark:text-amber-400">
      Results of {asked.regex ? "regex " : ""}“{asked.query}” in {asked.in.join(", ")}
      {asked.include.length ? ` · include ${asked.include.join(", ")}` : ""}{asked.exclude.length ? ` · exclude ${asked.exclude.join(", ")}` : ""}
      {" "}— the search has changed since; press Search to run it.
    </span>);
  }
  if (when) parts.push(<span key="when">From the run of {when.toLocaleString()}.</span>);
  if (run.saved && "address" in run.saved) {
    const address = run.saved.address;
    parts.push(
      <span key="saved" className="inline-flex items-center gap-1">
        Kept in
        <button type="button" className="font-mono text-primary underline underline-offset-2" onClick={() => showAddress(navigate, intentId, address)}>
          {address}
        </button>
        <CopyAddressButton address={address} />
        {tab ? <PinButton tab={tab} address={address} /> : null}
        {tab && !isKeptOpen(tab, address) ? <span>· pin it to keep it when the search closes</span> : null}
      </span>,
    );
  } else if (run.saved && "error" in run.saved) {
    parts.push(<span key="unsaved" className="text-destructive">Not kept in the ticket: {run.saved.error}</span>);
  }
  if (parts.length === 0) return null;
  return <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">{parts}</div>;
}

function Highlighted({ text, ranges }: { text: string; ranges: readonly [number, number][] }) {
  const pieces: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([from, to], index) => {
    if (from > at) pieces.push(text.slice(at, from));
    pieces.push(<mark key={index} className="rounded-sm bg-amber-300/60 px-0.5 text-foreground dark:bg-amber-500/40">{text.slice(from, to)}</mark>);
    at = to;
  });
  if (at < text.length) pieces.push(text.slice(at));
  return <>{pieces}</>;
}

const ROW_PAD = (depth: number) => ({ paddingLeft: `${4 + depth * 16}px` });

/**
 * The actions of a result row, as in the explorer: open (pin to Project Files and show), copy, pin.
 * A pin stays in sight on a row that is pinned.
 */
function RowActions({ address, file }: { address: string; file: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const tab = useActiveIntent();
  const open = () => {
    const shown = () => showAddress(navigate, tab!.id, address);
    if (!tab || isKeptOpen(tab, address)) return tab ? shown() : undefined;
    rpc.call("setPageOpen", { ticket: tab.id, page: { file: address }, open: true }).then(
      ({ open: kept }) => { showOpenPages(tab.id, kept); shown(); },
      (error: unknown) => showErrorToast({ error, fallbackMessage: "The file isn't opened." }),
    );
  };
  return (
    <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 has-[[data-kept]]:opacity-100">
      {file ? (
        <button type="button" title="Open: pin to Project Files and show" aria-label="Open file" onClick={open}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <Icon name="ArrowUpRight" className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
      <CopyAddressButton address={address} />
      {tab ? <PinButton tab={tab} address={address} /> : null}
    </span>
  );
}

function useFolding() {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const flip = (key: string) => setFolded((previous) => {
    const next = new Set(previous);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return { isOpen: (key: string) => !folded.has(key), flip };
}

/** A folder row of a results tree, with what its count says on the right. */
function FolderRow({ folder, depth, open, onToggle, count }: {
  folder: TreeFolder<unknown>; depth: number; open: boolean; onToggle: () => void; count: ReactNode;
}) {
  return (
    <div className="group/row flex h-7 items-center gap-1 rounded-md pr-1 hover:bg-muted/60">
      <button type="button" onClick={onToggle} style={ROW_PAD(depth)} title={folder.address}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm">
        <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Icon name={open ? "FolderOpen" : "Folder"} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate">{folder.label}</span>
      </button>
      <span className="shrink-0 text-xs text-muted-foreground">{count}</span>
      <RowActions address={folder.address} file={false} />
    </div>
  );
}

function FoundList({ run, onOpen }: { run: RunView; onOpen: (file: FileHits, line: number) => void }) {
  const { isOpen, flip } = useFolding();
  const tree = useMemo(() => resultTree(run.hits.map((file) => ({ address: file.address, value: file }))), [run.hits]);
  if (run.hits.length === 0) {
    const done = run.state === "done";
    return <p className="px-2 py-6 text-center text-sm text-muted-foreground">
      {done ? "Nothing found. Check “Not searched” for what the search didn't read." : run.state === "failed" ? "" : "Nothing yet…"}
    </p>;
  }
  const matchesIn = (files: readonly TreeLeaf<FileHits>[]) =>
    files.reduce((sum, leaf) => sum + leaf.value.lines.reduce((n, line) => n + line.count, 0), 0);
  const fileRows = (leaf: TreeLeaf<FileHits>, depth: number): ReactNode => {
    const file = leaf.value;
    const key = `file ${file.address}`;
    const open = isOpen(key);
    const tooLarge = file.size > VIEWABLE_BYTES;
    return (
      <li key={key}>
        <div className="group/row flex h-7 items-center gap-1 rounded-md pr-1 hover:bg-muted/60">
          <button type="button" onClick={() => flip(key)} style={ROW_PAD(depth)} title={file.address}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm">
            <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <Icon name="File" className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate font-medium">{leaf.name}</span>
          </button>
          {tooLarge ? <span className="shrink-0 text-xs text-amber-600 dark:text-amber-400" title="The viewer opens text up to 2 MB: copy the address with the line instead.">over 2 MB</span> : null}
          <span className="shrink-0 rounded bg-muted px-1.5 text-xs text-muted-foreground">{matchesIn([leaf])}</span>
          <RowActions address={file.address} file />
        </div>
        {open ? (
          <ul>
            {file.lines.map((line) => (
              <li key={line.line} className="group/line flex items-center">
                <button type="button" onClick={() => onOpen(file, line.line)} disabled={tooLarge}
                  title={tooLarge ? "Too large for the viewer" : `Open beside, at line ${line.line}`}
                  style={{ paddingLeft: `${4 + (depth + 1) * 16 + 20}px` }}
                  className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md py-0.5 pr-2 text-left hover:bg-muted/60 disabled:cursor-default">
                  <span className="w-10 shrink-0 text-right font-mono text-xs text-muted-foreground">{line.line}</span>
                  <span className="min-w-0 truncate whitespace-pre font-mono text-xs">
                    <Highlighted text={line.text} ranges={line.ranges} />
                  </span>
                </button>
                <span className="opacity-0 transition-opacity group-hover/line:opacity-100">
                  <CopyAddressButton address={`${file.address} # ${line.line}`} />
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </li>
    );
  };
  const folderRows = (folder: TreeFolder<FileHits>, depth: number): ReactNode => {
    const key = `folder ${folder.address}`;
    const open = isOpen(key);
    const files = leavesOf(folder);
    return (
      <li key={key}>
        <FolderRow folder={folder} depth={depth} open={open} onToggle={() => flip(key)}
          count={`${matchesIn(files)} in ${files.length}`} />
        {open ? <ul>{[...folder.folders.map((child) => folderRows(child, depth + 1)),
          ...folder.leaves.map((leaf) => fileRows(leaf, depth + 1))]}</ul> : null}
      </li>
    );
  };
  return <ul>{tree.map((root) => root.label ? folderRows(root, 0) : root.leaves.map((leaf) => fileRows(leaf, 0)))}</ul>;
}

const reasonOf = new Map(REASONS.map((entry) => [entry.reason, entry]));

function SkippedList({ run, counts }: { run: RunView; counts: Partial<Record<SkipReason, number>> }) {
  const { isOpen, flip } = useFolding();
  const tree = useMemo(() => resultTree(run.skipped.map((entry) => ({ address: entry.address, folder: entry.folder, value: entry }))),
    [run.skipped]);
  const incomplete = run.state !== "done" || run.limit;
  const present = REASONS.filter(({ reason }) => (counts[reason] ?? 0) > 0);
  if (present.length === 0) {
    return <p className="px-2 py-6 text-center text-sm text-muted-foreground">
      {incomplete ? "Nothing left out so far." : "Every file in these places was searched."}
    </p>;
  }
  const unlisted = present.filter(({ reason }) => (counts[reason] ?? 0) > run.skipped.filter((entry) => entry.reason === reason).length);
  const leafRow = (leaf: TreeLeaf<Skipped>, depth: number): ReactNode => {
    const entry = leaf.value;
    const why = reasonOf.get(entry.reason);
    return (
      <li key={`leaf ${entry.address}`} className="group/row flex h-7 items-center gap-2 rounded-md pr-1 text-sm hover:bg-muted/60">
        <span style={ROW_PAD(depth)} className="flex min-w-0 flex-1 items-center gap-1.5" title={entry.address}>
          <span className="size-3.5 shrink-0" aria-hidden="true" />
          <Icon name={entry.folder ? "Folder" : "File"} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{leaf.name}</span>
          <span className="shrink-0 rounded bg-muted px-1.5 text-xs text-muted-foreground" title={why?.hint}>{why?.title ?? entry.reason}</span>
          {entry.detail ? <span className="truncate text-xs text-muted-foreground">{entry.detail}</span> : null}
        </span>
        <span className="w-20 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {entry.folder ? "folder" : formatSize(entry.size)}
        </span>
        <RowActions address={entry.address} file={!entry.folder} />
      </li>
    );
  };
  const folderRows = (folder: TreeFolder<Skipped>, depth: number): ReactNode => {
    const key = `folder ${folder.address}`;
    const open = isOpen(key);
    const entries = leavesOf(folder);
    const bytes = entries.reduce((sum, leaf) => sum + (leaf.value.size ?? 0), 0);
    return (
      <li key={key}>
        <FolderRow folder={folder} depth={depth} open={open} onToggle={() => flip(key)}
          count={`${entries.length}${bytes ? ` · ${formatSize(bytes)}` : ""}`} />
        {open ? <ul>{[...folder.folders.map((child) => folderRows(child, depth + 1)),
          ...folder.leaves.map((leaf) => leafRow(leaf, depth + 1))]}</ul> : null}
      </li>
    );
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 px-1 text-xs">
        {present.map(({ reason, title, hint }) => (
          <span key={reason} title={hint} className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-muted/40 px-2">
            {title} <span className="text-muted-foreground">{counts[reason]}</span>
          </span>
        ))}
      </div>
      {incomplete ? <p className="px-1 text-xs text-amber-600 dark:text-amber-400">The search didn't finish, so this list isn't complete.</p> : null}
      {unlisted.length ? (
        <p className="px-1 text-xs text-muted-foreground">
          Too many to list: the tree shows the first {MAX_LISTED.toLocaleString()} of each kind ({unlisted.map(({ title }) => title.toLowerCase()).join(", ")}).
        </p>
      ) : null}
      <ul>{tree.map((root) => root.label ? folderRows(root, 0) : root.leaves.map((leaf) => leafRow(leaf, 0)))}</ul>
    </div>
  );
}
