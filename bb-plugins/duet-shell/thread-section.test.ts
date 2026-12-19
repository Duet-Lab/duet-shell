import { equal } from "node:assert/strict";
import test from "node:test";
import { resolveThreadSection, type ThreadRow } from "./thread-section.ts";

const row = (id: string, rest: Partial<ThreadRow> = {}): ThreadRow => ({
  id, sectionId: null, parentThreadId: null, ...rest,
});

test("a thread without a section belongs where its parent or source does", async () => {
  const fork = { originKind: "fork", visibility: "visible" };
  const rows = new Map(
    [
      row("root", { sectionId: "sec" }),
      row("child", { parentThreadId: "root" }),
      row("grandchild", { parentThreadId: "child" }),
      row("side-chat", { ...fork, sourceThreadId: "child", visibility: "hidden", originPluginId: "side-chat" }),
      row("fork-of-child", { ...fork, sourceThreadId: "child" }),
      row("detached-fork", { ...fork, sourceThreadId: "root" }),
      row("own", { sectionId: "other", parentThreadId: "root" }),
      row("orphan", { parentThreadId: "gone" }),
      row("loop-a", { parentThreadId: "loop-b" }),
      row("loop-b", { parentThreadId: "loop-a" }),
      row("classic"),
    ].map((thread) => [thread.id, thread]),
  );
  const expected = {
    root: "sec", child: "sec", grandchild: "sec", "side-chat": "sec", "fork-of-child": "sec",
    "detached-fork": null, own: "other", orphan: null, "loop-a": null, classic: null,
  };
  for (const [id, section] of Object.entries(expected)) {
    equal(await resolveThreadSection(rows.get(id)!, async (key) => rows.get(key) ?? null), section, id);
  }
});
