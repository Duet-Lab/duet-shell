import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  experimental_Icon as Icon,
  experimental_showErrorToast as showErrorToast,
  useBbNavigate,
  useRealtime,
  useRpc,
  type BbNavigate,
} from "@get-bb/plugin-sdk/app";
import { addressTrail, copiedAddress, isDotName } from "./addresses";
import { showOpenPages, useActiveIntent } from "./active-intent";
import { intentSubPath } from "./intent-pages";
import type { AddressEntry, FocusFolder, rpcContract } from "./server";
import type { OpenableTab } from "./tabs";
import { createSearch } from "./search-store";

const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

export const NOTEPAD_FILE = "Notepad.md";

export const notepadAddress = (ticket: string) => `@${ticket}/${NOTEPAD_FILE}`;

/** The notepad of the tab's own ticket: always open, so it is never listed and can't be closed. */
export const isNotepad = (ticket: string, address: string) =>
  address.toLowerCase() === notepadAddress(ticket).toLowerCase();

/** Whether the person keeps this document or folder open in the sidebar of the tab. */
export function isKeptOpen(tab: Pick<OpenableTab, "id" | "open">, address: string): boolean {
  return isNotepad(tab.id, address) || tab.open.some((page) => "file" in page && page.file === address);
}

// The folder of the explorer each tab was in last, in this window. The header of Project Files returns there.
const lastPlaces = new Map<string, string>();

export function rememberPlace(intentId: string, address: string) {
  lastPlaces.set(intentId, address);
}

/** A folder that is gone must not hold the explorer on its error. */
export function forgetPlace(intentId: string, address: string) {
  if (lastPlaces.get(intentId) === address) lastPlaces.delete(intentId);
}

// Addresses this window has seen to be folders. On the way to one the explorer keeps its
// two columns, instead of showing a document that is loading and then changing its mind.
const knownFolders = new Set<string>();

export const markFolders = (entries: readonly AddressEntry[]) => {
  for (const entry of entries) if (entry.kind === "directory") knownFolders.add(entry.address);
};

export const isKnownFolder = (address: string) => knownFolders.has(address);

// Whether names that start with a dot are shown. One answer for the sidebar and the explorer, kept
// for this browser: the same folder must not look different in two places.
const HIDDEN_KEY = "duet-shell:show-hidden";
const hiddenListeners = new Set<() => void>();
const readShowHidden = () => {
  try {
    return window.localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
};

export function useShowHidden(): boolean {
  return useSyncExternalStore((listener) => {
    hiddenListeners.add(listener);
    return () => { hiddenListeners.delete(listener); };
  }, readShowHidden, () => false);
}

export function setShowHidden(shown: boolean) {
  try {
    if (shown) window.localStorage.setItem(HIDDEN_KEY, "1");
    else window.localStorage.removeItem(HIDDEN_KEY);
  } catch {
    // Without storage the choice lasts until the page is loaded again.
  }
  for (const listener of hiddenListeners) listener();
}

type Navigate = Pick<BbNavigate, "toPluginPanel">;

/** Show a document, a folder, or with an empty address the map of the tab's folders. */
export function showAddress(navigate: Navigate, intentId: string, address: string) {
  navigate.toPluginPanel("file", { subPath: intentSubPath(intentId, address) });
}

/** Open the explorer where the person left it in this tab, or in the folder of its ticket. */
export function openExplorer(navigate: Navigate, intentId: string) {
  showAddress(navigate, intentId, lastPlaces.get(intentId) ?? `@${intentId}`);
}

const ACTION_CLASS =
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors " +
  "hover:bg-muted hover:text-foreground";

/** Copies the alpha path as inline code. The clipboard is written within the click itself. */
export function CopyAddressButton({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1_200);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      title={`Copy ${copiedAddress(address)}`}
      aria-label="Copy alpha path"
      className={ACTION_CLASS}
      onClick={(event) => {
        event.stopPropagation();
        navigator.clipboard.writeText(copiedAddress(address)).then(
          () => setCopied(true),
          (error: unknown) => showErrorToast({ error, fallbackMessage: "The alpha path isn't copied." }),
        );
      }}
    >
      <Icon name={copied ? "Check" : "Copy"} className="size-3.5" aria-hidden="true" />
    </button>
  );
}

/** Keeps a document or a folder open in the sidebar, or closes it. The notepad's pin does nothing: it is always open. */
export function PinButton({ tab, address }: { tab: Pick<OpenableTab, "id" | "open">; address: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);
  const locked = isNotepad(tab.id, address);
  const kept = isKeptOpen(tab, address);
  return (
    <button
      type="button"
      disabled={busy || locked}
      title={locked ? "The notepad is always open" : kept ? "Unpin from Project Files" : "Pin to Project Files"}
      aria-label={kept ? "Unpin" : "Pin"}
      aria-pressed={kept}
      data-kept={kept ? "" : undefined}
      className={`${ACTION_CLASS} ${kept ? "text-primary hover:text-primary" : ""}`}
      onClick={(event) => {
        event.stopPropagation();
        setBusy(true);
        rpc.call("setPageOpen", { ticket: tab.id, page: { file: address }, open: !kept }).then(
          ({ open }) => showOpenPages(tab.id, open),
          (error: unknown) => showErrorToast({ error, fallbackMessage: kept ? "It isn't unpinned." : "It isn't pinned." }),
        ).finally(() => setBusy(false));
      }}
    >
      <Icon name="Pin" className="size-3.5" style={kept ? { fill: "currentColor" } : undefined} aria-hidden="true" />
    </button>
  );
}

/** The way to an address: the map, then every folder. All but the last step are links. */
export function Breadcrumb({ intentId, address }: { intentId: string; address: string }) {
  const navigate = useBbNavigate();
  const trail = addressTrail(address);
  const folders = trail.slice(0, -1);
  const current = trail.at(-1);
  return (
    <nav aria-label="Path" className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      <button
        type="button"
        title="All folders of this tab"
        aria-label="All folders of this tab"
        className={ACTION_CLASS}
        onClick={() => showAddress(navigate, intentId, "")}
      >
        <Icon name="Home" className="size-3.5" aria-hidden="true" />
      </button>
      {/* In a narrow window the folders give way first, so the name of what is open stays readable. */}
      {folders.length > 0 ? (
        <span className="flex min-w-0 shrink-[99999] items-center gap-1 overflow-hidden">
          {folders.map((step) => (
            <span key={step.address} className="flex min-w-8 items-center gap-1">
              <Icon name="ChevronRight" className="size-3 shrink-0 opacity-60" aria-hidden="true" />
              <button
                type="button"
                title={step.address}
                className="min-w-0 max-w-48 truncate rounded px-1 py-0.5 transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => showAddress(navigate, intentId, step.address)}
              >
                {step.name}
              </button>
            </span>
          ))}
        </span>
      ) : null}
      {current ? (
        <span className="flex min-w-0 items-center gap-1">
          <Icon name="ChevronRight" className="size-3 shrink-0 opacity-60" aria-hidden="true" />
          <span className="truncate font-medium text-foreground" title={current.address}>{current.name}</span>
        </span>
      ) : null}
    </nav>
  );
}

function FilterInput({ value, onChange, placeholder, focused = true }: {
  value: string; onChange: (value: string) => void; placeholder: string; focused?: boolean;
}) {
  return (
    <label className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-4 text-sm">
      <Icon name="Search" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        type="search"
        value={value}
        autoFocus={focused}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            onChange("");
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

const matches = (name: string, filter: string) => name.toLowerCase().includes(filter.trim().toLowerCase());

function Row({ icon, name, note, dimmed, active, picked = false, title, onOpen, onPick, actions }: {
  icon: string; name: string; note?: string; dimmed?: boolean; active?: boolean; title: string; onOpen: () => void; actions: ReactNode;
  /** Whether the folder is picked for a search, and the Cmd- or Ctrl-click that changes that. */
  picked?: boolean; onPick?: () => void;
}) {
  return (
    <li
      aria-current={active ? "true" : undefined}
      aria-selected={picked || undefined}
      className={`group/row flex h-8 items-center gap-1 rounded-md pr-1 transition-colors ${
        picked ? PICKED_ROW : active ? "bg-muted font-medium" : "hover:bg-muted/60"
      }`}
    >
      <button
        type="button"
        title={onPick ? `${title} — Cmd/Ctrl-click to pick for a search` : title}
        onClick={(event) => {
          if (onPick && (event.metaKey || event.ctrlKey)) return onPick();
          onOpen();
        }}
        className={`flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-2 text-left text-sm ${dimmed ? "opacity-50" : ""}`}
      >
        <Icon name={icon} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate text-foreground">{name}</span>
        {note ? <span className="truncate text-xs text-muted-foreground">{note}</span> : null}
      </button>
      <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 has-[[data-kept]]:opacity-100">
        {actions}
      </span>
    </li>
  );
}

export type Kids = { state: "ready"; entries: readonly AddressEntry[] } | { state: "error"; message: string };

/**
 * What is inside each of the folders a tree shows unfolded. Each is read once, and again
 * whenever something on disk changes. A folder not read yet has no entry.
 */
export function useFolderKids(intentId: string, shown: readonly string[]): ReadonlyMap<string, Kids> {
  const rpc = useRpc<typeof rpcContract>();
  const [kids, setKids] = useState<ReadonlyMap<string, Kids>>(() => new Map());
  const load = useCallback((address: string) => {
    rpc.call("openAddress", { intentId, address }).then(
      (found): Kids => found.kind === "directory" ? { state: "ready", entries: found.entries } : { state: "error", message: "This is not a folder." },
      (cause: unknown): Kids => ({ state: "error", message: cause instanceof Error ? cause.message : String(cause) }),
    ).then((next) => setKids((previous) => new Map(previous).set(address, next)));
  }, [rpc, intentId]);
  const asked = useRef(new Set<string>());
  const listed = shown.join("\n");
  useEffect(() => {
    for (const address of listed ? listed.split("\n") : []) {
      if (asked.current.has(address)) continue;
      asked.current.add(address);
      load(address);
    }
  }, [listed, load]);
  useRealtime(WORKSPACE_CHANGED_CHANNEL, () => { for (const address of shown) load(address); });
  return kids;
}

// A folder picked for a search has a color of its own, so that it never looks like the folder that is merely
// selected or shown, which stays grey.
const PICKED_ROW = "bg-sky-500/15 font-medium text-sky-950 ring-1 ring-inset ring-sky-500/70 dark:text-sky-50";
const PICKED_CHIP = "border-sky-500/70 bg-sky-500/15 text-sky-950 dark:text-sky-50";

// Folders picked for a search with Cmd- or Ctrl-click, per tab, in this window. The pick lasts
// across the roots of the explorer: one search may look in a ticket and in a repository.
const picks = new Map<string, readonly string[]>();
const pickListeners = new Set<() => void>();
const noPicks: readonly string[] = [];

function usePicks(intentId: string): readonly string[] {
  return useSyncExternalStore((listener) => {
    pickListeners.add(listener);
    return () => { pickListeners.delete(listener); };
  }, () => picks.get(intentId) ?? noPicks, () => noPicks);
}

function setPicks(intentId: string, next: readonly string[]) {
  if (next.length) picks.set(intentId, next);
  else picks.delete(intentId);
  for (const listener of pickListeners) listener();
}

/** Add a folder to the pick, or take it out. A folder chosen by a plain click before joins the pick first. */
function togglePick(intentId: string, address: string) {
  const picked = picks.get(intentId) ?? noPicks;
  const chosen = chosenFolders.get(intentId);
  const base = picked.length ? picked : chosen && chosen !== address ? [chosen] : [];
  setPicks(intentId, base.includes(address) ? base.filter((other) => other !== address) : [...base, address]);
}

// The folder chosen last by a plain click in the explorer, per tab: one folder is a search of its own.
const chosenFolders = new Map<string, string | null>();

function useChosenFolder(intentId: string): string | null {
  return useSyncExternalStore((listener) => {
    pickListeners.add(listener);
    return () => { pickListeners.delete(listener); };
  }, () => chosenFolders.get(intentId) ?? null, () => null);
}

function chooseFolder(intentId: string, address: string | null) {
  if (chosenFolders.get(intentId) === address) return;
  chosenFolders.set(intentId, address);
  for (const listener of pickListeners) listener();
}

/**
 * What a new search will look in, and the button that opens it. It spans both columns of the
 * explorer: folders are picked among the tab's folders on the left and inside a tree on the right.
 */
export function SearchBar({ intentId }: { intentId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const picked = usePicks(intentId);
  const selectedFolder = useChosenFolder(intentId);
  const places = picked.length ? picked : selectedFolder ? [selectedFolder] : [];
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  const start = () => {
    createSearch(rpc, navigate, intentId, places).then(
      (open) => { showOpenPages(intentId, open); setPicks(intentId, []); },
      (error: unknown) => showErrorToast({ error, fallbackMessage: "The search isn't opened." }),
    );
  };
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5 text-xs">
      {places.length ? (
        <button type="button" onClick={start}
          className="inline-flex h-6 items-center gap-1.5 rounded-md bg-primary px-2 text-primary-foreground">
          <Icon name="Search" className="size-3.5" aria-hidden="true" />
          {picked.length > 1 ? `Search in ${picked.length} folders` : "New search"}
        </button>
      ) : null}
      {picked.map((address) => (
        <span key={address} title={address} className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 ${PICKED_CHIP}`}>
          <Icon name="Search" className="size-3" aria-hidden="true" />
          <span className="max-w-[220px] truncate">{address}</span>
          <button type="button" aria-label={`Don't search ${address}`} className="text-muted-foreground hover:text-foreground"
            onClick={() => setPicks(intentId, picked.filter((other) => other !== address))}>×</button>
        </span>
      ))}
      {picked.length ? (
        <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setPicks(intentId, [])}>Clear</button>
      ) : (
        <span className="text-muted-foreground">
          {places.length ? `in ${places[0]} · ` : ""}{mac ? "⌘" : "Ctrl"}-click folders to search several
        </span>
      )}
    </div>
  );
}

// What the person left expanded and selected under each root, in this window. Switching to
// another root and back finds the tree as it was.
const trees = new Map<string, { expanded: ReadonlySet<string>; selected: string | null }>();

/** The folders on the way from a root down to an address inside it, the address included. */
function wayDown(root: string, address: string): string[] {
  if (!address.startsWith(`${root}/`)) return [];
  const steps = address.slice(root.length + 1).split("/");
  return steps.map((_, at) => `${root}/${steps.slice(0, at + 1).join("/")}`);
}

/**
 * One root as a tree, the way an editor's explorer shows a project. A click only selects, and
 * unfolds a folder in place: nothing else on screen moves. Opening a file is a step of its own,
 * by its button or a double click: the file is pinned to Project Files and shown in the main area.
 */
export function FolderTree({ intentId, root, reveal }: { intentId: string; root: string; reveal: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const tab = useActiveIntent();
  const key = `${intentId} ${root}`;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set([...(trees.get(key)?.expanded ?? []), ...wayDown(root, reveal)]));
  const [selected, setSelected] = useState<string | null>(() => reveal !== root ? reveal : trees.get(key)?.selected ?? null);
  const [filter, setFilter] = useState("");
  const picked = usePicks(intentId);
  const showHidden = useShowHidden();
  trees.set(key, { expanded, selected });
  const kids = useFolderKids(intentId, useMemo(() => [root, ...expanded], [root, expanded]));

  const toggle = (address: string) => setExpanded((previous) => {
    const next = new Set(previous);
    if (!next.delete(address)) next.add(address);
    return next;
  });
  /** Open a file for work: keep it in the sidebar and put it in the main area. */
  const open = (entry: AddressEntry) => {
    const shown = () => showAddress(navigate, intentId, entry.canonical);
    if (!tab || tab.id !== intentId || isKeptOpen(tab, entry.canonical)) return shown();
    rpc.call("setPageOpen", { ticket: intentId, page: { file: entry.canonical }, open: true }).then(
      ({ open: kept }) => { showOpenPages(intentId, kept); shown(); },
      (error: unknown) => showErrorToast({ error, fallbackMessage: "The file isn't opened." }),
    );
  };

  const filtering = filter.trim().length > 0;
  /** Whether anything read so far under a folder matches the filter. */
  const holds = (address: string): boolean => {
    const found = kids.get(address);
    return found?.state === "ready" && found.entries.some((entry) =>
      matches(entry.name, filter) || (entry.kind === "directory" && holds(entry.address)));
  };
  const rows = (address: string, depth: number): ReactNode[] => {
    const found = kids.get(address);
    const note = (text: string, alert = false) => [
      <li key={`${address} note`} role={alert ? "alert" : undefined} style={{ paddingLeft: `${8 + depth * 16 + 20}px` }}
        className={`flex h-7 items-center text-xs ${alert ? "text-destructive" : "text-muted-foreground"}`}>{text}</li>];
    if (!found) return note("Loading…");
    if (found.state === "error") return note(found.message, true);
    if (found.entries.length === 0) return filtering ? [] : note("Empty");
    return found.entries.flatMap((entry) => {
      const isFolder = entry.kind === "directory";
      // A hidden name is left out, but not the way down to the folder this tree was opened on.
      if (!showHidden && isDotName(entry.name) && entry.address !== reveal && !reveal.startsWith(`${entry.address}/`)) return [];
      if (filtering && !matches(entry.name, filter) && !(isFolder && holds(entry.address))) return [];
      const unfoldedHere = isFolder && (expanded.has(entry.address) || (filtering && holds(entry.address)));
      const isPicked = isFolder && picked.includes(entry.canonical);
      return [
        <li
          key={entry.address}
          aria-selected={selected === entry.address || isPicked}
          className={`group/row flex h-7 items-center gap-1 rounded-md pr-1 transition-colors ${
            isPicked ? PICKED_ROW
              : selected === entry.address ? "bg-muted font-medium" : "hover:bg-muted/60"
          }`}
        >
          <button
            type="button"
            title={isFolder ? `${entry.canonical} — Cmd/Ctrl-click to pick for a search` : entry.canonical}
            style={{ paddingLeft: `${8 + depth * 16}px` }}
            onClick={(event) => {
              // Cmd- or Ctrl-click picks folders for a search and changes nothing else.
              if (isFolder && (event.metaKey || event.ctrlKey)) {
                togglePick(intentId, entry.canonical);
                return;
              }
              setSelected(entry.address);
              chooseFolder(intentId, isFolder ? entry.canonical : null);
              if (isFolder) toggle(entry.address);
            }}
            onDoubleClick={() => { if (!isFolder) open(entry); }}
            className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-sm"
          >
            {isFolder
              ? <Icon name={unfoldedHere ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              : <span className="size-3.5 shrink-0" aria-hidden="true" />}
            <Icon name={isFolder ? "Folder" : "File"} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate text-foreground">{entry.name}</span>
          </button>
          <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 has-[[data-kept]]:opacity-100">
            {isFolder ? null : (
              <button
                type="button"
                title="Open: pin to Project Files and show"
                aria-label="Open file"
                className={ACTION_CLASS}
                onClick={(event) => { event.stopPropagation(); open(entry); }}
              >
                <Icon name="ArrowUpRight" className="size-3.5" aria-hidden="true" />
              </button>
            )}
            <CopyAddressButton address={entry.canonical} />
            {tab?.id === intentId ? <PinButton tab={tab} address={entry.canonical} /> : null}
          </span>
        </li>,
        ...(unfoldedHere ? rows(entry.address, depth + 1) : []),
      ];
    });
  };
  const listed = rows(root, 0);
  return (
    <>
      <FilterInput value={filter} onChange={setFilter} placeholder="Filter what is unfolded" />
      <div className="min-h-0 flex-1 overflow-auto px-2 py-2">
        {listed.length === 0
          ? <p className="px-2 py-6 text-center text-sm text-muted-foreground">Nothing unfolded matches the filter.</p>
          : <ul role="tree">{listed}</ul>}
      </div>
    </>
  );
}

const GROUPS: readonly { title: string; kinds: readonly FocusFolder["kind"][]; icon: string; folded?: true }[] = [
  { title: "Ticket", kinds: ["ticket", "worktree"], icon: "Target" },
  { title: "Projects", kinds: ["project", "workspace"], icon: "Folder" },
  { title: "Repositories", kinds: ["product"], icon: "GitBranch" },
  { title: "Reference repositories", kinds: ["reference"], icon: "FolderGit", folded: true },
  // The machine's own places, beside the ticket's: Duet's data folder and the person's home folder.
  { title: "My Computer", kinds: ["duet-data", "user-data"], icon: "Laptop" },
];

const ICON_BY_KIND: Partial<Record<FocusFolder["kind"], string>> = {
  ticket: "Target", worktree: "Fork", "user-data": "UserRound",
};

type FocusAnswer = { folders: FocusFolder[]; errors: string[] };

// The map stays beside every folder, and the viewer is mounted anew for each one. What the
// map showed and how the person left it are kept here, so that it doesn't blink or fold up.
const maps = new Map<string, { answer: FocusAnswer | null; filter: string; unfolded: ReadonlySet<string> }>();

/**
 * The map of everything the tab works with: its ticket, workspaces, repositories, and this computer's own folders.
 * It is the left column of the explorer: a click shows that folder on the right.
 */
export function FolderMap({ intentId, current: shownAddress }: { intentId: string; current: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const tab = useActiveIntent();
  const kept = maps.get(intentId);
  const [answer, setAnswer] = useState<FocusAnswer | null>(kept?.answer ?? null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState(kept?.filter ?? "");
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(kept?.unfolded ?? new Set());
  const picked = usePicks(intentId);
  maps.set(intentId, { answer, filter, unfolded });
  for (const folder of answer?.folders ?? []) knownFolders.add(folder.address);

  const load = useCallback(() => {
    let current = true;
    rpc.call("focusFolders", { intentId }).then(
      (next) => { if (current) { setAnswer(next); setError(null); } },
      (cause: unknown) => { if (current) setError(cause instanceof Error ? cause.message : String(cause)); },
    );
    return () => { current = false; };
  }, [rpc, intentId]);
  useEffect(() => load(), [load]);
  useRealtime(WORKSPACE_CHANGED_CHANNEL, load);

  if (error !== null && answer === null) {
    return <p role="alert" className="m-6 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>;
  }
  if (answer === null) {
    return <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">Loading the folders of this tab…</div>;
  }
  const filtering = filter.trim().length > 0;
  return (
    <>
      <FilterInput value={filter} onChange={setFilter} placeholder="Filter folders" focused={false} />
      <div className="min-h-0 flex-1 overflow-auto px-2 py-2">
        {answer.errors.map((line) => (
          <p key={line} role="alert" className="mx-2 mb-2 text-xs text-destructive">{line}</p>
        ))}
        {GROUPS.map((group) => {
          const folders = answer.folders.filter((folder) => group.kinds.includes(folder.kind));
          const shown = folders.filter((folder) => matches(folder.address, filter));
          if (folders.length === 0 || (filtering && shown.length === 0)) return null;
          const open = filtering || !group.folded || unfolded.has(group.title);
          return (
            <section key={group.title} aria-label={group.title} className="mb-3">
              <h2 className="flex h-7 items-center">
                <button
                  type="button"
                  disabled={!group.folded || filtering}
                  aria-expanded={open}
                  onClick={() => setUnfolded((previous) => {
                    const next = new Set(previous);
                    if (!next.delete(group.title)) next.add(group.title);
                    return next;
                  })}
                  className="flex items-center gap-1 rounded px-2 py-0.5 text-xs font-normal text-muted-foreground enabled:hover:text-foreground"
                >
                  {group.folded ? <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3" aria-hidden="true" /> : null}
                  <span>{group.title}</span>
                  <span className="opacity-60">{folders.length}</span>
                </button>
              </h2>
              {open ? (
                <ul>
                  {shown.map((folder) => (
                    <Row
                      key={folder.address}
                      icon={ICON_BY_KIND[folder.kind] ?? group.icon}
                      name={folder.address}
                      note={folder.exists ? (folder.kind === "worktree" ? "worktree" : undefined) : "not on this machine"}
                      dimmed={!folder.exists}
                      active={shownAddress === folder.address || shownAddress.startsWith(`${folder.address}/`)}
                      title={folder.path}
                      picked={picked.includes(folder.address)}
                      onPick={folder.exists ? () => togglePick(intentId, folder.address) : undefined}
                      onOpen={() => { chooseFolder(intentId, folder.address); showAddress(navigate, intentId, folder.address); }}
                      actions={
                        <>
                          <CopyAddressButton address={folder.address} />
                          {tab?.id === intentId ? <PinButton tab={tab} address={folder.address} /> : null}
                        </>
                      }
                    />
                  ))}
                </ul>
              ) : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
