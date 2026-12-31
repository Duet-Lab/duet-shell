import { deepStrictEqual, equal, match, rejects } from "node:assert/strict";
import test from "node:test";
import { newTicketNote, threadStarter, titleFrom, type StartRequest } from "./first-thread.ts";
import { toIntentTab, type DuetTab } from "./tabs.ts";

const tab = (ticket: string, name: string | null, rest: Partial<DuetTab> = {}): DuetTab => ({
  ticket, place: "active", sectionId: `sec_${ticket}`, name, icon: null, color: null,
  shelf: "work", paused: null, page: null, projects: ["Lab"], errors: [], ...rest,
});
const words = (text: string) => ({ type: "text", text, mentions: [] });
const send = (ticket: string, text = "Plant a garden"): StartRequest => ({
  tab: ticket, agent: "Gardener",
  request: {
    projectId: "form", providerId: "codex", model: "m", reasoningLevel: "high", permissionMode: "full",
    executionInputSources: {}, environment: { type: "project-default" }, input: [words(text)],
  } as never,
});

function fixture() {
  const state = {
    tabs: [tab("LAB001", null), tab("LAB002", "Roses")], stale: false, prepared: true,
    threads: new Set<string>(), answer: "ok" as "ok" | "refused" | "lost",
  };
  const spawned: Record<string, unknown>[] = [];
  let release = () => {};
  const gate = { hold: false };
  const start = threadStarter({
    freshTabs: async () => {
      if (state.stale) throw new Error("Duet didn't confirm the workspace tabs");
      return state.tabs.map(toIntentTab);
    },
    hasThreads: async (section) => state.threads.has(section),
    async prepareAgent() {
      if (!state.prepared) throw new Error("Gardener does not deploy");
      return { projectId: "agent", environmentId: "env" };
    },
    async spawn(request) {
      if (gate.hold) await new Promise<void>((resolve) => { release = resolve; });
      if (state.answer === "refused") throw new Error("BB rejected the launch");
      state.threads.add(request.sectionId as string);
      if (state.answer === "lost") throw new Error("BB did not confirm the launch");
      spawned.push(request as never);
      return { id: `thr_${spawned.length}` };
    },
  });
  return { state, spawned, start, gate, release: () => release() };
}
const inputs = (request: Record<string, unknown>) => request.input as { text: string; visibility?: string }[];

test("the first thread of a ticket without a name gets the note, hidden, after the person's words", async () => {
  const { spawned, start } = fixture();
  await start(send("LAB001"));
  const [mine, note, ...rest] = inputs(spawned[0]);
  deepStrictEqual([mine, rest], [words("Plant a garden"), []]);
  deepStrictEqual([note.visibility, note.text], ["agent-only", newTicketNote("LAB001")]);
  match(note.text, /duet ticket edit LAB001/);
  match(note.text, /already-listed additional\s+projects first/);
  match(note.text, /duet orient '@LAB001'/);
  equal(spawned[0].title, "Plant a garden");
  deepStrictEqual([spawned[0].projectId, spawned[0].sectionId, spawned[0].pluginMetadata], ["agent", "sec_LAB001", { tab: "LAB001" }]);
  deepStrictEqual(spawned[0].environment, { type: "reuse", environmentId: "env" });
});

test("a second thread, and any thread of a ticket with a name, goes as it was written", async () => {
  const { spawned, start } = fixture();
  await start(send("LAB001"));
  await start(send("LAB001", "Water it"));
  await start(send("LAB002"));
  for (const request of spawned.slice(1)) deepStrictEqual([inputs(request).length, "title" in request], [1, false]);
});

test("while the first thread starts, another one waits for it with its draft", async () => {
  const { state, spawned, start, gate, release } = fixture();
  gate.hold = true;
  const first = start(send("LAB001"));
  const second = start(send("LAB001", "Water it"));
  await rejects(second, /LAB001 is starting its first thread/);
  gate.hold = false;
  release();
  equal(await first, "thr_1");
  equal(await start(send("LAB001", "Water it")), "thr_2");
  equal(inputs(spawned[1]).length, 1);
  equal(state.threads.size, 1);
});

test("a failed launch leaves the note for the next one, a lost answer doesn't", async () => {
  for (const [failure, notes] of [["prepare", 2], ["refused", 2], ["lost", 1]] as const) {
    const { state, spawned, start } = fixture();
    if (failure === "prepare") state.prepared = false;
    else state.answer = failure;
    await rejects(start(send("LAB001")));
    Object.assign(state, { prepared: true, answer: "ok" });
    await start(send("LAB001"));
    equal(inputs(spawned[0]).length, notes, failure);
  }
});

test("nothing starts on an old answer of Duet, or in a tab that isn't there", async () => {
  const { state, spawned, start } = fixture();
  state.stale = true;
  await rejects(start(send("LAB001")), /didn't confirm/);
  state.stale = false;
  await rejects(start(send("LAB009")), /has no tab/);
  equal(spawned.length, 0);
});

test("a ticket that can't be found isn't one without a name", () => {
  equal(toIntentTab(tab("LAB001", null)).unnamed, true);
  equal(toIntentTab(tab("LAB001", null, { shelf: null })).unnamed, undefined);
  equal(toIntentTab(tab("LAB002", "Roses")).unnamed, undefined);
});

test("the title is the person's first words, never the note", () => {
  const title = (...parts: object[]) => titleFrom(parts as never);
  equal(title(words("  Plant\n a   garden ")), "Plant a garden");
  equal(title({ type: "localFile", path: "/a" }), null);
  equal(title({ ...words("hidden"), visibility: "agent-only" }), null);
  match(title(words("🌱".repeat(100)))!, /^(🌱){79}…$/u);
});
