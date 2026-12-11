import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  experimental_Icon as Icon,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { WorkspaceEntry, rpcContract } from "./server";
import { useActiveIntent, useDuetReady } from "./active-intent";
import { WEB_SITES, intentFileSubPath, useActiveMainView } from "./workspace-viewers";

const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const HOST_ATTRIBUTE = "data-duet-project-files";

// bb has no slot for adding a section to the thread list, so this relies on
// bb's internal markup: the thread list plugin's root is a direct child of the
// sidebar's scroll area. Section sidebars (Settings, Plugins, Skills) use the
// same scroll area but have no plugin root there.
const THREAD_LIST_SELECTOR = `[data-sidebar="content"] > [data-bb-plugin]:not([${HOST_ATTRIBUTE}])`;

/** Keeps an element right after the thread list, even when bb remounts the list. */
function useHostAfterThreadList(): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const element = document.createElement("div");
    element.setAttribute(HOST_ATTRIBUTE, "");
    // bb scopes the plugin's styles to these attributes.
    element.setAttribute("data-bb-plugin-root", "");
    element.setAttribute("data-bb-plugin", "duet-shell");

    const place = () => {
      const list = document.querySelector(THREAD_LIST_SELECTOR);
      if (list === null) return;
      const isPlaced =
        element.parentElement === list.parentElement &&
        (list.compareDocumentPosition(element) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0;
      if (!isPlaced) list.after(element);
    };

    // The page changes constantly while agents reply: check once per frame at most.
    let frame: number | null = null;
    const observer = new MutationObserver(() => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        place();
      });
    });

    place();
    observer.observe(document.body, { childList: true, subtree: true });
    setHost(element);

    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      element.remove();
    };
  }, []);

  return host;
}

interface DirectoryTreeRowsProps {
  entries: readonly WorkspaceEntry[];
  depth: number;
  expandedDirs: ReadonlySet<string>;
  childrenByDir: ReadonlyMap<string, readonly WorkspaceEntry[]>;
  activeFilePath: string | null;
  onToggleDir: (dirPath: string) => void;
  onSelectFile: (filePath: string) => void;
}

function DirectoryTreeRows({
  entries,
  depth,
  expandedDirs,
  childrenByDir,
  activeFilePath,
  onToggleDir,
  onSelectFile,
}: DirectoryTreeRowsProps) {
  return (
    <ul className={depth === 0 ? "mt-1" : ""}>
      {entries.map((entry) => {
        const isDir = entry.kind === "directory";
        const isExpanded = isDir && expandedDirs.has(entry.path);
        const isActiveFile = !isDir && activeFilePath === entry.path;
        const paddingLeftPx = 8 + depth * 14;
        const nested = isDir ? childrenByDir.get(entry.path) : undefined;

        return (
          <li key={entry.path}>
            <button
              type="button"
              title={entry.path}
              style={{ paddingLeft: `${paddingLeftPx}px` }}
              onClick={() =>
                isDir ? onToggleDir(entry.path) : onSelectFile(entry.path)
              }
              className={`flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-sm transition-colors ${
                isActiveFile
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-sidebar-foreground hover:bg-sidebar-accent/60"
              }`}
            >
              {isDir ? (
                <Icon
                  name={isExpanded ? "ChevronDown" : "ChevronRight"}
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              ) : (
                <span className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <Icon
                name={isDir ? "Folder" : "File"}
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            </button>
            {isDir && isExpanded && nested !== undefined ? (
              <DirectoryTreeRows
                entries={nested}
                depth={depth + 1}
                expandedDirs={expandedDirs}
                childrenByDir={childrenByDir}
                activeFilePath={activeFilePath}
                onToggleDir={onToggleDir}
                onSelectFile={onSelectFile}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function ProjectFiles({ intentId, rootPath }: { intentId: string; rootPath: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const activeView = useActiveMainView();

  const [rootEntries, setRootEntries] = useState<WorkspaceEntry[] | null>(null);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(
    () => new Set(),
  );
  const expandedDirsRef = useRef(expandedDirs);
  expandedDirsRef.current = expandedDirs;
  const [childrenByDir, setChildrenByDir] = useState<
    Map<string, readonly WorkspaceEntry[]>
  >(() => new Map());
  const [error, setError] = useState<string | null>(null);

  const loadDir = useCallback(
    (dirPath: string) =>
      rpc.call("listDirectory", { path: dirPath, intentId }).then((res) => res.entries),
    [rpc, intentId],
  );

  const refreshLoaded = useCallback(() => {
    loadDir("").then(
      (entries) => {
        setRootEntries(entries);
        setError(null);
      },
      (cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    for (const dirPath of expandedDirsRef.current) {
      loadDir(dirPath).then(
        (entries) => {
          setChildrenByDir((prev) => {
            const next = new Map(prev);
            next.set(dirPath, entries);
            return next;
          });
        },
        () => {
          // Directory may have been removed or renamed.
          setExpandedDirs((prev) => {
            if (!prev.has(dirPath)) return prev;
            const next = new Set(prev);
            next.delete(dirPath);
            return next;
          });
        },
      );
    }
  }, [loadDir]);

  useEffect(() => {
    refreshLoaded();
    window.addEventListener("focus", refreshLoaded);
    return () => {
      window.removeEventListener("focus", refreshLoaded);
    };
  }, [refreshLoaded]);

  useRealtime(WORKSPACE_CHANGED_CHANNEL, refreshLoaded);

  const handleToggleDir = useCallback(
    (dirPath: string) => {
      const willExpand = !expandedDirsRef.current.has(dirPath);
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (next.has(dirPath)) next.delete(dirPath);
        else next.add(dirPath);
        return next;
      });
      if (willExpand) {
        loadDir(dirPath).then(
          (entries) => {
            setChildrenByDir((prevMap) => {
              const updated = new Map(prevMap);
              updated.set(dirPath, entries);
              return updated;
            });
          },
          () => {},
        );
      }
    },
    [loadDir],
  );

  const handleSelectFile = useCallback(
    (filePath: string) => {
      navigate.toPluginPanel("file", { subPath: intentFileSubPath(intentId, filePath) });
    },
    [navigate, intentId],
  );

  const activeFilePath =
    activeView?.kind === "file" && activeView.intentId === intentId
      ? activeView.path : null;

  return error !== null ? (
    <p role="alert" title={rootPath} className="px-2 py-1 text-xs text-destructive">
      {error}
    </p>
  ) : rootEntries !== null ? (
    <DirectoryTreeRows
      entries={rootEntries}
      depth={0}
      expandedDirs={expandedDirs}
      childrenByDir={childrenByDir}
      activeFilePath={activeFilePath}
      onToggleDir={handleToggleDir}
      onSelectFile={handleSelectFile}
    />
  ) : null;
}

function SidebarExtraSections() {
  const duetReady = useDuetReady();
  const intent = useActiveIntent();
  const navigate = useBbNavigate();
  const activeView = useActiveMainView();
  const handleSelectSite = useCallback(
    (siteId: string) => {
      navigate.toPluginPanel("web", { subPath: siteId });
    },
    [navigate],
  );

  if (!duetReady) return null;

  const activeSiteId = activeView?.kind === "web" ? activeView.id : null;

  return (
    <div className="min-w-0 space-y-3 pb-2">
      <section aria-label="Project Files" className="min-w-0 px-2">
        <h2 title={intent?.path ?? undefined} className="flex h-6 items-center pl-2 text-xs font-normal text-muted-foreground">
          Project Files
        </h2>
        {intent?.path ? (
          <ProjectFiles key={JSON.stringify([intent.id, intent.path])} intentId={intent.id} rootPath={intent.path} />
        ) : intent !== null ? (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            No folder configured for this intent.
          </p>
        ) : null}
      </section>

      <section aria-label="Web Pages" className="min-w-0 px-2">
        <h2 className="flex h-6 items-center pl-2 text-xs font-normal text-muted-foreground">
          Web Pages
        </h2>
        <ul className="mt-1">
          {WEB_SITES.map((site) => {
            const isActive = activeSiteId === site.id;
            return (
              <li key={site.id}>
                <button
                  type="button"
                  title={site.url}
                  onClick={() => handleSelectSite(site.id)}
                  className={`flex h-7 w-full items-center gap-2 rounded-md pl-2 pr-2 text-left text-sm transition-colors ${
                    isActive
                      ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                      : "text-sidebar-foreground hover:bg-sidebar-accent/60"
                  }`}
                >
                  <Icon
                    name="Globe"
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">{site.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

export function ProjectFilesOverlay() {
  const host = useHostAfterThreadList();
  return host === null ? null : createPortal(<SidebarExtraSections />, host);
}
