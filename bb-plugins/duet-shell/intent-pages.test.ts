import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import {
  createIntentPages, createPageSaver, currentPage, fromSavedPage, intentSubPath, nextThread, toSavedPage, webAddress,
  type Page,
} from "./intent-pages.ts";
import type { OpenableTab, SavedPage } from "./tabs.ts";

const tab = (id: string, change: Partial<OpenableTab> = {}): OpenableTab => ({
  id, place: "active", sectionId: `sec_${id}`, name: id, emoji: "", color: null, open: [],
  archived: false, paused: null, page: null, errors: [], ...change,
});

const sun = tab("LABX01", { sectionId: "s" });
const moon = tab("LABX02", { sectionId: "m" });
const thread = { id: "t", sectionId: "s", parentThreadId: null, isArchived: false, isHidden: false, latestAttentionAt: 1 };
const file: Page & { kind: "file" } = { kind: "file", address: "@Research/A folder/100% #1.md", intentId: moon.id };
const threadPage: Page = { kind: "thread", id: "t" };

test("between tabs a window returns to its own page, else to the ticket's, else to the freshest thread", () => {
  const pages = createIntentPages();
  const withPage = { ...moon, page: { file: "@Research/INDEX.md" } };
  deepStrictEqual(pages.restore(withPage, []), { page: { kind: "file", intentId: moon.id, address: "@Research/INDEX.md" }, from: "ticket" });
  pages.remember(moon, file);
  deepStrictEqual(pages.restore(withPage, []), { page: file, from: "window" });
  pages.forget(moon.id);
  equal(pages.restore(withPage, [])?.from, "ticket");
  deepStrictEqual(pages.restore(sun, [thread]), { page: threadPage, from: "fallback" });
  equal(pages.restore(sun, []), undefined);
});

test("a thread must still belong to the tab, otherwise the freshest one opens", () => {
  const pages = createIntentPages();
  const fresh = { ...thread, id: "fresh", latestAttentionAt: 5 };
  pages.remember(sun, threadPage);
  deepStrictEqual(pages.restore(sun, [thread, fresh])?.page, threadPage);
  for (const change of [{ sectionId: "m" }, { isArchived: true }, { isHidden: true }]) {
    deepStrictEqual(pages.restore(sun, [{ ...thread, ...change }, fresh]), { page: { kind: "thread", id: "fresh" }, from: "fallback" });
  }
  // On another BB server the saved thread doesn't exist.
  equal(createIntentPages().restore({ ...sun, page: { thread: "elsewhere" } }, [fresh])?.from, "fallback");
  const child = { ...thread, id: "child", sectionId: null, parentThreadId: "t" };
  pages.remember(sun, { kind: "thread", id: "child" });
  deepStrictEqual(pages.restore(sun, [thread, child])?.page, { kind: "thread", id: "child" });
  equal(pages.restore(sun, [child, { ...thread, sectionId: null, parentThreadId: "child" }]), undefined);
});

test("a page cannot follow a tab to another section, and belongs to the tab it was opened in", () => {
  const pages = createIntentPages();
  pages.remember(moon, file);
  equal(pages.restore({ ...moon, sectionId: "s" }, []), undefined);
  equal(currentPage(sun, null, file, []), null);
  equal(currentPage(moon, "t", null, [thread]), null);
  deepStrictEqual(currentPage(moon, null, file, []), file);
  equal(intentSubPath(sun.id, file.address), "intent/LABX01/@Research/A folder/100% #1.md");
  // The map of the tab's folders is a page of the window, but not one a ticket can keep.
  const map: Page = { kind: "file", address: "", intentId: moon.id };
  deepStrictEqual(currentPage(moon, null, map, []), map);
  equal(toSavedPage(map), null);
});

test("pages survive the trip through the ticket", () => {
  const web: Page = { kind: "web", intentId: sun.id, id: "google", url: "https://www.google.com/search?q=1", scroll: 300.4 };
  deepStrictEqual(toSavedPage(threadPage), { thread: "t" });
  deepStrictEqual(toSavedPage(file), { file: "@Research/A folder/100% #1.md" });
  deepStrictEqual(toSavedPage(web), { url: web.url, scroll: 300 });
  // The top is a position too: without it another window would stay where it was.
  deepStrictEqual(toSavedPage({ ...web, scroll: 0 }), { url: web.url, scroll: 0 });
  deepStrictEqual(toSavedPage({ ...web, scroll: undefined }), { url: web.url });
  deepStrictEqual(fromSavedPage(sun, { url: web.url, scroll: 300 }, () => "google"), { ...web, scroll: 300 });
  equal((fromSavedPage(sun, { url: "https://example.org/" }) as { id: string }).id, "page");
  // A document or a folder anywhere Duet knows opens by its address, whatever the tab's own folders are.
  deepStrictEqual(fromSavedPage(sun, { file: "@Elsewhere/a.md" }), { kind: "file", intentId: sun.id, address: "@Elsewhere/a.md" });
  deepStrictEqual(toSavedPage({ kind: "file", intentId: sun.id, address: "@Elsewhere", canonical: "@Other" }), { file: "@Elsewhere" });
  for (const url of ["about:blank", "file:///tmp/test", "", "https://me:secret@example.org/"]) {
    equal(toSavedPage({ kind: "web", intentId: sun.id, id: "page", url }), null);
  }
  equal(webAddress("not a URL"), null);
});

test("only the person's own pages are saved, each once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: [string, SavedPage][] = [];
  const saver = createPageSaver(async (ticket, page) => { sent.push([ticket, page]); }, undefined, 2_000);
  const answered = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
  const site = (scroll: number) => ({ url: "https://example.org/", scroll });
  saver.shown("A", { thread: "fallback" }, false);
  saver.opened("A", { thread: "fallback" });
  deepStrictEqual(sent, []);
  saver.opened("A", { thread: "t" });
  saver.opened("A", { thread: "t" });
  await answered();
  saver.opened("A", { thread: "t" });
  deepStrictEqual(sent.splice(0), [["A", { thread: "t" }]]);
  for (const scroll of [10, 20, 30]) { saver.scrolled("A", site(scroll)); t.mock.timers.tick(1_500); }
  deepStrictEqual(sent, []);
  t.mock.timers.tick(500);
  await answered();
  deepStrictEqual(sent.splice(0), [["A", site(30)]]);
  // Another page cancels the position of the previous one; leaving the tab saves it at once.
  saver.scrolled("A", site(40));
  saver.opened("A", { thread: "u" });
  await answered();
  t.mock.timers.tick(5_000);
  deepStrictEqual(sent.splice(0), [["A", { thread: "u" }]]);
  saver.scrolled("A", site(50));
  saver.flush();
  saver.flush();
  await answered();
  deepStrictEqual(sent.splice(0), [["A", site(50)]]);
  saver.scrolled("A", site(60));
  saver.forget("A");
  t.mock.timers.tick(5_000);
  deepStrictEqual(sent, []);
});

test("a tab has one request at a time, the newest page waits, and a refused page is sent again", async () => {
  const sent: string[] = [];
  const answers: ((accepted: boolean) => void)[] = [];
  const failures: string[] = [];
  const saver = createPageSaver(
    (_ticket, page) => {
      sent.push((page as { thread: string }).thread);
      return new Promise((resolve, reject) => answers.push((accepted) => accepted ? resolve(null) : reject(new Error("offline"))));
    },
    (ticket, error) => failures.push(`${ticket}: ${(error as Error).message}`),
  );
  const answer = async (accepted: boolean) => { answers.shift()!(accepted); for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
  for (const thread of ["1", "2", "3"]) saver.opened("A", { thread });
  deepStrictEqual(sent, ["1"]);
  // The tab goes to the Basket meanwhile: what is on its way still arrives.
  saver.forget("A");
  await answer(true);
  deepStrictEqual(sent, ["1", "3"]);
  await answer(false);
  deepStrictEqual(failures, ["A: offline"]);
  saver.opened("A", { thread: "3" });
  deepStrictEqual(sent, ["1", "3", "3"]);
  await answer(true);
  saver.opened("A", { thread: "3" });
  equal(sent.length, 3);
});

test("a pause hands over the page of this window, unless it only stands in for one that is gone", async () => {
  const sent: SavedPage[] = [];
  const saver = createPageSaver(async (_ticket, page) => { sent.push(page); });
  const answered = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
  saver.opened("A", { thread: "t" });
  await answered();
  // Another window may have sent its own page since, so this one is sent again.
  saver.putAway("A", { thread: "t" });
  await answered();
  deepStrictEqual(sent.splice(0), [{ thread: "t" }, { thread: "t" }]);
  saver.shown("A", { thread: "saved" }, true);
  saver.putAway("A", { thread: "saved" });
  await answered();
  deepStrictEqual(sent.splice(0), [{ thread: "saved" }]);
  saver.shown("A", { thread: "fallback" }, false);
  saver.putAway("A", { thread: "fallback" });
  await answered();
  deepStrictEqual(sent, []);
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

test("the New thread form is a page this window returns to, but not one Duet keeps", () => {
  const pages = createIntentPages();
  const tab = { id: "SUN", sectionId: "sec", page: { thread: "t1" }, open: [] } as unknown as OpenableTab;
  const form = currentPage(tab, null, null, [], true);
  deepStrictEqual(form, { kind: "form", intentId: "SUN" });
  equal(toSavedPage(form!), null);
  pages.remember(tab, form!);
  deepStrictEqual(pages.restore(tab, []), { page: form, from: "window" });
});
