import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import {
  experimental_Icon as Icon,
  experimental_SourceCode as SourceCode,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalPageTitle,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { AlphaDocument } from "./alpha-document";
import type { SessionStatus } from "./document-session";
import { useActiveIntent } from "./active-intent";
import {
  Breadcrumb, CopyAddressButton, FolderMap, FolderTree, forgetPlace, isKnownFolder, markFolders, PinButton, rememberPlace,
  SearchBar,
} from "./file-explorer";
import { formatByteSize, type NoticeFile } from "./file-notice";
import { parseMarkdownDocument } from "./frontmatter";
import { FrontmatterCard } from "./frontmatter-card";
import { webAddress, type ViewerPage } from "./intent-pages";
import { withImageUrls } from "./markdown-images";
import { MediaView } from "./media-view";
import { NoticeScreen } from "./notice-view";
import { watchScroll } from "./web-scroll";
import {
  holdPlace, intentPages, openSiteUrl, placeReached, reportWebScroll, savedWebPlace, waitingPlace, WEB_SITES, webLabel,
  webTabId, type WebPlace,
} from "./web-pages";
import {
  cancelReclaimHostFocus,
  reclaimHostFocus,
  type BrowserFocusBridge,
  type BrowserPageBridge,
} from "./web-shortcuts";
import type { AddressResult, rpcContract } from "./server";

const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

// ---------------------------------------------------------------------------
// Active main-area viewer state so sidebar items highlight while open.

export type ActiveMainView = ViewerPage | null;

let currentMainView: ActiveMainView = null;
const mainViewListeners = new Set<() => void>();

export function setActiveMainView(next: ActiveMainView): void {
  if (
    currentMainView?.kind === next?.kind &&
    ((currentMainView?.kind === "file" &&
      next?.kind === "file" &&
      currentMainView.address === next.address &&
      currentMainView.canonical === next.canonical &&
      currentMainView.intentId === next.intentId) ||
      (currentMainView?.kind === "web" &&
        next?.kind === "web" &&
        currentMainView.id === next.id &&
        currentMainView.intentId === next.intentId &&
        currentMainView.url === next.url &&
        currentMainView.touched === next.touched) ||
      (currentMainView?.kind === "search" &&
        next?.kind === "search" &&
        currentMainView.id === next.id &&
        currentMainView.intentId === next.intentId))
  ) {
    return;
  }
  currentMainView = next;
  for (const listener of mainViewListeners) listener();
}

function subscribeMainView(listener: () => void): () => void {
  mainViewListeners.add(listener);
  return () => {
    mainViewListeners.delete(listener);
  };
}

function getMainViewSnapshot(): ActiveMainView {
  return currentMainView;
}

export function useActiveMainView(): ActiveMainView {
  return useSyncExternalStore(
    subscribeMainView,
    getMainViewSnapshot,
    getMainViewSnapshot,
  );
}

// ---------------------------------------------------------------------------
// Helpers

export function decodeSubPath(subPath: string): string {
  return subPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join("/");
}

function decodeIntentSubPath(subPath: string): { path: string; intentId?: string } {
  const decoded = decodeSubPath(subPath);
  const [prefix, intentId, ...parts] = decoded.split("/");
  // Old links have no intent prefix.
  return prefix === "intent" && intentId
    ? { path: parts.join("/"), intentId }
    : { path: decoded };
}

/** A page: looked at first, and edited as source. */
const isPagePath = (path: string): boolean => /\.html?$/i.test(path);

function isMarkdownPath(path: string): boolean {
  return /\.(?:md|mdx|markdown)$/i.test(path);
}

const MARKDOWN_DOCUMENT_CSS = `
.duet-md-doc {
  font-size: 15px;
  line-height: 1.68;
}
.duet-md-doc h1 {
  font-size: 1.65rem;
  line-height: 1.25;
  font-weight: 700;
  letter-spacing: -0.015em;
  margin-top: 0.25rem;
  margin-bottom: 0.9rem;
}
.duet-md-doc h2 {
  font-size: 1.25rem;
  line-height: 1.35;
  font-weight: 650;
  letter-spacing: -0.01em;
  margin-top: 1.9rem;
  margin-bottom: 0.65rem;
}
.duet-md-doc h3 {
  font-size: 1.05rem;
  line-height: 1.4;
  font-weight: 600;
  margin-top: 1.35rem;
  margin-bottom: 0.45rem;
}
.duet-md-doc p {
  margin-bottom: 0.85rem;
}
.duet-md-doc ul,
.duet-md-doc ol {
  margin-bottom: 0.9rem;
}
.duet-md-doc li {
  margin-bottom: 0.3rem;
}
.duet-md-doc hr {
  margin-top: 1.5rem;
  margin-bottom: 1.5rem;
  border-color: var(--border);
}
.duet-md-doc blockquote {
  margin-top: 0.9rem;
  margin-bottom: 1.1rem;
  padding: 0.55rem 0.9rem;
  border-radius: 0 0.5rem 0.5rem 0;
  background: var(--surface-recessed, transparent);
}
.duet-md-doc img {
  border-radius: 0.6rem;
  border: 1px solid var(--border);
  margin-top: 0.75rem;
  margin-bottom: 1rem;
}
.duet-md-doc pre,
.duet-md-doc pre code {
  line-height: 1.28 !important;
  font-variant-ligatures: none;
}
`;

// ---------------------------------------------------------------------------
// File viewer panel (main page area)

export function useFilePageTitle({
  subPath,
}: PluginNavPanelProps): ExperimentalPageTitle | null {
  const { path: address } = decodeIntentSubPath(subPath);
  if (!address) return { title: "Project Files" };
  const name = address.split("/").at(-1) ?? address;
  return {
    title: address,
    windowTitle: `${name} · Duet`,
  };
}

// BB caches highlighted source by the `path` prop alone, and plugins cannot pass
// a cache key. A changed file would
// reuse stale lines and fail with "Line doesnt exist". The `<hash>/../` prefix
// makes the key follow the content while keeping the file name and extension.
function sourceCachePath(
  path: string,
  content: string,
): string {
  let hash = 0x811c9dc5;
  for (const char of `${path}\0${content}`) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
  }
  return `${(hash >>> 0).toString(36)}/../${path}`;
}

// Remount on a different route so a late file read cannot paint over the next file.
export function FileViewerPanel({ subPath }: PluginNavPanelProps) {
  return <FileViewer key={subPath} subPath={subPath} />;
}

type EditorModule = typeof import("./document-editor");
let editorModule: EditorModule | null = null;

/** The editor is loaded with the first text. Null while it loads, "failed" when this window can't get it. */
function useEditor(needed: boolean): EditorModule | "failed" | null {
  const [state, setState] = useState<EditorModule | "failed" | null>(editorModule);
  useEffect(() => {
    if (!needed || state !== null) return;
    let gone = false;
    import("./document-editor").then(
      (loaded) => {
        editorModule = loaded;
        if (!gone) setState(loaded);
      },
      () => { if (!gone) setState("failed"); },
    );
    return () => { gone = true; };
  }, [needed, state]);
  return state;
}

type MarkdownMode = "preview" | "source";
// Which texts this window showed last. The text itself, with what isn't saved, is with the editor:
// while it keeps one, coming back to it doesn't start with an empty page.
const RECENT_TEXTS = 30;
const recentTexts = new Map<string, Extract<AddressResult, { kind: "text" }>>();
const modes = new Map<string, MarkdownMode>();

function recentText(address: string): AddressResult | null {
  const file = recentTexts.get(address);
  return file && editorModule?.hasOpenDocument(file.canonical) ? file : null;
}

function rememberText(address: string, file: AddressResult) {
  recentTexts.delete(address);
  if (file.kind === "text") recentTexts.set(address, file);
  if (recentTexts.size > RECENT_TEXTS) recentTexts.delete(recentTexts.keys().next().value!);
}

/** Files change unseen when nobody has asked about them for ten minutes; this asks in time. */
const LOOK_AGAIN_MS = 4 * 60_000;

function FileViewer({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<typeof rpcContract>();
  const activeIntent = useActiveIntent();
  // The alpha path of a document or a folder. Without one, the map of the tab's folders.
  const { path: address, intentId } = useMemo(() => decodeIntentSubPath(subPath), [subPath]);
  const [file, setFile] = useState<AddressResult | null>(() => recentText(address));
  const [known] = useState(file !== null);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [look, setLook] = useState(0);
  const [status, setStatus] = useState<SessionStatus | null>(null);
  const documentIntentId = intentId ?? activeIntent?.id;
  const canonical = file?.canonical;
  const [markdownMode, setMarkdownMode] = useState<MarkdownMode>(() => modes.get(address) ?? "preview");
  const chooseMode = (mode: MarkdownMode) => {
    modes.set(address, mode);
    setMarkdownMode(mode);
  };

  useEffect(() => {
    if (!documentIntentId) {
      setActiveMainView(null);
      return;
    }
    setActiveMainView({ kind: "file", address, intentId: documentIntentId, ...(canonical ? { canonical } : {}) });
    return () => {
      setActiveMainView(null);
    };
  }, [documentIntentId, address, canonical]);

  // The tree on the right starts at the head of the address and is unfolded down to it.
  const treeRoot = address.split("/")[0] ?? "";
  if (file?.kind === "directory") markFolders(file.entries);
  // A folder is shown by the explorer: the map of the tab's folders on the left, its tree on the right.
  const isFolder = address === "" || file?.kind === "directory" || (file === null && isKnownFolder(address));
  useEffect(() => {
    if (!documentIntentId) return;
    if (error !== null) forgetPlace(documentIntentId, address);
    else if (isFolder) rememberPlace(documentIntentId, address);
  }, [documentIntentId, isFolder, address, error]);

  const isText = file?.kind === "text";
  const editor = useEditor(isText || file?.kind === "bytes");
  const requestSeqRef = useRef(0);
  const partRef = useRef<"start" | "end">("start");

  const showFile = useCallback((next: AddressResult) => {
    rememberText(address, next);
    setFile(next);
    setError(null);
  }, [address]);

  const fetchDocument = useCallback(() => {
    if (!address || !documentIntentId) return;
    const seq = ++requestSeqRef.current;
    rpc.call("openAddress", { address, intentId: documentIntentId, part: partRef.current }).then(
      (result) => { if (seq === requestSeqRef.current) showFile(result); },
      (cause: unknown) => {
        if (seq !== requestSeqRef.current) return;
        recentTexts.delete(address);
        setFile(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  }, [rpc, address, documentIntentId, showFile]);

  // A text looks at the disk by itself: only its editor knows what is being saved.
  const editing = isText && editor !== null && editor !== "failed";
  const refresh = useCallback(() => {
    if (editing) setLook((count) => count + 1);
    else fetchDocument();
  }, [editing, fetchDocument]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!address || !documentIntentId) return;
    if (!known) fetchDocument();
    const again = () => refreshRef.current();
    const timer = window.setInterval(again, LOOK_AGAIN_MS);
    window.addEventListener("focus", again);
    return () => {
      requestSeqRef.current += 1;
      window.clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [address, documentIntentId, fetchDocument, known]);

  const lookAgain = useCallback(() => {
    recentTexts.delete(address);
    setFile(null);
    setStatus(null);
    fetchDocument();
  }, [address, fetchDocument]);

  useRealtime(WORKSPACE_CHANGED_CHANNEL, () => refreshRef.current());

  const hasModes = (isText || file?.kind === "bytes") && (isMarkdownPath(file.path) || isPagePath(file.path));
  const mode: MarkdownMode = hasModes ? markdownMode : "source";

  if (!documentIntentId) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        Choose a tab to see its files.
      </div>
    );
  }

  const size = file === null || file.kind === "directory" || file.kind === "same" ? null : isText && status ? status.size : file.size;
  const about = file !== null && file.kind !== "directory" && file.kind !== "same"
    ? { address: file.canonical, absolutePath: file.absolutePath, size: file.size } : null;

  return (
    <div data-duet-file-page="" className="flex h-full min-h-0 w-full flex-col bg-background text-foreground">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-3 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
          <Breadcrumb intentId={documentIntentId} address={address} />
          {size !== null ? <span className="shrink-0 text-muted-foreground">· {formatByteSize(size)}</span> : null}
          <SaveNote status={status} />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {canonical ? <CopyAddressButton address={canonical} /> : null}
          {canonical && activeIntent?.id === documentIntentId ? <PinButton tab={activeIntent} address={canonical} /> : null}
          {hasModes ? (
            <div
              role="group"
              aria-label="View mode"
              className="inline-flex items-center rounded-md border border-border p-0.5"
            >
              {(["preview", "source"] as const).map((one) => (
                <button
                  key={one}
                  type="button"
                  aria-pressed={markdownMode === one}
                  onClick={() => chooseMode(one)}
                  className={`rounded px-2 py-0.5 text-xs transition-colors ${
                    markdownMode === one
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {one === "preview" ? "Preview" : "Source"}
                </button>
              ))}
            </div>
          ) : null}
          {address ? <button
            type="button"
            onClick={() => { setReload((count) => count + 1); refresh(); }}
            title="Look at the disk again. Text that isn't saved stays."
            aria-label="Reload from disk"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Icon name="RotateCcw" className="size-3" aria-hidden="true" />
            <span>Reload</span>
          </button> : null}
        </div>
      </div>

      {isFolder ? (
        <>
        <SearchBar intentId={documentIntentId} />
        <div className="flex min-h-0 flex-1">
          <div className="flex w-72 shrink-0 flex-col border-r border-border">
            <FolderMap intentId={documentIntentId} current={address} />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            {error !== null ? (
              <p role="alert" className="m-6 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                {error}
              </p>
            ) : address ? (
              <FolderTree key={treeRoot} intentId={documentIntentId} root={treeRoot} reveal={address} />
            ) : (
              <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
                Choose a folder on the left.
              </div>
            )}
          </div>
        </div>
        </>
      ) : (
      <div className="min-h-0 flex-1 overflow-auto" style={{ containerType: "inline-size" }}>
        <style>{MARKDOWN_DOCUMENT_CSS}</style>
        {error !== null ? (
          <div className="p-6">
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              {error}
            </p>
          </div>
        ) : file === null || about === null || file.kind === "same" || ((isText || file.kind === "bytes") && editor === null) ? (
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            Loading {address}…
          </div>
        ) : file.kind === "image" ? (
          <ImageView key={file.dataUrl.length} url={file.dataUrl} name={file.name} file={about} />
        ) : file.kind === "media" ? (
          <MediaView file={about} media={file.media} version={file.version} name={file.name} />
        ) : file.kind === "other" ? (
          <NoticeScreen file={about} trouble={file.reason === "format" ? { kind: "format", type: file.type } : { kind: "image-too-large" }} />
        ) : editor === "failed" || editor === null ? (
          <PlainView file={file} intentId={documentIntentId} mode={mode} />
        ) : file.kind === "text" ? (
          <editor.TextDocument key={file.canonical} file={file} intentId={documentIntentId} mode={mode} look={look} reload={reload}
            onStatus={setStatus} onLeft={lookAgain} />
        ) : (
          <editor.RawText key={file.canonical} file={file} intentId={documentIntentId} mode={mode} reload={reload}
            onPart={(part) => { partRef.current = part; fetchDocument(); }} />
        )}
      </div>
      )}
    </div>
  );
}

/** Whether what the person typed is on disk. */
function SaveNote({ status }: { status: SessionStatus | null }) {
  if (!status) return null;
  if (!status.dirty) return status.saved ? <span role="status" className="shrink-0 text-muted-foreground">Saved</span> : null;
  const { problem, failure } = status;
  if (problem === null && failure === null) return <span role="status" className="shrink-0 text-muted-foreground">Saving…</span>;
  const reason = problem === null ? failure : {
    conflict: "The file changed on disk.", gone: "The file isn't there any more.", other: "Something else has taken the file's place.",
  }[problem.kind];
  return (
    <span role="alert" className="flex min-w-0 shrink-0 text-destructive"
      title={`${reason}${status.kept ? " Your text is kept in this browser." : ""}`}>
      <span className="shrink-0 font-medium">Not saved</span>
      {problem === null ? <span className="max-w-64 truncate">: {failure}</span> : null}
    </span>
  );
}

function ImageView({ url, name, file }: { url: string; name: string; file: NoticeFile }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <NoticeScreen file={file} trouble={{ kind: "unplayable", what: "image" }} />;
  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <img src={url} alt={name} onError={() => setFailed(true)} className="max-h-[80vh] max-w-full rounded-md border border-border object-contain" />
    </div>
  );
}

/** Reading without the editor, for a window that couldn't load it: after an update it may ask for a file that is gone. */
function PlainView({ file, intentId, mode }: {
  file: Extract<AddressResult, { kind: "text" | "bytes" }>; intentId: string; mode: MarkdownMode;
}) {
  const content = useMemo(() => file.kind === "text" ? file.content
    : new TextDecoder().decode(Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0))), [file]);
  const parsed = useMemo(() => parseMarkdownDocument(content), [content]);
  return (
    <>
      <p role="alert" className="border-b border-border bg-warning/15 px-3 py-1.5 text-xs">
        The editor didn't load, so this text is only shown. Reload the window to edit it.
      </p>
      {mode === "preview" && isMarkdownPath(file.path) ? (
        <div className="duet-md-doc mx-auto max-w-3xl px-6 py-7 md:px-10">
          <FrontmatterCard {...parsed} />
          <AlphaDocument intentId={intentId} content={withImageUrls(parsed.body, file.canonical)} />
        </div>
      ) : <SourceCode content={content} path={sourceCachePath(file.path, content)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Web page viewer panel (main page area)

interface DesktopBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DesktopBrowserState {
  tabId: string;
  url: string;
  title: string | null;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  errorText: string | null;
}

interface DesktopBrowserApi extends BrowserPageBridge, BrowserFocusBridge {
  attach(request: {
    tabId: string;
    threadId: string;
    url: string;
    bounds: DesktopBrowserBounds;
    visible: boolean;
  }): void;
  detach(tabId: string): void;
  navigate(request: { tabId: string; url: string }): void;
  goBack(tabId: string): void;
  goForward(tabId: string): void;
  reload(tabId: string): void;
  setBounds(request: { tabId: string; bounds: DesktopBrowserBounds }): void;
  setVisible(request: { tabId: string; visible: boolean }): void;
  onState(listener: (state: DesktopBrowserState) => void): () => void;
}

export function getDesktopBrowser(): DesktopBrowserApi | null {
  if (typeof window === "undefined") return null;
  const desktop = (
    window as unknown as { bbDesktop?: { browser?: DesktopBrowserApi } }
  ).bbDesktop;
  return desktop?.browser ?? null;
}

function measureElementBounds(element: HTMLElement): DesktopBrowserBounds {
  const rect = element.getBoundingClientRect();
  const x = Math.max(0, Math.round(rect.left));
  const y = Math.max(0, Math.round(rect.top));
  const maxWidth = Math.max(0, window.innerWidth - x);
  const maxHeight = Math.max(0, window.innerHeight - y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(maxWidth, Math.round(rect.width))),
    height: Math.max(0, Math.min(maxHeight, Math.round(rect.height))),
  };
}

function boundsEqual(
  a: DesktopBrowserBounds | null,
  b: DesktopBrowserBounds,
): boolean {
  return (
    a !== null &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

function normalizeUserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "https://www.google.com";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!trimmed.includes(" ") && trimmed.includes(".")) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export function hasBlockingModalOverlay(): boolean {
  if (typeof document === "undefined") return false;
  return (
    document.querySelector(
      '[role="dialog"][data-state="open"], [aria-modal="true"], [data-sidebar-shelf="open"], [data-duet-menu]',
    ) !== null
  );
}

function resolveSiteFromSubPath(subPath: string): {
  siteId: string;
  initialUrl: string;
  label: string;
} {
  const decoded = decodeIntentSubPath(subPath).path || "google";
  const preset = WEB_SITES.find((site) => site.id === decoded);
  if (preset) {
    return {
      siteId: preset.id,
      initialUrl: preset.url,
      label: preset.label,
    };
  }
  // A page the tab keeps open carries its address in its ID.
  const kept = openSiteUrl(decoded);
  if (kept) return { siteId: decoded, initialUrl: kept, label: webLabel(kept) };
  const url = normalizeUserUrl(decoded);
  return {
    siteId: decoded,
    initialUrl: url,
    label: decoded,
  };
}

export function useWebPageTitle({
  subPath,
}: PluginNavPanelProps): ExperimentalPageTitle | null {
  const { label } = resolveSiteFromSubPath(subPath);
  return {
    title: label,
    windowTitle: `${label} · Duet`,
  };
}

export function WebViewerPanel({ subPath }: PluginNavPanelProps) {
  const active = useActiveIntent();
  const intentId = decodeIntentSubPath(subPath).intentId ?? active?.id ?? "";
  const { siteId, initialUrl } = resolveSiteFromSubPath(subPath);
  // The address comes with the tab. Opening the bookmark first would lose the place.
  if (!active) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        Select a workspace tab to see its web pages.
      </div>
    );
  }
  const tabId = webTabId(intentId, siteId);
  return <WebViewer key={tabId} tabId={tabId} intentId={intentId} siteId={siteId} initialUrl={initialUrl}
    place={() => {
      const restored = waitingPlace(tabId);
      if (restored || active.id !== intentId) return { restored };
      const page = intentPages.get(active);
      if (page?.kind === "web" && page.id === siteId) return { url: webAddress(page.url) ?? undefined };
      return { restored: page ? undefined : savedWebPlace(active.page, siteId, active.open) };
    }} />;
}

function WebViewer({ tabId, intentId, siteId, initialUrl, place }: {
  tabId: string;
  intentId: string;
  siteId: string;
  initialUrl: string;
  /** Where to open the site: the place saved with the ticket, or the address this window remembers. */
  place: () => { restored?: WebPlace; url?: string };
}) {
  const navigate = useBbNavigate();
  const [{ restored, url: remembered }] = useState(place);
  const startUrl = restored?.url ?? remembered ?? initialUrl;
  const threadScopeId = "duet-shell-web";

  const [desktopBrowser] = useState(getDesktopBrowser);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastBoundsRef = useRef<DesktopBrowserBounds | null>(null);

  const [currentUrl, setCurrentUrl] = useState(startUrl);
  const [addressInput, setAddressInput] = useState(startUrl);
  const [browserState, setBrowserState] = useState<DesktopBrowserState | null>(
    null,
  );
  const [isModalOccluding, setIsModalOccluding] = useState(
    hasBlockingModalOverlay,
  );

  // Until the person touches the page, a change of address is the site's own doing.
  const [touched, setTouched] = useState(false);
  const cancelRestore = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    setActiveMainView({ kind: "web", id: siteId, intentId, url: currentUrl, touched });
    return () => {
      setActiveMainView(null);
    };
  }, [siteId, intentId, currentUrl, touched]);

  useEffect(() => {
    if (desktopBrowser === null) return;
    if (restored) holdPlace(tabId, restored);
    // A saved page without a position was left at its top.
    const restore = restored ? { url: restored.url, scroll: restored.scroll ?? 0 } : null;
    const scroll = watchScroll(desktopBrowser, tabId, restore, (report) => {
      if ("touched" in report) setTouched(true);
      else reportWebScroll(intentId, siteId, report);
    });
    cancelRestore.current = scroll?.cancelRestore;
    return scroll?.dispose;
  }, [desktopBrowser, tabId, intentId, siteId, restored]);

  // Hide the native Electron WebContentsView while modals (e.g. Cmd+K palette) are open.
  useEffect(() => {
    if (desktopBrowser === null || typeof document === "undefined") return;
    let frame: number | null = null;
    const check = () => {
      setIsModalOccluding(hasBlockingModalOverlay());
    };
    const observer = new MutationObserver(() => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        check();
      });
    });
    check();
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "aria-modal", "data-sidebar-shelf"],
    });
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [desktopBrowser]);

  // Attach and sync the native Electron WebContentsView over containerRef.
  useEffect(() => {
    if (desktopBrowser === null) return;
    const element = containerRef.current;
    if (element === null) return;

    const initialBounds = measureElementBounds(element);
    lastBoundsRef.current = initialBounds;

    const visible = !hasBlockingModalOverlay();
    if (visible) cancelReclaimHostFocus();
    const syncBounds = () => {
      const target = containerRef.current;
      if (target === null) return;
      const next = measureElementBounds(target);
      if (!boundsEqual(lastBoundsRef.current, next)) {
        lastBoundsRef.current = next;
        desktopBrowser.setBounds({ tabId, bounds: next });
      }
    };

    let checked = restored === undefined;
    // The address this tab is being sent away from, until the browser has left it.
    let leaving: { url: string; loading: boolean } | null = null;
    const unsubscribeState = desktopBrowser.onState((state) => {
      if (state.tabId !== tabId) return;
      setBrowserState(state);
      const url = webAddress(state.url);
      if (!url) return;
      if (!checked && url !== webAddress(startUrl)) {
        // BB kept this page alive under the same key, at another address.
        leaving = { url, loading: false };
        desktopBrowser.navigate({ tabId, url: startUrl });
      }
      checked = true;
      if (leaving) {
        const left = url !== leaving.url || (leaving.loading && !state.isLoading);
        leaving.loading ||= state.isLoading;
        // Still the previous document: the person isn't there.
        if (!left) return;
        leaving = null;
      }
      if (!state.isLoading && !state.errorText) placeReached(tabId);
      setCurrentUrl(state.url);
      setAddressInput(state.url);
    });

    desktopBrowser.attach({
      tabId,
      threadId: threadScopeId,
      url: startUrl,
      bounds: initialBounds,
      visible,
    });

    const raf = requestAnimationFrame(syncBounds);
    const resizeObserver = new ResizeObserver(syncBounds);
    resizeObserver.observe(element);
    const capture = { capture: true };
    window.addEventListener("resize", syncBounds);
    window.addEventListener("bb:browser-view-bounds-sync", syncBounds);
    document.addEventListener("transitionend", syncBounds, capture);

    return () => {
      cancelAnimationFrame(raf);
      unsubscribeState();
      resizeObserver.disconnect();
      window.removeEventListener("resize", syncBounds);
      window.removeEventListener("bb:browser-view-bounds-sync", syncBounds);
      document.removeEventListener("transitionend", syncBounds, capture);
      lastBoundsRef.current = null;
      desktopBrowser.setVisible({ tabId, visible: false });
      reclaimHostFocus(desktopBrowser);
    };
  }, [desktopBrowser, tabId, startUrl, restored]);

  useEffect(() => {
    if (desktopBrowser === null) return;
    if (!isModalOccluding) cancelReclaimHostFocus();
    desktopBrowser.setVisible({ tabId, visible: !isModalOccluding });
    if (isModalOccluding) reclaimHostFocus(desktopBrowser);
  }, [desktopBrowser, tabId, isModalOccluding]);

  /** The person leaves the page that was restored: the next one starts where it likes. */
  const moveOn = () => {
    setTouched(true);
    placeReached(tabId);
    cancelRestore.current?.();
  };

  const handleSubmitAddress = (event: FormEvent) => {
    event.preventDefault();
    const targetUrl = normalizeUserUrl(addressInput);
    moveOn();
    setCurrentUrl(targetUrl);
    setAddressInput(targetUrl);
    if (desktopBrowser !== null) {
      desktopBrowser.navigate({ tabId, url: targetUrl });
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground">
      <form
        onSubmit={handleSubmitAddress}
        className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-3 text-xs"
      >
        {desktopBrowser !== null ? (
          <>
            <button
              type="button"
              disabled={!browserState?.canGoBack}
              onClick={() => { moveOn(); desktopBrowser.goBack(tabId); }}
              title="Back"
              aria-label="Back"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
            >
              <Icon name="ChevronLeft" className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={!browserState?.canGoForward}
              onClick={() => { moveOn(); desktopBrowser.goForward(tabId); }}
              title="Forward"
              aria-label="Forward"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
            >
              <Icon name="ChevronRight" className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => desktopBrowser.reload(tabId)}
              title="Reload page"
              aria-label="Reload page"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Icon name="RotateCw" className="size-3.5" aria-hidden="true" />
            </button>
          </>
        ) : null}

        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 py-1">
          <Icon
            name="Globe"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="text"
            value={addressInput}
            onChange={(event) => setAddressInput(event.target.value)}
            aria-label="Page URL or search query"
            placeholder="Enter URL or search Google…"
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>

        <button
          type="button"
          onClick={() => navigate.openUrl(currentUrl)}
          title="Open in external browser"
          aria-label="Open in external browser"
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Icon name="ExternalLink" className="size-3" aria-hidden="true" />
          <span>External</span>
        </button>
      </form>

      {desktopBrowser !== null ? (
        <div
          ref={containerRef}
          className="relative min-h-0 flex-1 bg-background"
        >
          {browserState?.errorText ? (
            <div className="flex h-full items-center justify-center p-6 text-sm text-destructive">
              {browserState.errorText}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-sm">
          <a href={currentUrl} target="_blank" rel="noreferrer" className="break-all text-primary underline underline-offset-4">
            {currentUrl}
          </a>
        </div>
      )}
    </div>
  );
}
