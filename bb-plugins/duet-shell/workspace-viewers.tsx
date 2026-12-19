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
  Markdown,
  experimental_Icon as Icon,
  experimental_SourceCode as SourceCode,
  useBbNavigate,
  useRealtime,
  useRpc,
  type ExperimentalPageTitle,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { AlphaDocument } from "./alpha-document";
import { useActiveIntent } from "./active-intent";
import { intentSubPath, webAddress, type ViewerPage } from "./intent-pages";
import { watchScroll } from "./web-scroll";
import { holdPlace, intentPages, placeReached, reportWebScroll, savedWebPlace, waitingPlace, WEB_SITES, webTabId, type WebPlace } from "./web-pages";
import {
  cancelReclaimHostFocus,
  reclaimHostFocus,
  type BrowserFocusBridge,
  type BrowserPageBridge,
} from "./web-shortcuts";
import type { WorkspaceFileResult, rpcContract } from "./server";

const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

// ---------------------------------------------------------------------------
// Active main-area viewer state so sidebar items highlight while open.

export type ActiveMainView = ViewerPage | null;

let currentMainView: ActiveMainView = null;
const mainViewListeners = new Set<() => void>();

function setActiveMainView(next: ActiveMainView): void {
  if (
    currentMainView?.kind === next?.kind &&
    ((currentMainView?.kind === "file" &&
      next?.kind === "file" &&
      currentMainView.path === next.path &&
      currentMainView.root === next.root &&
      currentMainView.intentId === next.intentId) ||
      (currentMainView?.kind === "web" &&
        next?.kind === "web" &&
        currentMainView.id === next.id &&
        currentMainView.intentId === next.intentId &&
        currentMainView.url === next.url &&
        currentMainView.touched === next.touched))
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

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isMarkdownPath(path: string): boolean {
  return /\.(?:md|mdx|markdown)$/i.test(path);
}

interface ParsedMarkdownDocument {
  frontmatter: ReadonlyArray<{ key: string; value: string }>;
  body: string;
}

function parseMarkdownDocument(raw: string): ParsedMarkdownDocument {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!match) {
    return { frontmatter: [], body: raw };
  }
  const fields: Array<{ key: string; value: string }> = [];
  for (const line of match[1]!.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    let value = trimmed.slice(colon + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (key) fields.push({ key, value });
  }
  return {
    frontmatter: fields,
    body: raw.slice(match[0].length),
  };
}

function resolveRelativeWorkspacePath(
  markdownFilePath: string,
  targetUrl: string,
): string | null {
  const trimmed = targetUrl.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return null;
  }
  const cleanUrl = trimmed.split(/[?#]/)[0] ?? "";
  if (!cleanUrl) return null;
  const dirParts = markdownFilePath.split("/").slice(0, -1);
  for (const part of cleanUrl.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (dirParts.length === 0) return null;
      dirParts.pop();
    } else {
      dirParts.push(part);
    }
  }
  return dirParts.length > 0 ? dirParts.join("/") : null;
}

function rewriteRelativeMarkdownImages(
  markdownBody: string,
  markdownFilePath: string,
  intentId?: string,
): string {
  return markdownBody.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
    (full, alt: string, rawSrc: string, title: string | undefined) => {
      let decodedSrc = rawSrc;
      try {
        decodedSrc = decodeURIComponent(rawSrc);
      } catch {
        // Keep as-is if not percent-encoded.
      }
      const resolved = resolveRelativeWorkspacePath(
        markdownFilePath,
        decodedSrc,
      );
      if (resolved === null) return full;
      const params = new URLSearchParams({ path: resolved });
      if (intentId !== undefined) params.set("intentId", intentId);
      const assetUrl = `/api/v1/plugins/duet-shell/http/asset?${params}`;
      return title !== undefined
        ? `![${alt}](${assetUrl} "${title}")`
        : `![${alt}](${assetUrl})`;
    },
  );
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
  const { path: filePath } = decodeIntentSubPath(subPath);
  if (!filePath) return { title: "File" };
  const fileName = filePath.split("/").at(-1) ?? filePath;
  return {
    title: filePath,
    windowTitle: `${fileName} · Duet`,
  };
}

// BB caches highlighted source by the `path` prop alone, and plugins cannot pass
// a cache key. A changed file (or the same relative path in another intent) would
// reuse stale lines and fail with "Line doesnt exist". The `<hash>/../` prefix
// makes the key follow the content while keeping the file name and extension.
function sourceCachePath(
  intentId: string | undefined,
  path: string,
  content: string,
): string {
  let hash = 0x811c9dc5;
  for (const char of `${intentId ?? ""}\0${path}\0${content}`) {
    hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
  }
  return `${(hash >>> 0).toString(36)}/../${path}`;
}

// Remount on a different route so a late file read cannot paint over the next file.
export function FileViewerPanel({ subPath }: PluginNavPanelProps) {
  return <FileViewer key={subPath} subPath={subPath} />;
}

function FileViewer({ subPath }: PluginNavPanelProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const activeIntent = useActiveIntent();
  const fileRequest = useMemo(() => decodeIntentSubPath(subPath), [subPath]);
  const { path: filePath, intentId } = fileRequest;
  const [file, setFile] = useState<WorkspaceFileResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [documentRoot, setDocumentRoot] = useState<{ id: string; root: string } | null>(null);
  const documentIntentId = intentId ?? activeIntent?.id;
  useEffect(() => {
    if (!documentIntentId || (activeIntent?.id === documentIntentId && activeIntent.path)) return;
    let current = true;
    rpc.call("listIntents",null).then(({ intents }) => {
      const tab = intents.find(i => i.id === documentIntentId);
      if (current && tab?.path) setDocumentRoot({id:tab.id,root:tab.path});
    }).catch(() => {});
    return () => { current=false; };
  },[rpc,documentIntentId,activeIntent]);
  const alphaRoot = activeIntent && documentIntentId === activeIntent.id ? activeIntent.path :
    documentRoot?.id === documentIntentId ? documentRoot?.root : undefined;
  // The address has no root in it. If the ticket changes its first workspace, the same
  // name would open another document, so this one closes and the new folder is shown.
  const openedRoot = useRef<string | null | undefined>(undefined);
  openedRoot.current ??= alphaRoot;
  const root = openedRoot.current;
  const moved = Boolean(filePath && documentIntentId && root && alphaRoot && alphaRoot !== root);
  useEffect(() => {
    if (moved) navigate.toPluginPanel("file", { subPath: intentSubPath(documentIntentId!, ""), replace: true });
  }, [moved, navigate, documentIntentId]);
  const [markdownMode, setMarkdownMode] = useState<"preview" | "source">(
    "preview",
  );

  useEffect(() => {
    // Until the folder is known, the document isn't a page of any tab.
    if (!filePath || !documentIntentId || root === undefined) {
      setActiveMainView(null);
      return;
    }
    setActiveMainView({ kind: "file", path: filePath, intentId: documentIntentId, root });
    return () => {
      setActiveMainView(null);
    };
  }, [documentIntentId, filePath, root]);

  const resolvedRequest = useMemo(
    () =>
      filePath && documentIntentId && !moved
        ? { path: filePath, intentId: documentIntentId, ...(root ? { root } : {}) }
        : null,
    [filePath, documentIntentId, root, moved],
  );

  const requestSeqRef = useRef(0);

  const fetchDocument = useCallback(
    (req: { path: string; intentId: string; root?: string }, mode: "initial" | "reload" | "refresh") => {
      const seq = ++requestSeqRef.current;
      if (mode !== "refresh") setIsLoading(true);
      rpc.call("readWorkspaceFile", req).then(
        (result) => {
          if (seq !== requestSeqRef.current) return;
          if (mode === "initial") {
            setFile(result);
            setMarkdownMode("preview");
          } else {
            setFile((prev) => {
              if (prev?.path !== result.path) {
                setMarkdownMode("preview");
              }
              return result;
            });
          }
          setError(null);
          setIsLoading(false);
        },
        (cause: unknown) => {
          if (seq !== requestSeqRef.current) return;
          setError(cause instanceof Error ? cause.message : String(cause));
          setIsLoading(false);
        },
      );
    },
    [rpc],
  );

  const loadFile = useCallback(() => {
    if (!resolvedRequest) {
      requestSeqRef.current += 1;
      setFile(null);
      setError(null);
      return;
    }
    fetchDocument(resolvedRequest, "reload");
  }, [fetchDocument, resolvedRequest]);

  useEffect(() => {
    if (!resolvedRequest) {
      requestSeqRef.current += 1;
      setFile(null);
      setError(null);
      return () => {
        requestSeqRef.current += 1;
      };
    }
    fetchDocument(resolvedRequest, "initial");
    const onFocus = () => {
      fetchDocument(resolvedRequest, "refresh");
    };
    window.addEventListener("focus", onFocus);
    return () => {
      requestSeqRef.current += 1;
      window.removeEventListener("focus", onFocus);
    };
  }, [fetchDocument, resolvedRequest]);

  useRealtime(WORKSPACE_CHANGED_CHANNEL, () => {
    if (!resolvedRequest) return;
    fetchDocument(resolvedRequest, "refresh");
  });

  const isMarkdown = file?.kind === "text" && isMarkdownPath(file.path);
  const parsedMarkdown = useMemo(() => {
    if (!isMarkdown || file?.kind !== "text") return null;
    const parsed = parseMarkdownDocument(file.content);
    return {
      frontmatter: parsed.frontmatter,
      body: rewriteRelativeMarkdownImages(parsed.body, file.path, documentIntentId),
    };
  }, [isMarkdown, file, documentIntentId]);

  if (!filePath) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        Select a file in Project Files to view it here.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background text-foreground">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-4 text-xs">
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
          <Icon name="File" className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate font-medium text-foreground">
            {filePath}
          </span>
          {file !== null ? (
            <span className="shrink-0 text-muted-foreground">
              · {formatByteSize(file.size)}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isMarkdown ? (
            <div
              role="group"
              aria-label="Markdown view mode"
              className="inline-flex items-center rounded-md border border-border p-0.5"
            >
              <button
                type="button"
                onClick={() => setMarkdownMode("preview")}
                className={`rounded px-2 py-0.5 text-xs transition-colors ${
                  markdownMode === "preview"
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Preview
              </button>
              <button
                type="button"
                onClick={() => setMarkdownMode("source")}
                className={`rounded px-2 py-0.5 text-xs transition-colors ${
                  markdownMode === "source"
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Source
              </button>
            </div>
          ) : null}
          <button
            type="button"
            onClick={loadFile}
            title="Reload file from disk"
            aria-label="Reload file from disk"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Icon name="RotateCw" className="size-3" aria-hidden="true" />
            <span>Reload</span>
          </button>
        </div>
      </div>

      <div
        className="min-h-0 flex-1 overflow-auto"
        style={{ containerType: "inline-size" }}
      >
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
        ) : file === null || (isLoading && file.path !== filePath) ? (
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            Loading {filePath}…
          </div>
        ) : file.kind === "image" ? (
          <div className="flex min-h-full items-center justify-center p-6">
            <img
              src={file.dataUrl}
              alt={file.name}
              className="max-h-[80vh] max-w-full rounded-md border border-border object-contain"
            />
          </div>
        ) : file.kind === "too-large" ? (
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            File is too large to preview ({formatByteSize(file.size)}).
          </div>
        ) : file.kind !== "text" ? (
          <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
            Binary file ({formatByteSize(file.size)}) cannot be rendered as
            text.
          </div>
        ) : parsedMarkdown !== null && markdownMode === "preview" ? (
          <div className="duet-md-doc mx-auto max-w-3xl px-6 py-7 md:px-10">
            {parsedMarkdown.frontmatter.length > 0 ? (
              <dl className="mb-6 flex flex-wrap gap-x-5 gap-y-1.5 rounded-lg border border-border bg-muted/35 px-3.5 py-2.5 text-xs">
                {parsedMarkdown.frontmatter.map(({ key, value }) => (
                  <div key={key} className="inline-flex items-baseline gap-1.5">
                    <dt className="text-muted-foreground">{key}:</dt>
                    <dd className="font-medium text-foreground">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {documentIntentId && alphaRoot ? <AlphaDocument key={documentIntentId+":"+file.path} intentId={documentIntentId} root={alphaRoot} content={parsedMarkdown.body} /> :
              <Markdown content={parsedMarkdown.body} />}
          </div>
        ) : (
          <div className="min-h-full">
            <SourceCode
              content={file.content}
              path={sourceCachePath(documentIntentId, file.path, file.content)}
            />
          </div>
        )}
      </div>
    </div>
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
        Select a focus tab to see its web pages.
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
      return { restored: page ? undefined : savedWebPlace(active.page, siteId) };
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
