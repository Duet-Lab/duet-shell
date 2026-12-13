import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { openNewThread } from "./intent-pages.ts";
import { isNewThreadKey, registerIntentDraft } from "./new-thread-entry.ts";

test("only the active BB binding opens the intent draft", () => {
  const cmd = { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false };
  const ctrl = { ...cmd, metaKey: false, ctrlKey: true };
  equal(isNewThreadKey(cmd, "Meta+N"), true);
  equal(isNewThreadKey(ctrl, "Control+N"), true);
  equal(isNewThreadKey(cmd, "Control+N"), false);
  equal(isNewThreadKey(ctrl, "Meta+N"), false);
  equal(isNewThreadKey(cmd, "Meta+K"), false);
  equal(isNewThreadKey(cmd, null), false);
  for (const extra of ["shiftKey", "ctrlKey", "altKey", "isComposing"]) {
    equal(isNewThreadKey({ ...cmd, [extra]: true }, "Meta+N"), false);
  }
});

test("opening the same intent focuses its draft without reopening it", () => {
  const events: string[] = [];
  const navigate = {
    toPluginPanel(path: string) { events.push(path); },
    toCompose() { events.push("native"); },
  };
  const sun = { id: "Sun", ticket: "LABX01", sectionId: "s" };
  openNewThread(navigate, sun);
  const unmount = registerIntentDraft(sun.id, () => events.push("focus Sun"));
  try {
    openNewThread(navigate, sun);
    openNewThread(navigate, { id: "Moon", ticket: "LABX02", sectionId: "m" });
    openNewThread(navigate, { id: "Legacy", sectionId: "l" });
  } finally {
    unmount();
  }
  openNewThread(navigate, sun);
  deepStrictEqual(events, ["new-thread", "focus Sun", "new-thread", "native", "new-thread"]);
});
