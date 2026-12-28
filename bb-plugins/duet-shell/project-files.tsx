import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  experimental_Icon as Icon,
  experimental_showErrorToast as showErrorToast,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { addressTrail, compareEntries, isDotName, openTree, searchPlace, type OpenNode } from "./addresses";
import type { OpenRow, rpcContract } from "./server";
import { showOpenPages, useActiveIntent, useDuetReady } from "./active-intent";
import {
  CopyAddressButton, notepadAddress, openExplorer, PinButton, setShowHidden, showAddress, useFolderKids, useShowHidden,
} from "./file-explorer";
import { useHostInBbMarkup } from "./sidebar-host";
import { getDesktopBrowser, useActiveMainView } from "./workspace-viewers";
import { keptWebPages, webSites, webTabId, type KeptWebPage } from "./web-pages";
import { intentSubPath } from "./intent-pages";
import { isSearchPage, type OpenableTab, type OpenPage, type SearchPage } from "./tabs";
import { createSearch, showSearch } from "./search-store";

const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const HOST_ATTRIBUTE = "data-duet-project-files";

// bb has no slot for adding a section to the thread list, so this relies on
// bb's internal markup: the thread list plugin's root is a direct child of the
// sidebar's scroll area. Section sidebars (Settings, Plugins, Skills) use the
// same scroll area but have no plugin root there.
const THREAD_LIST_SELECTOR = `[data-sidebar="content"] > [data-bb-plugin]:not([${HOST_ATTRIBUTE}])`;

/** Puts the host right after the thread list. */
function placeAfterThreadList(element: HTMLElement): void {
  const list = document.querySelector(THREAD_LIST_SELECTOR);
  if (list === null) return;
  const isPlaced =
    element.parentElement === list.parentElement &&
    (list.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  if (!isPlaced) list.after(element);
}

const ROW_ACTION =
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors " +
  "hover:bg-muted hover:text-foreground";

// What each tab has unfolded and folded in its sidebar, in this window. A pinned folder shows what
// is inside only once unfolded; a folder on the way to something pinned is open until folded.
const unfoldedRows = new Map<string, ReadonlySet<string>>();
const foldedRows = new Map<string, ReadonlySet<string>>();

type RowKind = "file" | "directory" | "missing" | "way";

function TreeRow({ tab, address, label, icon, kind, reason, active, depth, pinnable, marked = false, open, onToggle }: {
  tab: OpenableTab; address: string; label: string; icon: string;
  /** `way` is a folder that is only on the way to something pinned. */
  kind: RowKind; reason?: string; active: boolean; depth: number;
  /** Whether the row has a pin: all but the notepad. */
  pinnable: boolean;
  /** A pin that stays in sight: a pinned folder, or a pinned row among the unpinned ones of a folder. */
  marked?: boolean;
  /** For a folder: whether it shows what is inside, and the click that changes that. */
  open?: boolean; onToggle?: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const missing = kind === "missing";
  const isFolder = kind === "directory" || kind === "way";
  return (
    <li
      className={`group/row flex h-7 items-center rounded-md pr-0.5 transition-colors ${
        active ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-sidebar-foreground hover:bg-sidebar-accent/60"
      }`}
    >
      <button
        type="button"
        title={missing ? `${address} — ${reason ?? "It is no longer there."}` : address}
        aria-expanded={isFolder ? open === true : undefined}
        style={{ paddingLeft: `${4 + depth * 14}px` }}
        onClick={() => {
          // A click on a folder unfolds it in place and changes nothing else.
          if (isFolder) return onToggle?.();
          // The notepad may have failed to appear: a click on its row tries again.
          if (missing && !pinnable) void rpc.call("prepareTicket", { intentId: tab.id }).catch(() => {});
          showAddress(navigate, tab.id, address);
        }}
        className={`flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-sm ${missing ? "opacity-50" : ""}`}
      >
        {isFolder ? (
          <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <span className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <Icon
          name={isFolder ? (open ? "FolderOpen" : "Folder") : icon}
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <span className="min-w-0 truncate">{label}</span>
      </button>
      <span className="flex shrink-0 items-center">
        <span className="hidden items-center group-focus-within/row:flex group-hover/row:flex">
          {isFolder && !missing ? (
            <button
              type="button"
              title="New search in this folder"
              aria-label="New search in this folder"
              className={ROW_ACTION}
              onClick={(event) => {
                event.stopPropagation();
                createSearch(rpc, navigate, tab.id, [address]).then(
                  (open) => showOpenPages(tab.id, open),
                  (error: unknown) => showErrorToast({ error, fallbackMessage: "The search isn't opened." }),
                );
              }}
            >
              <Icon name="Search" className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          {isFolder ? (
            <button
              type="button"
              title="Browse this folder"
              aria-label="Browse this folder"
              className={ROW_ACTION}
              onClick={(event) => { event.stopPropagation(); showAddress(navigate, tab.id, address); }}
            >
              <Icon name="FolderSearch" className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <CopyAddressButton address={address} />
        </span>
        {pinnable ? (
          <span className={marked ? "flex" : "hidden group-focus-within/row:flex group-hover/row:flex"}>
            <PinButton tab={tab} address={address} />
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** A search page in the tree: under the folder its places share, or at the top. */
function SearchRow({ tab, page, depth, active }: { tab: OpenableTab; page: SearchPage; depth: number; active: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [busy, setBusy] = useState(false);
  const label = page.query || "New search";
  // Pinning the report is how the person keeps it: then closing the search leaves it.
  const report = `@${tab.id}/searches/${page.search}.md`.toLowerCase();
  const reportPinned = tab.open.some((row) => "file" in row && row.file.toLowerCase() === report);
  return (
    <li className={`group/row flex h-7 items-center rounded-md pr-0.5 transition-colors ${
      active ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-sidebar-foreground hover:bg-sidebar-accent/60"
    }`}>
      <button
        type="button"
        title={`Search ${page.query ? `“${page.query}” ` : ""}in ${page.in.join(", ")}`}
        style={{ paddingLeft: `${4 + depth * 14}px` }}
        onClick={() => showSearch(navigate, tab.id, page.search)}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-sm"
      >
        <span className="size-3.5 shrink-0" aria-hidden="true" />
        <Icon name="Search" className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className={`min-w-0 truncate ${page.query ? "" : "italic text-muted-foreground"}`}>{label}</span>
      </button>
      <span className="hidden shrink-0 items-center group-focus-within/row:flex group-hover/row:flex">
        <button
          type="button"
          disabled={busy}
          title={reportPinned ? "Close this search; its pinned results stay" : "Close this search and delete its results"}
          aria-label="Close this search"
          className={ROW_ACTION}
          onClick={(event) => {
            event.stopPropagation();
            setBusy(true);
            rpc.call("setPageOpen", { ticket: tab.id, page: { search: page.search }, open: false }).then(
              (answer) => {
                showOpenPages(tab.id, answer.open);
                if (answer.deleteError) showErrorToast({ error: new Error(answer.deleteError), fallbackMessage: answer.deleteError });
              },
              (error: unknown) => showErrorToast({ error, fallbackMessage: "The search isn't closed." }),
            ).finally(() => setBusy(false));
          }}
        >
          <Icon name="X" className="size-3.5" aria-hidden="true" />
        </button>
      </span>
    </li>
  );
}

/**
 * What the person keeps open in this tab, as one tree from the heads of the alpha paths: the
 * notepad in its ticket, always, and what they pinned. A folder that is only on the way to
 * something pinned shows just that; a pinned folder shows everything inside it.
 */
function ProjectFiles({ tab }: { tab: OpenableTab }) {
  const rpc = useRpc<typeof rpcContract>();
  const activeView = useActiveMainView();
  const showHidden = useShowHidden();
  const [rows, setRows] = useState<ReadonlyMap<string, OpenRow>>(() => new Map());
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => unfoldedRows.get(tab.id) ?? new Set());
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => foldedRows.get(tab.id) ?? new Set());
  unfoldedRows.set(tab.id, unfolded);
  foldedRows.set(tab.id, folded);
  const listed = JSON.stringify(tab.open);

  // What each row is on disk now: a file, a folder, or gone. The list itself comes with the tab.
  const check = useCallback(() => {
    let current = true;
    rpc.call("openRows", { intentId: tab.id }).then(
      (answer) => { if (current) setRows(new Map(answer.rows.map((row) => [row.address, row]))); },
      () => {
        // The rows stay as they were; the next change on disk asks again.
      },
    );
    return () => { current = false; };
  }, [rpc, tab.id]);
  useEffect(() => check(), [check, listed]);
  useRealtime(WORKSPACE_CHANGED_CHANNEL, check);

  const pinned = useMemo(() => tab.open.flatMap((page) => "file" in page ? [page.file] : []), [listed]);
  const searches = useMemo(() => tab.open.filter(isSearchPage), [listed]);
  const placed = useMemo(() => searches.map((page) => ({ id: page.search, place: searchPlace(page.in) })), [searches]);
  const searchById = new Map(searches.map((page) => [page.search, page]));
  const notepad = notepadAddress(tab.id);
  const tree = useMemo(() => openTree(notepad, pinned, placed), [notepad, pinned, placed]);

  // Something pinned just now must be in sight: the way to it opens, through pinned folders too.
  // So must the place of a search opened just now, the place itself included.
  const seen = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const marks = [...pinned, ...placed.map((search) => `search ${search.id}`)];
    const fresh = pinned.filter((address) => !seen.current.has(address));
    const freshPlaces = placed.filter((search) => search.place && !seen.current.has(`search ${search.id}`))
      .map((search) => search.place!);
    seen.current = new Set(marks);
    const way = new Set([
      ...fresh.flatMap((address) => addressTrail(address).slice(0, -1).map((step) => step.address)),
      ...freshPlaces.flatMap((address) => addressTrail(address).map((step) => step.address)),
    ]);
    if (way.size === 0) return;
    setFolded((previous) => new Set([...previous].filter((address) => !way.has(address))));
    setUnfolded((previous) => new Set([...previous, ...[...way].filter((address) => pinned.includes(address))]));
  }, [pinned, placed]);

  const kids = useFolderKids(tab.id, useMemo(() => [...unfolded], [unfolded]));
  const flip = (change: typeof setUnfolded, address: string) => change((previous) => {
    const next = new Set(previous);
    if (!next.delete(address)) next.add(address);
    return next;
  });

  const shown = activeView?.kind === "file" && activeView.intentId === tab.id
    ? activeView.canonical ?? activeView.address : null;
  const shownSearch = activeView?.kind === "search" && activeView.intentId === tab.id ? activeView.id : null;
  const searchRows = (ids: readonly string[], depth: number): ReactNode[] => ids.flatMap((id) => {
    const page = searchById.get(id);
    return page ? [<SearchRow key={`search ${id}`} tab={tab} page={page} depth={depth} active={shownSearch === id} />] : [];
  });
  const isShown = (address: string) => shown !== null && shown.toLowerCase() === address.toLowerCase();
  const kindOf = (node: OpenNode): RowKind => node.notepad ? rows.get(notepad)?.kind ?? "file"
    : node.pinned ? rows.get(node.address)?.kind ?? (node.children.length > 0 ? "directory" : "file") : "way";
  const holdsPinned = (address: string) => pinned.some((other) => other === address || other.startsWith(`${address}/`));

  /** Everything inside a pinned folder that is unfolded, each folder in it unfolding the same way. */
  const inside = (folder: string, depth: number): ReactNode[] => {
    const found = kids.get(folder);
    const note = (text: string) => [
      <li key={`${folder} note`} style={{ paddingLeft: `${4 + depth * 14 + 40}px` }}
        className="flex h-6 items-center text-xs text-muted-foreground">{text}</li>];
    if (!found) return note("Loading…");
    if (found.state === "error") return note(found.message);
    // A hidden name is left out, unless something pinned is there.
    const entries = found.entries.filter((entry) => showHidden || !isDotName(entry.name) || holdsPinned(entry.canonical));
    if (entries.length === 0) return note(found.entries.length === 0 ? "Empty" : "Only hidden files");
    return entries.flatMap((entry) => {
      const open = entry.kind === "directory" && unfolded.has(entry.address);
      return [
        <TreeRow
          key={`in ${entry.address}`} tab={tab} address={entry.canonical} label={entry.name} icon="File" depth={depth}
          kind={entry.kind} active={isShown(entry.canonical)} pinnable marked={pinned.includes(entry.canonical)}
          open={open} onToggle={() => flip(setUnfolded, entry.address)}
        />,
        ...(open ? inside(entry.address, depth + 1) : []),
      ];
    });
  };
  /** Pinned things under a pinned folder that are gone from the disk: its listing can't show them. */
  const gone = (node: OpenNode, depth: number): ReactNode[] => node.children.flatMap((child) => [
    ...(child.pinned && kindOf(child) === "missing" ? [
      <TreeRow
        key={`gone ${child.address}`} tab={tab} address={child.address} label={child.name} icon="File" depth={depth}
        kind="missing" reason={rows.get(child.address)?.reason} active={false} pinnable marked
      />] : []),
    ...gone(child, depth),
  ]);
  // The notepad is always there, so it keeps one place: first in its ticket, whatever is pinned around it.
  const ordered = (nodes: readonly OpenNode[]) => [...nodes].sort((a, b) => a.notepad !== b.notepad ? (a.notepad ? -1 : 1) : compareEntries(
    { name: a.name, kind: a.children.length > 0 || kindOf(a) === "directory" ? "directory" : "file" },
    { name: b.name, kind: b.children.length > 0 || kindOf(b) === "directory" ? "directory" : "file" }));
  /**
   * A row of the tree. Folders that only lead to one more folder share a row: `DUE117 / 03_Design`.
   * A long chain keeps its head and its last folder, the two that say where one is: `Duet.git / … / spec`.
   */
  const branch = (node: OpenNode, depth: number, lead: readonly string[] = []): ReactNode[] => {
    const kind = kindOf(node);
    const chain = [...lead, node.notepad ? "Notepad" : node.name];
    const label = chain.length > 2 ? `${chain[0]} / … / ${chain.at(-1)}` : chain.join(" / ");
    const only = node.children.length === 1 ? node.children[0] : undefined;
    if (kind === "way" && only && node.searches.length === 0 && (only.children.length > 0 || kindOf(only) === "directory")) {
      return branch(only, depth, chain);
    }
    if (kind === "way") {
      const open = !folded.has(node.address);
      return [
        <TreeRow
          key={`top ${node.address}`} tab={tab} address={node.address} label={label} icon="Folder" depth={depth}
          kind="way" active={isShown(node.address)} pinnable open={open} onToggle={() => flip(setFolded, node.address)}
        />,
        ...(open ? [...ordered(node.children).flatMap((child) => branch(child, depth + 1)), ...searchRows(node.searches, depth + 1)] : []),
      ];
    }
    if (kind === "directory") {
      const open = unfolded.has(node.address);
      return [
        <TreeRow
          key={`top ${node.address}`} tab={tab} address={node.address} label={label} icon="Folder" depth={depth}
          kind="directory" active={isShown(node.address)} pinnable marked open={open}
          onToggle={() => flip(setUnfolded, node.address)}
        />,
        ...(open ? [...searchRows(node.searches, depth + 1), ...inside(node.address, depth + 1), ...gone(node, depth + 1)] : []),
      ];
    }
    return [
      <TreeRow
        key={`top ${node.address}`} tab={tab} address={node.address} label={label} icon={node.notepad ? "EditFile" : "File"}
        depth={depth} kind={kind} reason={rows.get(node.address)?.reason} active={isShown(node.address)} pinnable={!node.notepad}
      />,
    ];
  };

  const topSearches = placed.filter((search) => search.place === null).map((search) => search.id);
  return <ul className="mt-1">{[...tree.flatMap((root) => branch(root, 0)), ...searchRows(topSearches, 0)]}</ul>;
}

// The kept web pages each tab had in this window, to notice the ones that close.
const keptWebRows = new Map<string, ReadonlySet<string>>();

/**
 * BB keeps a page's browser alive under its ID and doesn't load a new address into it, so a page opened
 * again at the same address would show where the person had browsed to. A closed page's browser goes
 * once it is no longer in front of the person; while it is, they keep reading.
 */
function ReleaseClosedWebPages({ intentId, keptIds, confirmed, activeSiteId }: {
  intentId: string; keptIds: readonly string[];
  /** False when Duet couldn't say what is open: an empty list with an error is not an empty list. */
  confirmed: boolean;
  activeSiteId: string | null;
}) {
  const listed = keptIds.join("\n");
  useEffect(() => {
    // Destroying a browser loses what the person typed there; an unconfirmed list keeps the last known set.
    if (!confirmed) return;
    const now = new Set(keptIds);
    const pending = new Set<string>();
    for (const id of keptWebRows.get(intentId) ?? []) {
      if (now.has(id)) continue;
      if (id === activeSiteId) pending.add(id);
      else getDesktopBrowser()?.detach(webTabId(intentId, id));
    }
    keptWebRows.set(intentId, new Set([...now, ...pending]));
  }, [intentId, listed, confirmed, activeSiteId]);
  return null;
}

/** Closes a web page the tab keeps open. A built-in page has no such button. */
function CloseWebPageButton({ tab, pages }: { tab: OpenableTab; pages: readonly KeptWebPage[] }) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      title="Close this web page"
      aria-label="Close this web page"
      className={ROW_ACTION}
      onClick={(event) => {
        event.stopPropagation();
        setBusy(true);
        // One row may stand for the same address saved under several spellings: all of them close.
        pages.reduce<Promise<{ open: OpenPage[] } | null>>(
          (done, page) => done.then(() => rpc.call("setPageOpen", { ticket: tab.id, page, open: false })),
          Promise.resolve(null),
        ).then(
          (answer) => { if (answer) showOpenPages(tab.id, answer.open); },
          (error: unknown) => showErrorToast({ error, fallbackMessage: "The web page isn't closed." }),
        ).finally(() => setBusy(false));
      }}
    >
      <Icon name="X" className="size-3.5" aria-hidden="true" />
    </button>
  );
}

function SidebarExtraSections() {
  const duetReady = useDuetReady();
  const showHidden = useShowHidden();
  const intent = useActiveIntent();
  const navigate = useBbNavigate();
  const activeView = useActiveMainView();
  const handleSelectSite = useCallback(
    (siteId: string) => {
      navigate.toPluginPanel("web", { subPath: intent ? intentSubPath(intent.id, siteId) : siteId });
    },
    [navigate, intent],
  );

  // Classic BB and the navigator have no files of a ticket.
  if (!duetReady || intent === null) return null;

  const activeSiteId = activeView?.kind === "web" && activeView.intentId === intent?.id
    ? activeView.id : null;
  const sites = webSites(intent.open);

  return (
    <div className="min-w-0 space-y-3 pb-2">
      <section aria-label="Project Files" className="min-w-0 px-2">
        <h2 className="group/head flex h-6 items-center justify-between pl-2 pr-0.5 text-xs font-normal text-muted-foreground">
          <button
            type="button"
            title="Browse all folders of this tab"
            onClick={() => openExplorer(navigate, intent.id)}
            className="rounded transition-colors hover:text-foreground"
          >
            Project Files
          </button>
          <span className="flex items-center">
            <button
              type="button"
              title={showHidden ? "Hide hidden files: names that start with a dot" : "Show hidden files: names that start with a dot"}
              aria-label="Show hidden files"
              aria-pressed={showHidden}
              onClick={() => setShowHidden(!showHidden)}
              className={`size-6 items-center justify-center rounded-md transition-colors hover:bg-sidebar-accent/60 hover:text-foreground ${
                showHidden ? "inline-flex text-foreground" : "hidden group-hover/head:inline-flex"
              }`}
            >
              <Icon name={showHidden ? "Eye" : "EyeOff"} className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title="Browse all folders of this tab"
              aria-label="Browse all folders of this tab"
              onClick={() => openExplorer(navigate, intent.id)}
              className="hidden size-6 items-center justify-center rounded-md transition-colors hover:bg-sidebar-accent/60 hover:text-foreground group-hover/head:inline-flex"
            >
              <Icon name="FolderSearch" className="size-3.5" aria-hidden="true" />
            </button>
          </span>
        </h2>
        <ProjectFiles key={intent.id} tab={intent} />
      </section>

      <ReleaseClosedWebPages
        intentId={intent.id} keptIds={sites.flatMap((site) => site.kept ? [site.id] : [])}
        confirmed={!(intent.open.length === 0 && intent.errors.length > 0)} activeSiteId={activeSiteId}
      />
      <section aria-label="Web Pages" className="min-w-0 px-2">
        <h2 className="flex h-6 items-center pl-2 text-xs font-normal text-muted-foreground">
          Web Pages
        </h2>
        <ul className="mt-1">
          {sites.map((site) => {
            const isActive = activeSiteId === site.id;
            return (
              <li
                key={site.id}
                className={`group/row flex h-7 items-center rounded-md pr-0.5 transition-colors ${
                  isActive
                    ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                    : "text-sidebar-foreground hover:bg-sidebar-accent/60"
                }`}
              >
                <button
                  type="button"
                  title={site.url}
                  onClick={() => handleSelectSite(site.id)}
                  className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-2 pr-2 text-left text-sm"
                >
                  <Icon
                    name="Globe"
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">{site.label}</span>
                </button>
                {site.kept ? (
                  <span className="hidden shrink-0 items-center group-focus-within/row:flex group-hover/row:flex">
                    <CloseWebPageButton tab={intent} pages={keptWebPages(intent.open, site.url)} />
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

export function ProjectFilesOverlay() {
  const host = useHostInBbMarkup("div", HOST_ATTRIBUTE, placeAfterThreadList);
  return host === null ? null : createPortal(<SidebarExtraSections />, host);
}
