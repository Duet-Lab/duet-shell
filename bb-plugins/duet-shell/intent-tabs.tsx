import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { publishActiveIntent, publishDuetReady } from "./active-intent";
import type { DuetStatusWire } from "./duet-connection";
import type { IntentTab } from "./intent-sections";
import type { rpcContract } from "./server";

const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const LOCAL_STORAGE_KEY = "duet-shell:active-intent:v1";
const SESSION_STORAGE_KEY = "duet-shell:window-active-intent:v1";
const BAR_HEIGHT = 40;
const MIN_WIDTH_PX = 640;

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

function isMacDesktop(): boolean {
  const w = window as unknown as { bbDesktop?: unknown };
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ??
    navigator.platform ??
    "";
  return (
    typeof w.bbDesktop !== "undefined" &&
    /mac/i.test(platform || navigator.userAgent)
  );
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

/** Picks dark or light ink for a hex tab background so labels stay readable. */
function pickContrastInk(color: string | null): string | null {
  if (!color || !color.startsWith("#")) return null;
  const hex = color.slice(1);
  let r: number;
  let g: number;
  let b: number;
  if (hex.length === 3) {
    r = Number.parseInt(hex[0]! + hex[0]!, 16);
    g = Number.parseInt(hex[1]! + hex[1]!, 16);
    b = Number.parseInt(hex[2]! + hex[2]!, 16);
  } else if (hex.length === 6) {
    r = Number.parseInt(hex.slice(0, 2), 16);
    g = Number.parseInt(hex.slice(2, 4), 16);
    b = Number.parseInt(hex.slice(4, 6), 16);
  } else {
    return null;
  }
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.58 ? "#1f1f23" : "#f7f7f8";
}

function shellCss(
  mac: boolean,
  fullScreen: boolean,
  activeColor: string | null,
): string {
  const h = `${BAR_HEIGHT}px`;
  const leading = !mac
    ? "8px"
    : fullScreen
      ? "0px"
      : "calc(var(--bb-macos-traffic-light-reserve, 89px) - 10px)";

  const windowFrameCss = activeColor
    ? `
body.bb-app-shell [data-framed] {
  background-color: ${activeColor} !important;
  background-image: none !important;
  transition: background-color 150ms ease;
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
  padding-left: ${leading};
  padding-right: 10px;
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
[data-duet-intent-tabs-bar] .dit-scroll {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: flex-end;
  gap: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  padding: 0 10px;
}
[data-duet-intent-tabs-bar] .dit-scroll::-webkit-scrollbar {
  display: none;
}
[data-duet-intent-tabs-bar] .dit-tab {
  position: relative;
  flex: 0 1 220px;
  min-width: 72px;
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
  background: color-mix(in oklab, var(--dit-tab-color) 42%, var(--dit-bar));
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted]:not([data-active]) {
  color: color-mix(in oklab, var(--dit-tab-ink, var(--dit-ink)) 72%, transparent);
}
[data-duet-intent-tabs-bar] .dit-tab:not([data-active]):hover {
  color: var(--dit-ink);
}
[data-duet-intent-tabs-bar] .dit-tab:not([data-active]):hover::before {
  background: var(--dit-hover);
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted]:not([data-active]):hover {
  color: var(--dit-tab-ink, var(--dit-ink));
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted]:not([data-active]):hover::before {
  background: color-mix(in oklab, var(--dit-tab-color) 72%, var(--dit-bar));
}
[data-duet-intent-tabs-bar] .dit-tab[data-active] {
  background: linear-gradient(var(--dit-active-tint), var(--dit-active-tint)), var(--dit-active);
  color: var(--dit-ink);
  font-weight: 600;
  cursor: default;
  z-index: 1;
}
[data-duet-intent-tabs-bar] .dit-tab[data-tinted][data-active] {
  background: var(--dit-tab-color);
  color: var(--dit-tab-ink, var(--dit-ink));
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
  background: radial-gradient(circle at var(--dit-cx) 0, transparent 9.5px, var(--dit-tab-color) 10px);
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
[data-duet-intent-tabs-bar] .dit-fill {
  flex: 1 0 12px;
  align-self: stretch;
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

function IntentTabsBar() {
  const rpc = useRpc<typeof rpcContract>();
  const [intents, setIntents] = useState<IntentTab[] | null>(null);
  const [duetStatus, setDuetStatus] = useState<DuetStatusWire | null>(null);
  const [storedActiveId, setStoredActiveId] = useState<string | null>(
    readInitialActiveIntentId,
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectionFailed, setSelectionFailed] = useState(false);
  const pendingSelection = useRef(Promise.resolve());
  const [mac] = useState(isMacDesktop);
  const fullScreen = useFullScreen(mac);

  const loadIntents = useCallback(() => {
    rpc.call("listIntents").then(
      (result) => {
        setDuetStatus(result.duetStatus);
        if (result.duetStatus.state === "ready") {
          publishDuetReady(true);
          setIntents(result.intents);
        } else {
          publishDuetReady(false);
          publishActiveIntent(null);
          setActiveId(null);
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
  const requestedId = duetUnavailable
    ? null
    : (tabs.find(({ id }) => id === storedActiveId)?.id ??
      // Older versions saved the file stem rather than the full filename.
      tabs.find(({ id }) => id.replace(/\.(?:ya?ml)$/i, "") === storedActiveId)?.id ??
      tabs[0]?.id ??
      null);
  const activeColor = duetUnavailable
    ? null
    : (tabs.find(({ id }) => id === activeId)?.color ?? null);

  useEffect(() => {
    if (intents === null || duetUnavailable !== null) return;
    let superseded = false;
    // Serial writes cannot arrive out of order on rapid clicks. Change the
    // visible section only once the server will file new threads there.
    pendingSelection.current = pendingSelection.current.then(async () => {
      if (superseded) return;
      try {
        await rpc.call("selectIntent", { intentId: requestedId });
        setActiveId(requestedId);
        publishActiveIntent(intents.find(({ id }) => id === requestedId) ?? null);
        setSelectionFailed(false);
        if (requestedId !== null) persistActiveIntentId(requestedId);
      } catch {
        setSelectionFailed(true);
      }
    });
    return () => {
      superseded = true;
    };
  }, [rpc, intents, requestedId, duetUnavailable]);

  const handleSelect = (id: string) => {
    if (id === requestedId) {
      if (selectionFailed) loadIntents();
    } else {
      setStoredActiveId(id);
    }
  };

  return (
    <>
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
        ) : (
          <>
            <div className="dit-scroll" role="tablist" aria-label="Intents">
              {tabs.map((intent, index) => {
                const isActive = intent.id === activeId;
                const nextIsActive = tabs[index + 1]?.id === activeId;
                const hideSeparator =
                  isActive || nextIsActive || index === tabs.length - 1;
                const ink = pickContrastInk(intent.color);
                const style: CSSProperties | undefined = intent.color
                  ? ({
                      "--dit-tab-color": intent.color,
                      ...(ink ? { "--dit-tab-ink": ink } : {}),
                    } as CSSProperties)
                  : undefined;

                return (
                  <button
                    key={intent.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-disabled={(isActive && intent.id === requestedId) || undefined}
                    title={intent.fileName}
                    className="dit-tab"
                    style={style}
                    data-intent-id={intent.id}
                    data-active={isActive ? "" : undefined}
                    data-tinted={intent.color ? "" : undefined}
                    data-no-sep={hideSeparator ? "" : undefined}
                    onClick={() => handleSelect(intent.id)}
                  >
                    {intent.emoji ? (
                      <span className="dit-emoji" aria-hidden="true">
                        {intent.emoji}
                      </span>
                    ) : null}
                    <span className="dit-name">{intent.name}</span>
                  </button>
                );
              })}
              <div className="dit-fill" />
            </div>
            {selectionFailed ? (
              <span role="status" style={{ alignSelf: "center" }}>
                Could not select intent. Try again.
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
