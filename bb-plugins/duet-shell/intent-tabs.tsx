import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  experimental_ShortcutHint as ShortcutHint,
  experimental_showErrorToast as showErrorToast,
  experimental_useActiveComposer as useActiveComposer,
  experimental_useCommandShortcut as useCommandShortcut,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { publishWindowTab, registerFormOpener, registerOpenPagesTaker, registerTicketOpener, TicketNotShownError, type OpenedTicket } from "./active-intent";
import {
  createPageSaver, currentPage, inSection, intentSubPath, openNewThread, toSavedPage,
  type Page,
} from "./intent-pages";
import { desktopPlatform, intentTabCommandIds, watchIntentModifier, type IntentModifier } from "./intent-tab-commands";
import { navigatorSubPath } from "./navigator-api";
import { chosenWorkspace, forgetNavigatorTab } from "./navigator-store";
import { bindNewThread } from "./new-thread-entry";
import { isNewTicket, type OpenRequest } from "./open-ticket";
import { drafts } from "./ticket-drafts";
import { Basket } from "./basket";
import { ActiveRow, Pins, PlusButton, type BarActions } from "./tab-bar";
import { classicPaint, readAppearance, paintFor, type Appearance } from "./wardrobe";
import { Wardrobe } from "./wardrobe-menu";
import { focusFrameCss, useTabLight } from "./focus-frame";
import { wardrobeCss } from "./wardrobe-css";
import { shellCss } from "./tab-bar-css";
import { applyPlaces, isOpenable, movedPlaces, type IntentTab, type OpenableTab, type TabPlace } from "./tabs";
import type { TabsSnapshot } from "./tabs-state";
import { canSelect, CLASSIC, initialSelection, successor, thirdPlace, type Selection } from "./window-tabs";
import { getDesktopBrowser, hasBlockingModalOverlay, useActiveMainView } from "./workspace-viewers";
import { intentPages, onWebScroll, restoreWebPage, webPosition, webTabId } from "./web-pages";
import { bindWebShortcuts, reclaimHostFocus } from "./web-shortcuts";
import type { rpcContract } from "./server";

const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const CLIENT_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `win_${Math.random().toString(36).slice(2)}`;

/** Only the active row has numbers. */
export function visibleIntentTabAt(index: number) {
  const tab = document.querySelectorAll<HTMLButtonElement>('[data-duet-active-row] button[role="tab"]')[index];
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

/**
 * BB has no slot for which sections are visible. Keep them mounted and hide those of other tabs.
 * A ticket's tab also hides BB's own Threads group: threads without a section belong to Classic BB.
 */
function otherSectionsCss(tabs: readonly IntentTab[], selected: Selection | null): string {
  const hidden = tabs
    .filter((tab): tab is OpenableTab => isOpenable(tab) && tab.id !== selected)
    .map(({ sectionId }) => `[data-sidebar-section-id="${CSS.escape(sectionId)}"]`);
  if (selected !== null) hidden.push('[data-sidebar-visibility-group="threads"]');
  return hidden.map((group) => `[data-sidebar="content"] ${group} { display: none !important; }`).join("\n");
}

function readStorage(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key) || null;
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

/** What a window shows on the bar is its own. A new window starts with what the last one had. */
type WindowKey = "active-intent" | "third-place";

const stored = (key: WindowKey) =>
  readStorage(window.sessionStorage, `duet-shell:window-${key}:v1`) ?? readStorage(window.localStorage, `duet-shell:${key}:v1`);

function store(key: WindowKey, id: string): void {
  writeStorage(window.sessionStorage, `duet-shell:window-${key}:v1`, id);
  writeStorage(window.localStorage, `duet-shell:${key}:v1`, id);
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

/**
 * When the thread on screen is archived or deleted, BB falls back to its own
 * New thread page. Show another thread of the tab instead, or the tab's launch
 * page when none is left. A separate component, because the composer hook
 * renders on every keystroke.
 */
function ArchivedThreadFallback({ fallBack }: { fallBack: () => void }) {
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
    fallBack();
  }, [threadId, panel, onNativePage, threads, fallBack]);
  return null;
}

const routeOf = (page: Page) =>
  page.kind === "thread" ? `thread:${page.id}` : page.kind === "file" ? `file:${page.address}`
    : page.kind === "form" ? "form" : `${page.kind}:${page.id}`;

/** Where a page to show comes from; `fallback` is a thread that only stands in for a page that is gone. */
type PageSource = "window" | "ticket" | "fallback";

const EMPTY: readonly IntentTab[] = [];

/** Whether a page of this plugin is on screen. */
const isOurPage = (path: string) =>
  new RegExp(`^/plugins/duet-shell/${path}(?:/|$)`).test(window.location.pathname);

const APPEARANCE_KEY = "duet-shell:appearance:v1";

function IntentTabsBar() {
  const [appearance, setAppearance] = useState(() => readAppearance(readStorage(window.localStorage, APPEARANCE_KEY)));
  const changeAppearance = (next: Appearance) => {
    setAppearance(next);
    writeStorage(window.localStorage, APPEARANCE_KEY, JSON.stringify(next));
  };
  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === APPEARANCE_KEY) setAppearance(readAppearance(event.newValue));
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);
  const bar = useRef<HTMLDivElement>(null);
  const navigate = useBbNavigate();
  const { threadId, experimental_pluginPanel: panel } = useBbContext();
  const { threads, status: threadsStatus } = useSidebarThreads();
  const viewer = useActiveMainView();
  const rpc = useRpc<typeof rpcContract>();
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

  // Once Duet has accepted a page it retries by itself and reports trouble with the tab.
  const [saver] = useState(() => createPageSaver(
    (ticket, page) => rpc.call("savePage", { ticket, page }),
    (ticket, error) => showErrorToast({ error, fallbackMessage: `The last page of ${ticket} isn't saved.` }),
  ));

  const [snapshot, setSnapshot] = useState<TabsSnapshot | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const latest = useRef<{ snapshot: TabsSnapshot | null; selected: Selection | null }>({ snapshot: null, selected: null });
  // Counts the person's choices of a tab or a page, so that a late answer to an earlier one doesn't pull them away.
  const choice = useRef(0);
  // New intent tabs of this window whose ticket is being opened. Duet's list can say that one
  // is gone before the answer says which ticket took its place: the window waits there for it.
  const turning = useRef(new Set<string>());
  // Counts changes made here, so that an answer asked for before one doesn't undo it on screen.
  const change = useRef(0);

  const choose = useCallback((id: Selection) => {
    choice.current += 1;
    latest.current.selected = id;
    setSelected(id);
    store("active-intent", id);
  }, []);

  const accept = useCallback((next: TabsSnapshot) => {
    const before = latest.current.snapshot;
    latest.current.snapshot = next;
    setSnapshot(next);
    if (next.duetStatus.state !== "ready") return;
    for (const { id, isNew } of before?.intents ?? []) {
      if (isNew && !next.intents.some((tab) => tab.id === id)) forgetNavigatorTab(id);
    }
    drafts.keepTabs(next.intents.flatMap(({ id, isNew }) => isNew ? id : []));
    for (const { id, place } of next.intents) {
      if (place !== "basket") continue;
      intentPages.forget(id);
      saver.forget(id);
    }
    const now = latest.current.selected;
    if (now === null) choose(initialSelection(next.intents, stored("active-intent")));
    else if (now !== CLASSIC && !turning.current.has(now) && !next.intents.some((tab) => tab.id === now && canSelect(tab))) {
      choose(successor(before?.intents ?? [], next.intents, now));
    }
  }, [choose, saver]);

  // Duet's answer to keeping a page open or closing it, from the part of the plugin that asked.
  useEffect(() => registerOpenPagesTaker((ticket, open) => {
    const now = latest.current.snapshot;
    if (!now) return;
    change.current += 1;
    const next = { ...now, intents: now.intents.map((tab) => tab.id === ticket ? { ...tab, open } : tab) };
    latest.current.snapshot = next;
    setSnapshot(next);
  }), []);

  const loadTabs = useCallback((): Promise<void> => {
    const asked = change.current;
    return rpc.call("listIntents").then(
      (next) => asked === change.current ? accept(next) : loadTabs(),
      () => {
        // Keep last known state on transient plugin RPC transport hiccup.
      },
    );
  }, [rpc, accept]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") loadTabs();
    };
    loadTabs();
    window.addEventListener("focus", loadTabs);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", loadTabs);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadTabs]);

  useRealtime(WORKSPACE_CHANGED_CHANNEL, loadTabs);

  const status = snapshot?.duetStatus ?? null;
  const unavailable = status !== null && status.state !== "ready" ? status : null;
  const tabs = snapshot && !unavailable ? snapshot.intents : EMPTY;
  const selection = snapshot && !unavailable ? selected : null;
  const [lastThird, setLastThird] = useState(() => stored("third-place"));
  const third = thirdPlace(tabs, selection, lastThird);
  useEffect(() => {
    if (third === lastThird || third === null) return;
    setLastThird(third);
    store("third-place", third);
  }, [third, lastThird]);
  const found = tabs.find(({ id, place }) => id === selection && place !== "basket");
  const activeTab = found && isOpenable(found) ? found : null;
  const isNew = found?.isNew === true;
  const paint = selection === null ? null
    : selection === CLASSIC ? classicPaint : paintFor(found?.color ?? null, appearance.mood);
  useTabLight(bar, selection);
  const guest = viewer?.kind === "web" && viewer.intentId === activeTab?.id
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

  useLayoutEffect(() => {
    publishWindowTab({ selection, tab: activeTab, isNew, tabs, duetReady: status?.state === "ready" });
  }, [selection, activeTab, isNew, tabs, status]);

  const activeId = activeTab?.id ?? null;
  const ready = snapshot !== null && !unavailable;
  useEffect(() => {
    if (!ready) return;
    const notify = () => {
      void rpc.call("watchIntent", { clientId: CLIENT_ID, intentId: activeId }).catch(() => {});
    };
    notify();
    const heartbeat = window.setInterval(notify, 120_000);
    return () => {
      window.clearInterval(heartbeat);
    };
  }, [rpc, ready, activeId]);

  // === The page on screen ===

  const onForm = panel?.pluginId === "duet-shell" && panel.path === "new-thread";
  const page = activeTab ? currentPage(activeTab, panel ? null : threadId, panel ? viewer : null, threads, onForm) : null;
  const live = useRef({ activeTab, page, threads, threadId, onNativePage: false });
  live.current = {
    activeTab, page, threads, threadId: panel ? null : threadId,
    onNativePage: !threadId && !panel && typeof window !== "undefined" && window.location.pathname === "/",
  };
  // The page the plugin itself is opening, and where it took it from.
  const expected = useRef<{ route: string; from: PageSource } | null>(null);
  const lastRoute = useRef<string | null>(null);
  const lastAddress = useRef<string | null>(null);
  // The tab this window went to last, and whether it had nothing to show but the form.
  const landed = useRef<{ tab: string; empty: boolean } | null>(null);
  const classicThread = useRef<string | null>(null);
  // Where the window itself came to after the last change of tab; null on the way there.
  const arrival = useRef<string | null>(null);
  const screen = panel ? `${panel.pluginId}/${panel.path}/${panel.subPath}` : threadId;
  useEffect(() => { arrival.current ??= window.location.pathname; }, [screen]);

  const saved = useCallback((tab: OpenableTab, shown: Page) =>
    toSavedPage(shown.kind === "web" ? { ...shown, ...webPosition(tab.id, shown) } : shown), []);

  /** Remember the page for this window and for the ticket. With `pausing` the person puts the tab away right here. */
  const leave = useCallback((pausing = false) => {
    const { activeTab: tab, page: shown, threadId: thread } = live.current;
    if (latest.current.selected === CLASSIC) classicThread.current = thread;
    saver.flush();
    if (!tab || !shown) return;
    intentPages.remember(tab, shown);
    const kept = saved(tab, shown);
    if (kept) (pausing ? saver.putAway : saver.opened)(tab.id, kept);
  }, [saver, saved]);

  useEffect(() => {
    const release = () => {
      leave();
      void rpc.call("watchIntent", { clientId: CLIENT_ID, intentId: null }).catch(() => {});
    };
    window.addEventListener("pagehide", release);
    return () => {
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [rpc, leave]);

  useEffect(() => onWebScroll((intentId, position) => {
    const { activeTab: tab, page: shown } = live.current;
    if (!tab || tab.id !== intentId || shown?.kind !== "web") return;
    const kept = toSavedPage({ ...shown, ...position });
    if (kept) saver.scrolled(tab.id, kept);
  }), [saver]);

  const route = page ? routeOf(page) : null;
  const address = page?.kind === "web" ? page.url : null;
  const touched = page?.kind === "web" && page.touched === true;
  // What was on screen when the window started wasn't opened just now. It is known only
  // once the threads are, and once the viewer of a document or a site has mounted.
  const started = threadsStatus !== "loading" && selection !== null && !(panel && viewer === null &&
    /\/plugins\/duet-shell\/(?:file|web)\//.test(window.location.pathname));
  useEffect(() => {
    if (!started) return;
    const { activeTab: tab, page: shown } = live.current;
    if (lastRoute.current === null) {
      lastRoute.current = tab && route !== null ? `${tab.id} ${route}` : "";
      lastAddress.current = address;
      return;
    }
    // Between two tabs the old route is still there for a moment, and it belongs to neither.
    if (!tab || !shown || route === null) return;
    const key = `${tab.id} ${route}`;
    const moved = lastRoute.current !== key;
    // The same page can be put on screen again, after a pause for one. It still has to be told where it is from.
    const ours = expected.current?.route === key ? expected.current : null;
    // A site that is still loading can change its address by itself. After the person has
    // touched it, another address is another page; its scroll position is saved on its own.
    if (!ours && !moved && (!touched || lastAddress.current === address)) return;
    lastRoute.current = key;
    lastAddress.current = address;
    expected.current = null;
    const kept = saved(tab, shown);
    if (ours) {
      if (ours.from !== "window" && kept) saver.shown(tab.id, kept, ours.from === "ticket");
      return;
    }
    // The person's own move.
    choice.current += 1;
    if (kept) saver.opened(tab.id, kept);
  }, [started, route, address, touched, activeId, saver, saved]);

  const goTo = useCallback((tab: OpenableTab, next: Page, from: PageSource) => {
    expected.current = { route: `${tab.id} ${routeOf(next)}`, from };
    if (next.kind === "form") openNewThread(navigate, tab);
    else if (next.kind === "thread") navigate.toThread(next.id);
    else navigate.toPluginPanel(next.kind, { subPath: intentSubPath(tab.id, next.kind === "file" ? next.address : next.id) });
  }, [navigate]);

  /** Show the last page of a tab, or its freshest thread, or a form for a new one. */
  const showTab = useCallback((tab: OpenableTab) => {
    const restored = intentPages.restore(tab, live.current.threads);
    const next = restored?.page;
    landed.current = { tab: tab.id, empty: !next };
    if (!next) {
      // The window comes to the form by itself: that isn't the person's move.
      expected.current = { route: `${tab.id} form`, from: "fallback" };
      // The forms of all tabs have one address: coming from another form, the window is already there.
      if (isOurPage("new-thread")) arrival.current = window.location.pathname;
      return openNewThread(navigate, tab);
    }
    if (next.kind === "web" && restored.from === "ticket") {
      intentPages.remember(tab, next);
      restoreWebPage(tab.id, next);
    }
    if (next.kind === "form" && isOurPage("new-thread")) arrival.current = window.location.pathname;
    goTo(tab, next, restored.from);
  }, [navigate, goTo]);

  const show = useCallback((id: Selection, tab: OpenableTab | null) => {
    arrival.current = null;
    if (id === CLASSIC) {
      if (classicThread.current) navigate.toThread(classicThread.current);
      else navigate.toCompose();
    } else if (tab) showTab(tab);
    else navigate.toPluginPanel("navigator", { subPath: navigatorSubPath(id, chosenWorkspace(id)) });
  }, [navigate, showTab]);

  const previous = useRef<Selection | null>(null);
  useLayoutEffect(() => {
    if (selection === null || previous.current === selection) return;
    // Until the threads are known, every saved thread would look gone.
    if (activeTab && threadsStatus === "loading") return;
    const left = previous.current;
    previous.current = selection;
    // A window that starts on a link keeps it. One that starts on BB's home returns to its tab.
    // The navigator is a page of its own tab only.
    const astray = isOurPage("navigator") && !isOurPage(`navigator/${selection}`);
    if (left === null && !live.current.onNativePage && !astray) return;
    if (viewer?.kind === "web" && viewer.intentId === left && !document.hasFocus()) {
      const browser = getDesktopBrowser();
      browser?.setVisible({ tabId: webTabId(left, viewer.id), visible: false });
      reclaimHostFocus(browser);
    }
    show(selection, activeTab);
  }, [selection, activeTab, threadsStatus, viewer, show]);

  const fallBack = useCallback(() => {
    const tab = live.current.activeTab;
    if (!tab) return;
    intentPages.forget(tab.id);
    const restored = intentPages.restore({ ...tab, page: null }, live.current.threads);
    if (restored) goTo(tab, restored.page, "fallback");
    else openNewThread(navigate, tab, true);
  }, [goTo, navigate]);

  // === Actions ===

  const select = useCallback((id: Selection) => {
    if (id === latest.current.selected) {
      // A link can put something else on screen while the tab stays selected.
      const { activeTab: current, page: shown } = live.current;
      const own = id === CLASSIC || (current ? shown !== null || isOurPage("new-thread") : isOurPage(`navigator/${id}`));
      if (!own) show(id, current);
      return;
    }
    const tab = latest.current.snapshot?.intents.find((row) => row.id === id);
    if (tab && !canSelect(tab)) {
      showErrorToast({ error: new Error(tab.errors[0]), fallbackMessage: "This tab can't open." });
      return;
    }
    leave();
    choose(id);
  }, [leave, choose, show]);

  // One press of the plus at a time, so that the tabs stand in the order of the presses and the last is selected.
  const adding = useRef(Promise.resolve());
  const newIntent = useCallback(() => {
    const mine = ++choice.current;
    adding.current = adding.current.then(async () => {
      const asked = ++change.current;
      const { id, snapshot: next } = await rpc.call("newIntent");
      if (asked === change.current) accept(next);
      else await loadTabs();
      if (mine !== choice.current || !latest.current.snapshot?.intents.some((tab) => tab.id === id)) return;
      leave();
      choose(id);
    }).catch((error: unknown) => showErrorToast({ error, fallbackMessage: "The new tab didn't open." }));
  }, [rpc, accept, choose, leave, loadTabs]);

  const place = useCallback((tab: IntentTab, to: TabPlace, before?: string | null) => {
    const current = latest.current.snapshot;
    if (!current) return;
    const wasOpen = to === "basket" && tab.id === latest.current.selected;
    if (wasOpen) leave(true);
    const mine = ++change.current;
    accept({ ...current, intents: applyPlaces(current.intents, movedPlaces(current.intents, tab.id, to, before)) });
    const moved = choice.current;
    rpc.call("placeTab", { tab: tab.id, to, ...(before === undefined ? {} : { before }) }).then(
      (next) => { if (mine === change.current) accept(next); },
      (error: unknown) => {
        showErrorToast({ error, fallbackMessage: `${tab.name} stays where it was.` });
        void loadTabs().then(() => {
          // The window went on to the neighbor too early. Back, unless the person has gone elsewhere since.
          const now = latest.current.snapshot?.intents.find(({ id }) => id === tab.id);
          const stayed = moved === choice.current && (arrival.current ?? window.location.pathname) === window.location.pathname;
          if (wasOpen && stayed && now && now.place !== "basket" && isOpenable(now)) choose(now.id);
        });
      },
    );
  }, [rpc, accept, choose, leave, loadTabs]);

  /**
   * Open a ticket in its tab and go there, unless the person has meanwhile gone
   * elsewhere. With `stay` the thread on screen is kept: it is why the tab comes back.
   * A ticket chosen in a New intent tab is opened in its place, so whoever is still in that tab goes along.
   */
  const open = useCallback(async (
    request: OpenRequest, { stay = false, numbered }: { stay?: boolean; numbered?: (ticket: string) => void } = {},
  ): Promise<OpenedTicket> => {
    const awaitManager = (tab: OpenableTab, still: boolean) => {
      const opened = choice.current;
      rpc.call("managerThread", { ticket: tab.id }).then(
        ({ threadId: id }) => { if (id && still) setArriving({ tab, id, opened }); },
        (error: unknown) => showErrorToast({
          error, fallbackMessage: `The manager of ${tab.name} didn't start. Check the thread list before you start one.`,
        }),
      );
    };
    const mine = ++choice.current;
    const from = window.location.pathname;
    const { instead } = request;
    const before = latest.current.snapshot?.intents ?? [];
    if (instead) turning.current.add(instead);
    let answer;
    try {
      answer = await rpc.call("openTicket", request);
    } catch (error) {
      if (!instead) throw error;
      // The answer may be lost after the work was done: then the ticket is in place of this tab.
      await loadTabs();
      turning.current.delete(instead);
      const now = latest.current.snapshot;
      const gone = now && !now.intents.some(({ id }) => id === instead);
      // A new ticket is never guessed: words sent to a wrong one can't be taken back.
      const heir = gone && !isNewTicket(request) && now.intents.find((row) => canSelect(row) && ("existing" in request
        ? row.id === request.existing : row.place === "active" && !before.some(({ id, place }) => id === row.id && place !== "basket")));
      const still = latest.current.selected === instead;
      if (heir && still) choose(heir.id);
      if (now) accept(now);
      if (heir && isOpenable(heir)) awaitManager(heir, still);
      if (heir) return { showThread: () => {} };
      throw error;
    }
    if (instead) turning.current.delete(instead);
    const { ticket, named, tab, failure, created, errors, snapshot: next } = answer;
    numbered?.(ticket.number);
    change.current += 1;
    if (!tab || !isOpenable(tab)) {
      accept(next);
      throw new TicketNotShownError(ticket.number, failure ?? tab?.errors[0] ?? "Its tab can't open.");
    }
    intentPages.forget(tab.id);
    saver.forget(tab.id);
    const still = instead && latest.current.selected === instead ||
      mine === choice.current && window.location.pathname === from;
    if (still) {
      leave();
      if (stay) previous.current = tab.id;
      landed.current = null;
      choose(tab.id);
    }
    // After the choice: the New intent tab that was selected isn't in this list anymore.
    accept(next);
    for (const error of errors) showErrorToast({ error: new Error(error), fallbackMessage: "An agent could not be updated." });
    if (created && named) awaitManager(tab, Boolean(still));
    const opened = choice.current;
    return { showThread: (id) => { if (still) setArriving({ tab, id, opened }); } };
  }, [rpc, accept, choose, leave, loadTabs, saver]);

  // A thread that has started in a tab just opened: its manager's, or the first of a new ticket. It
  // opens only where the window came to an empty form: not over a restored page, and not after the
  // person went on. The thread can be there before that form.
  const [arriving, setArriving] = useState<{ tab: OpenableTab; id: string; opened: number } | null>(null);
  useEffect(() => {
    if (!arriving) return;
    const there = landed.current?.tab === arriving.tab.id ? landed.current : null;
    const { page: shown } = live.current;
    const free = arriving.opened === choice.current && (!shown || shown.kind === "form") && there?.empty !== false;
    if (free && !(there && isOurPage("new-thread"))) return;
    setArriving(null);
    if (free) goTo(arriving.tab, { kind: "thread", id: arriving.id }, "fallback");
  }, [arriving, panel, threadId, route, goTo]);

  useEffect(() => registerTicketOpener((request, numbered) => open(request, { numbered })), [open]);

  const bringBack = useCallback((tab: IntentTab, stay = false) => {
    open({ existing: tab.id }, { stay }).catch((error: unknown) =>
      showErrorToast({ error, fallbackMessage: `${tab.name} stays in the Basket.` }));
  }, [open]);

  const askForForm = useCallback((tab: OpenableTab) => {
    choice.current += 1;
    openNewThread(navigate, tab);
  }, [navigate]);

  const actions: BarActions = {
    select,
    bringBack: (tab) => bringBack(tab),
    newThread: (tab) => { if (isOpenable(tab)) askForForm(tab); },
    putAway: (tab) => place(tab, "basket"),
    pin: (tab) => place(tab, "pinned"),
    unpin: (tab) => place(tab, "active"),
    move: (tab, before) => place(tab, "active", before),
  };

  useLayoutEffect(() => {
    if (!ready) return;
    const openSection = (sectionId: string) => {
      const target = latest.current.snapshot?.intents.find((tab) => tab.sectionId === sectionId);
      if (!target || !isOpenable(target)) return false;
      if (target.id !== latest.current.selected) {
        select(target.id);
        // The form is what was asked for, not the last page.
        previous.current = target.id;
      }
      askForForm(target);
      return true;
    };
    return bindNewThread(activeTab ? () => askForForm(activeTab) : null, openSection);
  }, [ready, activeTab, askForForm, select]);

  useEffect(() => registerFormOpener(() => {
    if (!activeTab) return false;
    askForForm(activeTab);
    return true;
  }), [activeTab, askForForm]);

  const pausedTab = !panel && threadId
    ? tabs.find((tab) => tab.place === "basket" && isOpenable(tab) && inSection(threads, threadId, tab.sectionId)) : undefined;
  const errors = snapshot?.errors ?? [];

  return (
    <>
      {activeTab && <ArchivedThreadFallback fallBack={fallBack} />}
      <style>{shellCss(mac, fullScreen)}</style>
      <style>{wardrobeCss}</style>
      {paint && <style>{focusFrameCss(paint)}</style>}
      <style>{ready ? otherSectionsCss(tabs, activeId) : ""}</style>
      <div ref={bar} data-duet-intent-tabs-bar="" data-mood={appearance.mood} data-numbers={appearance.numbers} data-mac={mac ? "" : undefined}>
        {unavailable ? (
          <div className="dit-offline" role="alert">
            <span className="dit-offline-dot" aria-hidden="true" />
            <span className="dit-offline-msg" title={unavailable.message}>
              {unavailable.message}
            </span>
            <button type="button" className="dit-retry" onClick={loadTabs}>
              Retry
            </button>
          </div>
        ) : selection !== null ? (
          <>
            <Pins mood={appearance.mood} tabs={tabs} selected={selection} third={third} actions={actions} />
            <div className="dit-center">
              <ActiveRow mood={appearance.mood} tabs={tabs} selected={selection} actions={actions} badge={(index) => intentTabCommandIds[index]
                ? <IntentTabShortcut commandId={intentTabCommandIds[index]} held={held} onBinding={onBinding} /> : null} />
              <PlusButton add={newIntent} />
            </div>
            <div className="dit-side dit-end">
              <Basket tabs={tabs} actions={actions} notice={errors.length > 0 ? (
                <span role="alert" className="dit-notice dit-warning" title={errors.join("\n")} aria-label={errors.join(". ")}>⚠</span>
              ) : null} />
              <Wardrobe appearance={appearance} change={changeAppearance} />
            </div>
          </>
        ) : null}
      </div>
      {pausedTab && (
        <div className="dit-paused-thread" role="status">
          <span>This thread belongs to {pausedTab.emoji} {pausedTab.name}, which is in the Basket.</span>
          <button type="button" onClick={() => bringBack(pausedTab, true)}>Bring back</button>
        </div>
      )}
    </>
  );
}

export function IntentTabsOverlay() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || typeof document === "undefined") return null;
  return createPortal(<IntentTabsBar />, document.body);
}
