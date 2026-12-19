import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  experimental_ShortcutHint as ShortcutHint,
  experimental_useActiveComposer as useActiveComposer,
  experimental_useCommandShortcut as useCommandShortcut,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { publishActiveIntent, publishDuetReady } from "./active-intent";
import type { DuetStatusWire } from "./duet-connection";
import { focusTicket, intentLabel, type IntentTab } from "./intent-sections";
import { intentPages, intentSubPath, nextThread, openNewThread } from "./intent-pages";
import { bindNewThread } from "./new-thread-entry";
import { getDesktopBrowser, hasBlockingModalOverlay, useActiveMainView, webTabId } from "./workspace-viewers";
import { bindWebShortcuts, reclaimHostFocus } from "./web-shortcuts";
import {
  desktopPlatform,
  intentTabCommandIds,
  watchIntentModifier,
  type IntentModifier,
} from "./intent-tab-commands";
import type { rpcContract } from "./server";

const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const LOCAL_STORAGE_KEY = "duet-shell:active-intent:v1";
const SESSION_STORAGE_KEY = "duet-shell:window-active-intent:v1";
const BAR_HEIGHT = 40;
const MIN_WIDTH_PX = 640;
const CLIENT_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `win_${Math.random().toString(36).slice(2)}`;

export function visibleIntentTabAt(index: number) {
  const tab = document.querySelectorAll<HTMLButtonElement>(
    '[data-duet-intent-tabs-bar] button[role="tab"]',
  )[index];
  return tab?.getClientRects().length ? tab : undefined;
}

function IntentTabShortcut({ commandId, held, onBinding }: {
  commandId: string;
  held: IntentModifier | null;
  onBinding: (commandId: string, shortcut?: string) => void;
}) {
  const shortcut = useCommandShortcut(commandId);
  const binding = shortcut?.ariaKeyshortcuts;
  useLayoutEffect(() => {
    onBinding(commandId, binding);
    return () => onBinding(commandId);
  }, [commandId, binding, onBinding]);
  // Use the actual binding, including user overrides, without BB's hint delay.
  if (shortcut && /^(Meta|Alt)\+/.test(shortcut.ariaKeyshortcuts)) {
    return held && shortcut.ariaKeyshortcuts.startsWith(held + "+")
      ? <kbd aria-hidden="true" className="dit-shortcut">{shortcut.label}</kbd>
      : null;
  }
  return <ShortcutHint shortcut={shortcut} className="dit-shortcut" />;
}

function inactiveSectionsCss(
  intents: readonly IntentTab[],
  activeId: string | null,
): string {
  if (!intents.some(({ id }) => id === activeId)) return "";
  // BB 0.50.1 has no section visibility slot. Keep native sections mounted.
  return intents
    .filter(({ id }) => id !== activeId)
    .map(
      ({ sectionId }) =>
        `[data-sidebar="content"] [data-sidebar-section-id="${CSS.escape(sectionId)}"] { display: none !important; }`,
    )
    .join("\n");
}

function readStorage(storage: Storage, key: string): string | null {
  try {
    const value = storage.getItem(key);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeStorage(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Storage may be unavailable; in-memory state still works.
  }
}

function readInitialActiveIntentId(): string | null {
  if (typeof window === "undefined") return null;
  return (
    readStorage(window.sessionStorage, SESSION_STORAGE_KEY) ??
    readStorage(window.localStorage, LOCAL_STORAGE_KEY)
  );
}

function persistActiveIntentId(id: string): void {
  if (typeof window === "undefined") return;
  writeStorage(window.sessionStorage, SESSION_STORAGE_KEY, id);
  writeStorage(window.localStorage, LOCAL_STORAGE_KEY, id);
}

type DesktopWindowState = { isFullScreen: boolean };
type DesktopWindowApi = {
  getWindowState?(): Promise<DesktopWindowState>;
  onWindowStateChange?(
    listener: (state: DesktopWindowState) => void,
  ): () => void;
};

function useFullScreen(enabled: boolean): boolean {
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const desktop = (window as unknown as { bbDesktop?: DesktopWindowApi })
      .bbDesktop;
    let alive = true;
    const apply = (state: DesktopWindowState | undefined) => {
      if (alive && state) setFullScreen(state.isFullScreen);
    };
    const unsubscribe = desktop?.onWindowStateChange?.(apply);
    desktop?.getWindowState?.().then(apply, () => {});
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [enabled]);
  return fullScreen;
}

const FRAME_INK = "#f7f7f8";

function shellCss(
  mac: boolean,
  fullScreen: boolean,
  activeColor: string | null,
): string {
  const h = `${BAR_HEIGHT}px`;
  const sideInset = !mac
    ? "8px"
    : fullScreen
      ? "0px"
      : "calc(var(--bb-macos-traffic-light-reserve, 89px) - 10px)";

  const windowFrameCss = activeColor
    ? `
body.bb-app-shell [data-framed] {
  background-color: ${activeColor} !important;
  background-image: none !important;
}
/* Only the window controls sit on the frame. Keep the cards on BB's theme. */
body.bb-app-shell:has([data-framed]) [data-testid="app-window-title-bar"],
body.bb-app-shell [data-framed] :is(
  [data-testid="app-page-header-content-row"][class~="h-(--bb-window-title-bar-height)"],
  [data-testid="thread-secondary-panel-top-chrome"][class~="h-(--bb-window-title-bar-height)"],
  [data-sidebar-navigation-placement="rail"],
  [data-testid="nav-rail-sidebar-body"] + .col-start-1
) {
  --foreground: ${FRAME_INK};
  --sidebar-foreground: var(--foreground);
  --muted-foreground: color-mix(in srgb, var(--foreground) 85%, transparent);
  --subtle-foreground: var(--muted-foreground);
  --state-hover: color-mix(in srgb, var(--foreground) 14%, transparent);
  --state-active: color-mix(in srgb, var(--foreground) 22%, transparent);
  color: var(--foreground);
}
/* The sidebar divider must stop below the ticket, not run through it. */
body.bb-app-shell [data-framed] [class~="after:h-(--bb-window-title-bar-height)"]::after {
  background: transparent;
}
body:not(:has([data-framed])) [data-duet-intent-tabs-bar]:has(.dit-ticket)::before {
  content: "";
  position: absolute;
  inset: 100% 0 auto;
  height: 11px;
  background: ${activeColor};
  pointer-events: none;
}
`
    : "";

  return `
${windowFrameCss}
@media (min-width: ${MIN_WIDTH_PX}px) {
  body.bb-app-shell #root {
    --bb-shell-height: calc(100dvh - ${h}) !important;
    height: calc(100% - ${h}) !important;
    transform: translateY(${h});
  }
}
@media (max-width: ${MIN_WIDTH_PX - 1}px) {
  [data-duet-intent-tabs-bar] { display: none !important; }
}
[data-duet-intent-tabs-bar] {
  --dit-bar: var(--surface-recessed-solid, var(--muted));
  --dit-active: var(--background);
  --dit-active-tint: transparent;
  --dit-ink: var(--foreground);
  --dit-muted: var(--muted-foreground);
  --dit-hover: color-mix(in oklab, var(--foreground) 7%, transparent);
  --dit-sep: color-mix(in oklab, var(--foreground) 14%, transparent);
  position: fixed;
  inset: 0 0 auto 0;
  height: ${h};
  z-index: 40;
  display: flex;
  align-items: stretch;
  /* Mirror the space for window controls so the tabs center on the window. */
  padding-inline: ${sideInset};
  background: var(--dit-bar);
  font: 500 12px/1 var(--font-sans, Inter, system-ui, sans-serif);
  color: var(--dit-muted);
  user-select: none;
  -webkit-user-select: none;
  app-region: drag;
  -webkit-app-region: drag;
  box-sizing: border-box;
}
[data-duet-intent-tabs-bar] *,
[data-duet-intent-tabs-bar] *::before,
[data-duet-intent-tabs-bar] *::after {
  box-sizing: border-box;
}
body:has([data-framed]) [data-duet-intent-tabs-bar] {
  --dit-active: var(--sidebar);
  --dit-active-tint: var(--surface-recessed, transparent);
}
[data-duet-intent-tabs-bar] .dit-tabs {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  grid-auto-flow: column;
  /* Cap long labels first, leaving short tabs at their natural width. */
  grid-auto-columns: minmax(0, max-content);
  justify-content: center;
  align-items: end;
  padding: 0 10px;
}
[data-duet-intent-tabs-bar] .dit-tab {
  --dit-inactive: color-mix(in srgb, var(--dit-tab-color) 24%, var(--dit-bar));
  position: relative;
  min-width: 0;
  height: 32px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 0 12px;
  border: 0;
  border-radius: 9px 9px 0 0;
  background: transparent;
  color: var(--dit-muted);
  font: inherit;
  cursor: pointer;
  outline: none;
  app-region: no-drag;
  -webkit-app-region: no-drag;
  transition: background-color 120ms ease, color 120ms ease;
}
[data-duet-intent-tabs-bar] .dit-tab::after {
  content: "";
  position: absolute;
  right: 0;
  top: 9px;
  bottom: 9px;
  width: 1px;
  background: var(--dit-sep);
  pointer-events: none;
}
[data-duet-intent-tabs-bar] .dit-tab[data-no-sep]::after {
  display: none;
}
[data-duet-intent-tabs-bar] .dit-tab:not([data-active])::before {
  content: "";
  position: absolute;
  inset: 4px 4px 5px 4px;
  border-radius: 7px;
  background: transparent;
  pointer-events: none;
  transition: background-color 120ms ease;
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted]:not([data-active])::before {
  background: var(--dit-inactive);
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted]:not([data-active]) {
  color: var(--dit-ink);
}
[data-duet-intent-tabs-bar] .dit-tab:not([data-active]):hover {
  color: var(--dit-ink);
}
[data-duet-intent-tabs-bar] .dit-tab:not([data-active]):hover::before {
  background: var(--dit-hover);
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted]:not([data-active]):hover::before {
  background: color-mix(in srgb, var(--dit-tab-color) 40%, var(--dit-bar));
}
[data-duet-intent-tabs-bar] .dit-tab[data-active] {
  background: linear-gradient(var(--dit-active-tint), var(--dit-active-tint)), var(--dit-active);
  color: var(--dit-ink);
  font-weight: 600;
  cursor: default;
  z-index: 1;
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted][data-active] {
  --dit-frame: ${activeColor ?? "var(--dit-active)"};
  background: var(--dit-frame);
  color: ${FRAME_INK};
}
/* Chrome-style flared bottom corners matching top-tabs. */
[data-duet-intent-tabs-bar] .dit-tab[data-active]::before,
[data-duet-intent-tabs-bar] .dit-tab[data-active]::after {
  content: "";
  display: block;
  position: absolute;
  top: auto;
  bottom: 0;
  width: 10px;
  height: 10px;
  pointer-events: none;
  background:
    radial-gradient(circle at var(--dit-cx) 0, transparent 9.5px, var(--dit-active-tint) 10px),
    radial-gradient(circle at var(--dit-cx) 0, transparent 9.5px, var(--dit-active) 10px);
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted][data-active]::before,
[data-duet-intent-tabs-bar] .dit-tab[data-tinted][data-active]::after {
  background: radial-gradient(circle at var(--dit-cx) 0, transparent 9.5px, var(--dit-frame) 10px);
}
[data-duet-intent-tabs-bar] .dit-tab[data-active]::before {
  left: -10px;
  --dit-cx: 0;
}
[data-duet-intent-tabs-bar] .dit-tab[data-active]::after {
  right: -10px;
  left: auto;
  --dit-cx: 100%;
}
[data-duet-intent-tabs-bar] .dit-tab:focus-visible {
  box-shadow: inset 0 0 0 2px var(--ring, var(--dit-ink));
}
[data-duet-intent-tabs-bar] .dit-shortcut {
  position: absolute;
  white-space: nowrap;
  top: -7px;
  right: 7px;
  padding: 0 4px;
  border-radius: 4px;
  font: 600 10px/14px var(--font-sans, system-ui, sans-serif);
  background: var(--background);
  color: var(--dit-ink);
  box-shadow: 0 0 0 1px var(--dit-sep);
  opacity: 1;
  pointer-events: none;
}
[data-duet-intent-tabs-bar] .dit-emoji {
  position: relative;
  flex: none;
  font-size: 13px;
  line-height: 1;
}
[data-duet-intent-tabs-bar] .dit-name {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
[data-duet-intent-tabs-bar] .dit-ticket {
  /* Paint over the frame without changing BB's layout or hit targets. */
  position: absolute;
  top: 100%;
  right: 11px;
  translate: 0 -6px;
  padding: 0 1px;
  font: 400 8px/9px Menlo, Consolas, "Liberation Mono", monospace;
  color: var(--dit-ink);
  background: var(--dit-bar);
  pointer-events: none;
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted] .dit-ticket {
  background: color-mix(in srgb, var(--dit-inactive) 50%, var(--dit-frame));
}
[data-duet-intent-tabs-bar] .dit-offline {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  color: var(--dit-ink);
}
[data-duet-intent-tabs-bar] .dit-offline-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #d97706;
  flex: none;
}
[data-duet-intent-tabs-bar] .dit-offline-msg {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-duet-intent-tabs-bar] .dit-retry {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dit-sep);
  background: transparent;
  color: var(--dit-ink);
  font: inherit;
  cursor: pointer;
  app-region: no-drag;
  -webkit-app-region: no-drag;
}
[data-duet-intent-tabs-bar] .dit-retry:hover {
  background: var(--dit-hover);
}
`;
}

/**
 * When the thread on screen is archived or deleted, BB falls back to its own
 * New thread page. Show another thread of the tab instead, or the tab's launch
 * page when none is left. A separate component, because the composer hook
 * renders on every keystroke.
 */
function ArchivedThreadFallback({ tab }: { tab: IntentTab }) {
  const navigate = useBbNavigate();
  const { threadId, experimental_pluginPanel: panel } = useBbContext();
  const { threads } = useSidebarThreads();
  const onNativePage = useActiveComposer()?.scope.kind === "new-thread" && !threadId && !panel;
  const opened = useRef<string | null>(null);
  useEffect(() => {
    const listed = (id: string) => threads.some((row) => row.id === id && !row.isArchived);
    if (threadId) {
      // An archived thread opened for reading is not one that was just archived.
      if (listed(threadId)) opened.current = threadId;
      else if (opened.current !== threadId) opened.current = null;
      return;
    }
    if (panel) opened.current = null;
    if (!onNativePage || opened.current === null || listed(opened.current)) return;
    opened.current = null;
    const next = nextThread(threads, tab.sectionId);
    if (next) navigate.toThread(next);
    else openNewThread(navigate, tab, true);
  }, [threadId, panel, onNativePage, threads, tab, navigate]);
  return null;
}

function IntentTabsBar() {
  const navigate = useBbNavigate();
  const { threadId, experimental_pluginPanel: panel } = useBbContext();
  const { threads } = useSidebarThreads();
  const viewer = useActiveMainView();
  const rpc = useRpc<typeof rpcContract>();
  const [intents, setIntents] = useState<IntentTab[] | null>(null);
  const [duetStatus, setDuetStatus] = useState<DuetStatusWire | null>(null);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [storedActiveId, setStoredActiveId] = useState<string | null>(
    readInitialActiveIntentId,
  );
  const platform = desktopPlatform();
  const mac = platform === "mac";
  const fullScreen = useFullScreen(mac);
  const [held, setHeld] = useState<IntentModifier | null>(null);
  useEffect(() => watchIntentModifier(window, setHeld), []);

  const [bindings, setBindings] = useState<Record<string, string | undefined>>({});
  const modifier = mac ? "Meta" : "Alt";
  const onBinding = useCallback((commandId: string, shortcut?: string) => {
    setBindings(previous => previous[commandId] === shortcut
      ? previous : { ...previous, [commandId]: shortcut });
  }, []);

  const loadIntents = useCallback(() => {
    rpc.call("listIntents").then(
      (result) => {
        setDuetStatus(result.duetStatus);
        setConflicts(result.conflicts ?? []);
        if (result.duetStatus.state === "ready") {
          publishDuetReady(true);
          setIntents(result.intents);
        } else {
          publishDuetReady(false);
          publishActiveIntent(null);
          setIntents([]);
        }
      },
      () => {
        // Keep last known state on transient plugin RPC transport hiccup.
      },
    );
  }, [rpc]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") loadIntents();
    };
    loadIntents();
    window.addEventListener("focus", loadIntents);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", loadIntents);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadIntents]);

  useRealtime(WORKSPACE_CHANGED_CHANNEL, loadIntents);

  const duetUnavailable =
    duetStatus !== null && duetStatus.state !== "ready" ? duetStatus : null;
  const tabs = duetUnavailable ? [] : (intents ?? []);
  const activeId =
    intents === null || duetUnavailable !== null
      ? null
      : (tabs.find(({ id }) => id === storedActiveId)?.id ??
        // Older versions saved the file stem rather than the full filename.
        tabs.find(({ id }) => id.replace(/\.(?:ya?ml)$/i, "") === storedActiveId)?.id ??
        tabs[0]?.id ??
        null);
  const activeIntent = tabs.find(({ id }) => id === activeId);
  const guest = viewer?.kind === "web" && viewer.intentId === activeId
    ? webTabId(viewer.intentId, viewer.id) : null;
  useEffect(() => {
    const browser = getDesktopBrowser();
    if (!browser || !guest || !platform) return;
    return bindWebShortcuts(browser, guest, modifier, bindings, setHeld, (index) => {
      const tab = visibleIntentTabAt(index);
      if (!tab || tab.hasAttribute("data-active")) return;
      tab.click();
    }, hasBlockingModalOverlay);
  }, [guest, platform, modifier, bindings]);

  // Preserve the source hue, but keep the full window frame muted and dark.
  const activeColor = activeIntent?.color
    ? `oklch(from ${activeIntent.color} 48% min(c, 0.065) h)`
    : null;
  const activeTicket = focusTicket(activeIntent?.ticket);

  useLayoutEffect(() => {
    publishActiveIntent(activeIntent ?? null);
    if (activeId !== null) persistActiveIntentId(activeId);
  }, [activeId, activeIntent]);

  useEffect(() => {
    if (intents === null || duetUnavailable !== null) return;
    const notify = () => {
      void rpc.call("watchIntent", { clientId: CLIENT_ID, intentId: activeId }).catch(() => {});
    };
    notify();
    const heartbeat = window.setInterval(notify, 120_000);
    return () => {
      window.clearInterval(heartbeat);
    };
  }, [rpc, intents, activeId, duetUnavailable]);

  useEffect(() => {
    const release = () => {
      void rpc.call("watchIntent", { clientId: CLIENT_ID, intentId: null }).catch(() => {});
    };
    window.addEventListener("pagehide", release);
    return () => {
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [rpc]);

  useLayoutEffect(() => {
    if (duetUnavailable !== null || tabs.length === 0) return;
    const openActive =
      activeIntent && activeTicket ? () => openNewThread(navigate, activeIntent) : null;
    const openSection = (sectionId: string) => {
      const target = tabs.find((tab) => tab.sectionId === sectionId);
      if (!target) return false;
      if (target.id !== activeId) {
        if (activeIntent) {
          intentPages.leave(activeIntent, panel ? null : threadId, panel ? viewer : null, threads);
        }
        publishActiveIntent(target);
        persistActiveIntentId(target.id);
        setStoredActiveId(target.id);
      }
      openNewThread(navigate, target);
      return true;
    };
    return bindNewThread(openActive, openSection);
  }, [
    duetUnavailable,
    tabs,
    activeId,
    activeIntent,
    activeTicket,
    navigate,
    panel,
    threadId,
    viewer,
    threads,
  ]);

  // Only a confirmed change of tabs should navigate. Keep deep links on startup
  // and leave the current page alone when BB refreshes the sidebar or window.
  const previousId = useRef<string | null>(null);
  useLayoutEffect(() => {
    const previous = previousId.current;
    previousId.current = activeId;
    if (!activeIntent || !previous || previous === activeId) return;
    const page = intentPages.restore(activeIntent, threads);
    if (viewer?.kind === "web" && viewer.intentId === previous && !document.hasFocus()) {
      const browser = getDesktopBrowser();
      browser?.setVisible({ tabId: webTabId(previous, viewer.id), visible: false });
      if (page?.kind !== "web") reclaimHostFocus(browser);
    }
    if (!page) {
      openNewThread(navigate, activeIntent);
    } else if (page.kind === "thread") {
      navigate.toThread(page.id);
    } else {
      const path = page.kind === "file" ? page.path : page.id;
      navigate.toPluginPanel(page.kind, { subPath: intentSubPath(activeIntent.id, path) });
    }
  }, [activeId, activeIntent, threads, navigate, viewer]);

  const handleSelect = (id: string) => {
    if (id !== activeId) {
      if (activeIntent && activeIntent.id !== id) {
        intentPages.leave(activeIntent, panel ? null : threadId, panel ? viewer : null, threads);
      }
      setStoredActiveId(id);
    }
  };

  return (
    <>
      {activeIntent && <ArchivedThreadFallback tab={activeIntent} />}
      <style>{shellCss(mac, fullScreen, activeColor)}</style>
      <style>{duetUnavailable ? "" : inactiveSectionsCss(tabs, activeId)}</style>
      <div
        data-duet-intent-tabs-bar=""
        data-mac={mac ? "" : undefined}
      >
        {duetUnavailable ? (
          <div className="dit-offline" role="alert">
            <span className="dit-offline-dot" aria-hidden="true" />
            <span className="dit-offline-msg" title={duetUnavailable.message}>
              {duetUnavailable.message}
            </span>
            <button type="button" className="dit-retry" onClick={loadIntents}>
              Retry
            </button>
          </div>
        ) : tabs.length === 0 && conflicts.length > 0 ? (
          <div className="dit-offline" role="alert">
            <span className="dit-offline-dot" aria-hidden="true" />
            <span className="dit-offline-msg" title={conflicts.join("\n")}>
              {conflicts[0]}
            </span>
            <button type="button" className="dit-retry" onClick={loadIntents}>
              Retry
            </button>
          </div>
        ) : (
          <>
            <div className="dit-tabs" role="tablist" aria-label="Intents">
              {tabs.map((intent, index) => {
                const isActive = intent.id === activeId;
                const commandId = intentTabCommandIds[index];
                const nextIsActive = tabs[index + 1]?.id === activeId;
                const hideSeparator =
                  isActive || nextIsActive || index === tabs.length - 1;
                const style: CSSProperties | undefined = intent.color
                  ? ({ "--dit-tab-color": intent.color } as CSSProperties)
                  : undefined;

                return (
                  <button
                    key={intent.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && isActive) {
                        event.preventDefault();
                        openNewThread(navigate, intent);
                      }
                    }}
                    title={isActive ? `${intent.fileName} · Double-click for a new thread` : intent.fileName}
                    className="dit-tab"
                    style={style}
                    data-intent-id={intent.id}
                    data-active={isActive ? "" : undefined}
                    data-tinted={intent.color ? "" : undefined}
                    data-no-sep={hideSeparator ? "" : undefined}
                    onClick={() => handleSelect(intent.id)}
                    onDoubleClick={() => {
                      if (isActive) openNewThread(navigate, intent);
                    }}
                  >
                    {intent.emoji ? (
                      <span className="dit-emoji" aria-hidden="true">
                        {intent.emoji}
                      </span>
                    ) : null}
                    <span className="dit-name">{intentLabel(intent)}</span>
                    {commandId && <IntentTabShortcut commandId={commandId} held={held} onBinding={onBinding} />}
                    {isActive && activeTicket ? (
                      <span className="dit-ticket">{activeTicket}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {conflicts.length > 0 ? (
              <span
                role="alert"
                className="dit-ticket"
                title={conflicts.join("\n")}
                style={{
                  marginLeft: 8,
                  color: "#f59e0b",
                  cursor: "help",
                  flexShrink: 0,
                }}
              >
                {`⚠ ${conflicts.length} tab conflict${conflicts.length > 1 ? "s" : ""}`}
              </span>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

export function IntentTabsOverlay() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || typeof document === "undefined") return null;
  return createPortal(<IntentTabsBar />, document.body);
}
