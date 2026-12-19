import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { createIntentPages, intentSubPath, nextThread, webAddress } from "./intent-pages.ts";

const sun = { id: "Sun notes.yml", fileName: "Sun notes.yml", name: "Sun", sectionId: "s", path: "@Studio", emoji: "", color: null };
const moon = { ...sun, id: "Moon.yml", sectionId: "m", path: "@Research" };
const thread = { id: "t", sectionId: "s", parentThreadId: null, isArchived: false, isHidden: false };
const file = { kind: "file" as const, path: "A folder/100% #1.md", intentId: moon.id };

test("each window keeps its own last page for each intent", () => {
  const pages = createIntentPages();
  equal(pages.restore(sun, [thread]), undefined);
  pages.leave(sun, thread.id, null, [thread]);
  pages.leave(moon, null, file, [thread]);
  deepStrictEqual(pages.restore(sun, [thread]), { kind: "thread", id: thread.id });
  deepStrictEqual(pages.restore(moon, [thread]), file);
  equal(createIntentPages().restore(sun, [thread]), undefined);
  pages.forget(moon.id);
  equal(pages.restore(moon, []), undefined);
});

test("a previous tab's route cannot overwrite the destination during a quick switch", () => {
  const pages = createIntentPages();
  pages.leave(moon, null, file, []);
  pages.leave(moon, thread.id, null, [thread]);
  pages.leave(moon, null, { ...file, intentId: sun.id }, []);
  deepStrictEqual(pages.restore(moon, []), file);
});

test("a thread must still be visible and belong to the same section on return", () => {
  const pages = createIntentPages();
  pages.leave(sun, thread.id, null, [thread]);
  equal(pages.restore(sun, []), undefined);
  for (const change of [{ sectionId: "m" }, { isArchived: true }, { isHidden: true }]) {
    equal(pages.restore(sun, [{ ...thread, ...change }]), undefined);
  }
});

test("children inherit placement only from an available parent chain", () => {
  const child = { ...thread, id: "child", sectionId: null, parentThreadId: thread.id };
  const pages = createIntentPages();
  pages.leave(sun, child.id, null, [child, thread]);
  deepStrictEqual(pages.restore(sun, [thread, child]), { kind: "thread", id: child.id });
  equal(pages.restore(sun, [child]), undefined);
  equal(pages.restore(sun, [child, { ...thread, sectionId: null, parentThreadId: child.id }]), undefined);
});

test("the tab's latest visible top-level thread takes the place of an archived one", () => {
  const row = (id: string, latestAttentionAt: number, change = {}) => ({ ...thread, id, latestAttentionAt, ...change });
  const threads = [
    row("old", 1), row("latest", 5), row("archived", 9, { isArchived: true }),
    row("hidden", 9, { isHidden: true }), row("child", 9, { parentThreadId: "old" }),
    row("other tab", 9, { sectionId: "m" }), row("no section", 9, { sectionId: null }),
  ];
  equal(nextThread(threads, "s"), "latest");
  equal(nextThread(threads, "empty"), undefined);
});

test("a file cannot follow the reused name of a changed root or section", () => {
  const pages = createIntentPages();
  pages.leave(moon, null, file, []);
  equal(pages.restore({ ...moon, path: sun.path }, []), undefined);
  equal(pages.restore({ ...moon, sectionId: sun.sectionId }, []), undefined);
  equal(intentSubPath(sun.id, file.path), "intent/Sun notes.yml/A folder/100% #1.md");
});

test("the same bookmark keeps different addresses without putting them in BB routes", () => {
  const pages = createIntentPages();
  const a = { kind: "web" as const, intentId: sun.id, id: "search", url: "https://example.org/a?q=1#here" };
  const b = { ...a, intentId: moon.id, url: "https://example.org/b" };
  pages.leave(sun, null, a, []);
  pages.leave(moon, null, b, []);
  deepStrictEqual(pages.restore(sun, []), a);
  deepStrictEqual(pages.restore(moon, []), b);
  equal(intentSubPath(sun.id, a.id), "intent/Sun notes.yml/search");
  for (const url of ["about:blank", "file:///tmp/test", "", "not a URL"]) {
    equal(webAddress(url), null);
    pages.leave(sun, null, { ...a, url }, []);
    equal(pages.restore(sun, []), undefined);
  }
});
