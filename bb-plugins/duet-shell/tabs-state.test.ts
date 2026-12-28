import { deepStrictEqual, equal, match } from "node:assert/strict";
import test from "node:test";
import type { DuetTab, IntentTab } from "./tabs.ts";
import { createTabsState } from "./tabs-state.ts";

const duetTab = (ticket: string, change: Partial<DuetTab> = {}): DuetTab => ({
  ticket, place: "active", sectionId: `sec_${ticket}`, name: ticket, icon: "", color: "green",
  shelf: "work", paused: null, page: null, errors: [], ...change,
});

function fixture() {
  const server = { tabs: [duetTab("A"), duetTab("B")], running: true, broken: false, gate: null as Promise<void> | null };
  let changes = 0;
  const state = createTabsState({
    probe: async () => server.running ? { state: "ready", backendUrl: "http://duet" }
      : { state: "backend-offline", backendUrl: "http://duet", message: "Duet Host is offline" },
    sections: { check: async (tabs: readonly IntentTab[]) => [...tabs] },
    fetchImpl: (async () => {
      const body = JSON.stringify({ tabs: server.tabs, errors: [] });
      await server.gate;
      if (server.broken) throw new Error("stalled");
      return new Response(body);
    }) as typeof fetch,
    changed: () => { changes += 1; },
  });
  return { server, state, changes: () => changes, ids: () => state.snapshot.intents.map(({ id, place }) => `${id}:${place}`) };
}

test("windows are woken only by what they show, not by the last page", async () => {
  const { server, state, changes } = fixture();
  await state.refresh();
  equal(changes(), 1);
  server.tabs = [duetTab("A", { page: { thread: "thr_1" } }), duetTab("B")];
  await state.refresh();
  equal(changes(), 1);
  deepStrictEqual(state.snapshot.intents[0].page, { thread: "thr_1" });
  server.tabs = [duetTab("A", { shelf: "archive" }), duetTab("B")];
  await state.refresh();
  equal(changes(), 2);
});

test("without an answer the bar stays and says so; without Duet there is no bar", async () => {
  const { server, state, ids } = fixture();
  await state.refresh();
  server.broken = true;
  await state.refresh();
  deepStrictEqual(ids(), ["A:active", "B:active"]);
  match(state.snapshot.errors[0], /out of date.*stalled/);
  server.running = false;
  await state.refresh();
  deepStrictEqual([state.snapshot.duetStatus.state, ids()], ["backend-offline", []]);
  Object.assign(server, { running: true, broken: false });
  await state.refresh();
  deepStrictEqual([state.snapshot.duetStatus.state, state.snapshot.errors, ids().length], ["ready", [], 2]);
});

test("an answer from before a page was kept open doesn't close it, and a window hears of it", async () => {
  const { server, state, changes } = fixture();
  await state.refresh();
  const open = [{ file: "@Lab/a.md" }];
  let release = () => {};
  server.gate = new Promise((resolve) => { release = resolve; });
  const late = state.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  const before = changes();
  state.opened("A", open);
  deepStrictEqual([state.snapshot.intents.find(({ id }) => id === "A")?.open, changes()], [open, before + 1]);
  server.tabs = server.tabs.map((tab) => tab.ticket === "A" ? { ...tab, open } : tab);
  release();
  await late;
  deepStrictEqual(state.snapshot.intents.find(({ id }) => id === "A")?.open, open);
  // An answer of a Duet that doesn't keep pages open yet has no list.
  deepStrictEqual(state.snapshot.intents.find(({ id }) => id === "B")?.open, []);
});

test("an answer from before a move doesn't undo it", async () => {
  const { server, state, ids } = fixture();
  await state.refresh();
  let release = () => {};
  server.gate = new Promise((resolve) => { release = resolve; });
  const late = state.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  state.moved({ pinned: [], active: ["B"] });
  deepStrictEqual(ids(), ["B:active", "A:basket"]);
  server.tabs = [duetTab("B"), duetTab("A", { place: "basket" })];
  release();
  await late;
  deepStrictEqual(ids(), ["B:active", "A:basket"]);
});

test("the tab of a ticket takes the place of the New intent it was chosen in", async () => {
  const { server, state, ids } = fixture();
  const newTab = (id: string) => ({ ...duetTab(id), ticket: null, new: id, name: null, icon: null, sectionId: null });
  server.tabs = [newTab("new-1"), duetTab("A"), newTab("new-2"), duetTab("C", { place: "basket" })];
  await state.refresh();
  deepStrictEqual(state.snapshot.intents.map(({ name, isNew }) => [name, isNew]).slice(0, 2), [["New workspace", true], ["A", undefined]]);
  await state.known(duetTab("C"), "new-1");
  deepStrictEqual(ids(), ["C:active", "A:active", "new-2:active"]);
  await state.known(duetTab("A"), "new-2");
  deepStrictEqual(ids(), ["C:active", "A:active"], "a tab on the bar stays where it is");
});

test("a tab that came back stands at the end of the row, before the Basket", async () => {
  const { server, state, ids } = fixture();
  server.tabs = [duetTab("A"), duetTab("B", { place: "basket" }), duetTab("C", { place: "basket" })];
  await state.refresh();
  await state.known(duetTab("C"));
  deepStrictEqual(ids(), ["A:active", "C:active", "B:basket"]);
});

test("tabs kept from an earlier answer are marked stale until Duet answers again", async () => {
  const { server, state } = fixture();
  await state.refresh();
  equal(state.stale, null);
  server.broken = true;
  await state.refresh();
  match(state.stale ?? "", /stalled/);
  equal(state.snapshot.intents.length, 2);
  server.broken = false;
  await state.refresh();
  equal(state.stale, null);
});
