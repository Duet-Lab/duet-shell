import { intentTabCommandIds, type IntentModifier } from "./intent-tab-commands.ts";

export interface BrowserPageBridge {
  evaluate?(request: {
    tabId: string;
    channel: string;
    world: "isolated";
    expression: string;
  }): Promise<{ ok: boolean }>;
  onPageMessage?(receive: (message: { tabId: string; channel: string; data: unknown }) => void): () => void;
  onState(receive: (state: { tabId: string; isLoading: boolean; url: string }) => void): () => void;
}

export interface BrowserFocusBridge {
  attach(request: {
    tabId: string;
    threadId: string;
    url: string;
    bounds: { x: number; y: number; width: number; height: number };
    visible: boolean;
  }): void;
  detach(tabId: string): void;
}

const FOCUS_RETURN_TAB_ID = "duet-shell-web:__focus-return__";
const FOCUS_RETURN_THREAD_ID = "duet-shell-web";
const FOCUS_RETURN_TIMEOUT_MS = 300;
const INSTALL_RETRY_DELAY_MS = 60;

let activeFocusReturnCleanup: (() => void) | null = null;

/** Cancel an in-flight host focus reclaim when a visible web view takes over. */
export function cancelReclaimHostFocus(): void {
  activeFocusReturnCleanup?.();
}

export interface HostFocusTarget {
  location: { href: string };
  addEventListener(type: "focus", listener: () => void): void;
  removeEventListener(type: "focus", listener: () => void): void;
}

/**
 * Return native Electron WebContents focus to the BB host renderer after hiding
 * a focused WebContentsView. Hiding a view alone leaves native responder focus
 * detached from the host WebContents; loading BB's local /health endpoint in a
 * hidden tab triggers BB's own returnFocusToHost path (hostWindow.webContents.focus()).
 */
export function reclaimHostFocus(
  browser: BrowserFocusBridge | null | undefined,
  host: HostFocusTarget | undefined = typeof window === "undefined" ? undefined : window,
  hasFocus: () => boolean = () => typeof document !== "undefined" && document.hasFocus(),
): void {
  if (!browser || !host || hasFocus() || activeFocusReturnCleanup !== null) return;
  let origin: string;
  try {
    const parsed = new URL(host.location.href);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    origin = parsed.origin;
  } catch {
    return;
  }
  const finish = () => {
    if (activeFocusReturnCleanup !== finish) return;
    activeFocusReturnCleanup = null;
    clearTimeout(timer);
    host.removeEventListener("focus", finish);
    browser.detach(FOCUS_RETURN_TAB_ID);
  };
  activeFocusReturnCleanup = finish;
  host.addEventListener("focus", finish);
  const timer = setTimeout(finish, FOCUS_RETURN_TIMEOUT_MS);
  browser.attach({
    tabId: FOCUS_RETURN_TAB_ID,
    threadId: FOCUS_RETURN_THREAD_ID,
    url: `${origin}/health`,
    bounds: { x: 0, y: 0, width: 1, height: 1 },
    visible: false,
  });
}

// Runs in BB's isolated world. Keep this function self-contained. Never send
// page text, input values, or arbitrary key events across the bridge.
function installInPage(
  bridge: { postMessage(value: string): void },
  channel: string,
  modifier: IntentModifier,
  digits: string,
) {
  const scope = window as Window & {
    duetIntentKeys?: { channel: string; dispose: () => void };
  };
  if (scope.duetIntentKeys?.channel === channel) return;
  scope.duetIntentKeys?.dispose();
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  let held = false;
  const hint = (next: boolean) => {
    if (next === held) return;
    held = next;
    bridge.postMessage(next ? "show" : "hide");
  };
  window.addEventListener("keydown", (event) => {
    if (!event.isTrusted || !document.hasFocus() || event.isComposing ||
        event.ctrlKey || event.shiftKey || event.getModifierState("AltGraph")) return;
    if (modifier === "Meta" ? !event.metaKey || event.altKey : !event.altKey || event.metaKey) return;
    if (event.key === modifier) return hint(true);
    if (!/^Digit[1-9]$/.test(event.code)) return;
    const digit = event.code.slice(-1);
    if (!digits.includes(digit)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) bridge.postMessage(digit);
  }, options);
  window.addEventListener("keyup", (event) => {
    if (event.isTrusted && event.key === modifier) hint(false);
  }, options);
  window.addEventListener("blur", () => hint(false), options);
  scope.duetIntentKeys = { channel, dispose: () => {
    events.abort();
    delete scope.duetIntentKeys;
  } };
}

export function bindWebShortcuts(
  browser: BrowserPageBridge,
  tabId: string,
  modifier: IntentModifier,
  bindings: Readonly<Record<string, string | undefined>>,
  show: (held: IntentModifier | null) => void,
  select: (index: number) => void,
  blocked: () => boolean,
) {
  const { evaluate, onPageMessage } = browser;
  if (!evaluate || !onPageMessage) return;
  // Only reserve digits BB actually assigned to visible intent commands.
  const positions = new Map<string, number>();
  intentTabCommandIds.forEach((id, index) => {
    const match = /^(Meta|Alt)\+([1-9])$/.exec(bindings[id] ?? "");
    if (match?.[1] === modifier) positions.set(match[2], index);
  });
  if (!positions.size) return;
  const channel = "duet-intent-" + crypto.randomUUID();
  const args = [channel, modifier, [...positions.keys()].join("")].map(value => JSON.stringify(value));
  const expression = `(${installInPage.toString()})(bb,${args.join(",")})`;
  const run = (source: string) => evaluate({
    tabId, channel, world: "isolated", expression: source,
  });
  let showing = false;
  const clear = () => {
    if (showing) show(null);
    showing = false;
  };
  const unsubscribe = onPageMessage((message) => {
    if (message.tabId !== tabId || message.channel !== channel || typeof message.data !== "string") return;
    if (message.data === "hide" || blocked()) return clear();
    if (message.data === "show") {
      showing = true;
      show(modifier);
      return;
    }
    const index = positions.get(message.data);
    if (index !== undefined) select(index);
  });

  // Navigation replaces the isolated world, including on same-URL reloads and
  // bfcache restores, and bindWebShortcuts can run before WebViewer's attach IPC.
  let disposed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };
  const install = (allowRetry = true) => {
    clearRetry();
    void run(expression).then(
      (result) => {
        if (!disposed && !result.ok && allowRetry) {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (!disposed) install(false);
          }, INSTALL_RETRY_DELAY_MS);
        }
      },
      () => {
        // A document can disappear between the state event and evaluation.
      },
    );
  };
  const unwatch = browser.onState((state) => {
    if (state.tabId !== tabId) return;
    if (state.isLoading) {
      clearRetry();
      clear();
    } else {
      install();
    }
  });
  install();
  return () => {
    disposed = true;
    clearRetry();
    unwatch();
    unsubscribe();
    clear();
    // BB retains hidden documents. Don't remove a newer attachment's handler.
    void run(`window.duetIntentKeys?.channel === ${JSON.stringify(channel)} && window.duetIntentKeys.dispose()`)
      .catch(() => {});
  };
}
