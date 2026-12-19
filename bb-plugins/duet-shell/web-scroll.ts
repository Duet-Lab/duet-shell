import type { BrowserPageBridge } from "./web-shortcuts.ts";

/** What a page reports: that the person has touched it, or how far it is scrolled. */
export type PageReport = { touched: true } | { scroll: number; url: string };

const INSTALL_RETRY_DELAY_MS = 60;

// Runs in BB's isolated world. Keep this function self-contained. It sends only
// the position and the address, never text or keys.
function installInPage(
  bridge: { postMessage(value: string): void }, channel: string,
  restore: { url: string; scroll: number } | null,
) {
  const scope = window as Window & { duetScroll?: { channel: string; dispose: () => void } };
  if (scope.duetScroll?.channel === channel) return;
  scope.duetScroll?.dispose();
  const events = new AbortController();
  const options = { capture: true, passive: true, signal: events.signal };
  let touched = false;
  let report = 0;
  let retry = 0;
  const touch = (event: Event) => {
    if (!event.isTrusted || touched) return;
    touched = true;
    bridge.postMessage(JSON.stringify({ touched: true }));
  };
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) window.addEventListener(type, touch, options);
  window.addEventListener("scroll", () => {
    if (!touched || report) return;
    report = window.setTimeout(() => {
      report = 0;
      bridge.postMessage(JSON.stringify({ scroll: Math.max(0, Math.round(window.scrollY)), url: location.href }));
    }, 200);
  }, options);
  const samePage = (address: string) => {
    const there = new URL(address);
    return there.origin === location.origin && there.pathname === location.pathname && there.search === location.search;
  };
  if (restore !== null && samePage(restore.url)) {
    // The page may still be growing, and BB may be putting its own position back.
    const until = Date.now() + 5_000;
    const step = () => {
      if (touched || Date.now() > until) return;
      if (Math.abs(window.scrollY - restore.scroll) > 1) window.scrollTo(0, restore.scroll);
      retry = window.setTimeout(step, 150);
    };
    step();
  }
  scope.duetScroll = { channel, dispose: () => {
    events.abort();
    clearTimeout(report);
    clearTimeout(retry);
    delete scope.duetScroll;
  } };
}

/**
 * Follow the scroll position of a website, and put it back once when `restore` is
 * given. The channel of scripts on a page is internal to BB: without it the page
 * simply opens at the top.
 */
export function watchScroll(
  browser: BrowserPageBridge, tabId: string, restore: { url: string; scroll: number } | null,
  receive: (report: PageReport) => void,
): { dispose(): void; cancelRestore(): void } | undefined {
  const { evaluate, onPageMessage } = browser;
  if (!evaluate || !onPageMessage) return;
  const channel = "duet-scroll-" + crypto.randomUUID();
  let disposed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let position = restore;
  const unsubscribe = onPageMessage((message) => {
    if (message.tabId !== tabId || message.channel !== channel || typeof message.data !== "string") return;
    let data: unknown;
    try {
      data = JSON.parse(message.data);
    } catch {
      return;
    }
    if (typeof data !== "object" || data === null) return;
    if ("touched" in data) {
      position = null;
      receive({ touched: true });
    } else if ("scroll" in data && "url" in data && typeof data.url === "string" &&
        typeof data.scroll === "number" && Number.isFinite(data.scroll)) {
      receive({ scroll: data.scroll, url: data.url });
    }
  });
  const install = (again = true) => {
    clearTimeout(retry);
    const expression = `(${installInPage.toString()})(bb,${JSON.stringify(channel)},${JSON.stringify(position)})`;
    void evaluate({ tabId, channel, world: "isolated", expression }).then(
      ({ ok }) => {
        if (!ok && again && !disposed) retry = setTimeout(() => { if (!disposed) install(false); }, INSTALL_RETRY_DELAY_MS);
      },
      () => {
        // A document can disappear between the state event and evaluation.
      },
    );
  };
  const unwatch = browser.onState((state) => {
    if (state.tabId === tabId && !state.isLoading) install();
  });
  install();
  /** Documents loaded from now on start where they like. */
  const cancelRestore = () => { position = null; };
  return { cancelRestore, dispose() {
    disposed = true;
    clearTimeout(retry);
    unwatch();
    unsubscribe();
    void evaluate({ tabId, channel, world: "isolated",
      expression: `window.duetScroll?.channel === ${JSON.stringify(channel)} && window.duetScroll.dispose()` }).catch(() => {});
  } };
}
