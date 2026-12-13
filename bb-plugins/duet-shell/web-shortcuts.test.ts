import { deepStrictEqual, equal, ok } from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  bindWebShortcuts,
  cancelReclaimHostFocus,
  reclaimHostFocus,
  type BrowserFocusBridge,
  type BrowserPageBridge,
} from "./web-shortcuts.ts";

function fixture(modifier: "Meta" | "Alt") {
  const messages: unknown[] = [];
  const actions: unknown[] = [];
  const listeners = new Map<string, Set<(event: Partial<KeyboardEvent>) => void>>();
  let focused = true;
  let blocked = false;
  let state: Parameters<BrowserPageBridge["onState"]>[0] | undefined;
  let receive: ((message: { tabId: string; channel: string; data: unknown }) => void) | undefined;
  let channel = "";
  const page = {
    addEventListener(type: string, fn: (event: Partial<KeyboardEvent>) => void, opts: AddEventListenerOptions) {
      const set = listeners.get(type) ?? new Set();
      listeners.set(type, set);
      set.add(fn);
      opts.signal?.addEventListener("abort", () => set.delete(fn));
    },
  };
  const browser: BrowserPageBridge = {
    onState(fn) { state = fn; return () => { state = undefined; }; },
    onPageMessage(fn) { receive = fn; return () => { receive = undefined; }; },
    evaluate(request) {
      equal(request.world, "isolated");
      channel = request.channel;
      const bb = { postMessage(data: unknown) {
        messages.push(data);
        receive?.({ tabId: request.tabId, channel: request.channel, data });
      } };
      runInNewContext(request.expression, {
        window: page, document: { hasFocus: () => focused }, AbortController, bb,
      });
      return Promise.resolve({ ok: true });
    },
  };
  const stop = bindWebShortcuts(browser, "web", modifier, {
    "select-intent-1": modifier + "+3",
    "select-intent-2": modifier + "+2",
    "select-intent-4": "Control+4",
  }, value => actions.push(value), index => actions.push(index), () => blocked);
  function fire(key: string, overrides: Partial<KeyboardEvent> = {}, type = "keydown") {
    let consumed = false;
    const event = {
      key, code: "Digit" + key, isTrusted: true, metaKey: modifier === "Meta",
      altKey: modifier === "Alt", getModifierState: () => false,
      preventDefault: () => { consumed = true; }, stopPropagation() {}, ...overrides,
    };
    for (const listener of listeners.get(type) ?? []) listener(event);
    return consumed;
  }
  return {
    fire, actions, messages, stop,
    blur: () => { focused = false; fire("", {}, "blur"); },
    block: () => { blocked = true; },
    send: (data: unknown, tabId = "web", id = channel) => receive?.({ data, tabId, channel: id }),
    reload: () => {
      state?.({ tabId: "web", url: "https://example.org", isLoading: true });
      listeners.clear();
      Reflect.deleteProperty(page, "duetIntentKeys");
      state?.({ tabId: "web", url: "https://example.org", isLoading: false });
    },
  };
}

for (const modifier of ["Meta", "Alt"] as const) {
  test(`web shortcuts honor ${modifier} bindings, including remaps and reloads`, () => {
    const f = fixture(modifier);
    ok(f.stop);
    f.fire(modifier);
    equal(f.fire("3"), true);
    f.fire(modifier, {}, "keyup");
    deepStrictEqual(f.actions, [modifier, 0, null]);
    f.reload();
    f.reload();
    equal(f.fire("2"), true);
    equal(f.fire("2", { isTrusted: false }), false);
    f.fire(modifier);
    f.blur();
    equal(f.fire("3"), false);
    deepStrictEqual(f.actions, [modifier, 0, null, 1, modifier, null]);
    deepStrictEqual(f.messages, ["show", "3", "hide", "2", "show", "hide"]);
    f.stop();
  });
}

test("the site keeps ordinary input, unbound digits, other chords, AltGr and composition", () => {
  const f = fixture("Alt");
  for (const extra of [{ altKey: false }, { ctrlKey: true }, { shiftKey: true },
    { metaKey: true }, { isComposing: true }, { getModifierState: () => true }]) {
    equal(f.fire("2", extra), false);
  }
  for (const key of ["1", "4", "0", "9", "a", "Enter"]) equal(f.fire(key), false);
  deepStrictEqual(f.messages, []);
  f.stop?.();
});

test("ignore stale, malformed and blocked messages, and release the guest on unmount", () => {
  const f = fixture("Meta");
  f.send("2", "other");
  f.send("2", "web", "old");
  f.send(2);
  f.send("8");
  f.send("show");
  f.block();
  f.send("2");
  deepStrictEqual(f.actions, ["Meta", null]);
  f.stop?.();
  equal(f.fire("2"), false);
  f.reload();
  equal(f.fire("2"), false);
  deepStrictEqual(f.messages, []);
});

test("re-installs after bfcache navigation without isLoading=true and retries when attach lags", async () => {
  const listeners = new Map<string, Set<(event: Partial<KeyboardEvent>) => void>>();
  let state: Parameters<BrowserPageBridge["onState"]>[0] | undefined;
  let receive: ((message: { tabId: string; channel: string; data: unknown }) => void) | undefined;
  let ready = false;
  const actions: unknown[] = [];
  const page = {
    addEventListener(type: string, fn: (event: Partial<KeyboardEvent>) => void, opts: AddEventListenerOptions) {
      const set = listeners.get(type) ?? new Set();
      listeners.set(type, set);
      set.add(fn);
      opts.signal?.addEventListener("abort", () => set.delete(fn));
    },
  };
  const browser: BrowserPageBridge = {
    onState(fn) { state = fn; return () => { state = undefined; }; },
    onPageMessage(fn) { receive = fn; return () => { receive = undefined; }; },
    evaluate(request) {
      if (!ready) return Promise.resolve({ ok: false });
      const bb = {
        postMessage(data: unknown) {
          receive?.({ tabId: request.tabId, channel: request.channel, data });
        },
      };
      runInNewContext(request.expression, {
        window: page, document: { hasFocus: () => true }, AbortController, bb,
      });
      return Promise.resolve({ ok: true });
    },
  };
  const stop = bindWebShortcuts(
    browser,
    "web",
    "Meta",
    { "select-intent-2": "Meta+2" },
    (value) => actions.push(value),
    (index) => actions.push(index),
    () => false,
  );
  // Initial evaluate returned { ok: false }; once attach finishes, retry installs the listener.
  ready = true;
  await new Promise((resolve) => setTimeout(resolve, 80));
  const fire2 = () => {
    let consumed = false;
    const event = {
      key: "2", code: "Digit2", isTrusted: true, metaKey: true, altKey: false,
      getModifierState: () => false, preventDefault: () => { consumed = true; }, stopPropagation() {},
    };
    for (const listener of listeners.get("keydown") ?? []) listener(event);
    return consumed;
  };
  equal(fire2(), true);
  // Simulate bfcache document swap emitting isLoading=false directly without isLoading=true.
  listeners.clear();
  Reflect.deleteProperty(page, "duetIntentKeys");
  state?.({ tabId: "web", url: "https://example.org/cached", isLoading: false });
  equal(fire2(), true);
  deepStrictEqual(actions, [1, 1]);
  stop?.();
});

test("reclaimHostFocus attaches hidden /health tab, deduplicates, and detaches on host focus or cancel", async () => {
  const attached: Parameters<BrowserFocusBridge["attach"]>[0][] = [];
  const detached: string[] = [];
  const focusListeners = new Set<() => void>();
  let focused = true;
  const browser: BrowserFocusBridge = {
    attach(request) { attached.push(request); },
    detach(tabId) { detached.push(tabId); },
  };
  const makeHost = (href: string) => ({
    location: { href },
    addEventListener(_type: "focus", fn: () => void) {
      focusListeners.add(fn);
    },
    removeEventListener(_type: "focus", fn: () => void) {
      focusListeners.delete(fn);
    },
  });

  // No-op when host already has focus or URL is not HTTP(S).
  reclaimHostFocus(browser, makeHost("http://127.0.0.1:4123/threads/1"), () => focused);
  focused = false;
  reclaimHostFocus(browser, makeHost("file:///index.html"), () => focused);
  equal(attached.length, 0);

  // Single-flight attach + immediate detach on host focus event.
  const host = makeHost("http://127.0.0.1:4123/threads/1");
  reclaimHostFocus(browser, host, () => focused);
  reclaimHostFocus(browser, host, () => focused);
  equal(attached.length, 1);
  deepStrictEqual(attached[0], {
    tabId: "duet-shell-web:__focus-return__",
    threadId: "duet-shell-web",
    url: "http://127.0.0.1:4123/health",
    bounds: { x: 0, y: 0, width: 1, height: 1 },
    visible: false,
  });
  equal(detached.length, 0);
  for (const listener of [...focusListeners]) listener();
  deepStrictEqual(detached, ["duet-shell-web:__focus-return__"]);
  equal(focusListeners.size, 0);

  // Explicit cancellation when a visible web view takes over.
  reclaimHostFocus(browser, host, () => focused);
  equal(attached.length, 2);
  cancelReclaimHostFocus();
  deepStrictEqual(detached, [
    "duet-shell-web:__focus-return__",
    "duet-shell-web:__focus-return__",
  ]);
  equal(focusListeners.size, 0);
});
