import { deepStrictEqual, equal, match, rejects } from "node:assert/strict";
import test from "node:test";
import { defineCli } from "@get-bb/plugin-sdk";
import { createSearchControl, SearchError, type ControlDeps } from "./search-control.ts";
import { searchCliCommands } from "./search-cli.ts";
import { parseReport } from "./search-report.ts";
import type { RunPortion } from "./search-runs.ts";
import type { IntentTab, OpenPage, SearchPage } from "./tabs.ts";

const search: SearchPage = {
  search: "s_abc123", in: ["@ABC001"], query: "Basket", regex: false, case: false, word: false, include: [], exclude: [],
};

function fixture() {
  const tab: IntentTab = {
    id: "ABC001", place: "active", sectionId: "sec_1", name: "ABC001", emoji: "", color: null, archived: false, paused: null,
    page: null, open: [{ ...search }], errors: [],
  };
  const reports = new Map<string, string>();
  const changed: string[] = [];
  let release: (portion: RunPortion) => void = () => {};
  const stopped: string[] = [];
  const deps: ControlDeps = {
    freshTabs: async () => [tab],
    async updatePage(_ticket, page) {
      tab.open = tab.open.map((row) => "search" in row && row.search === page.search ? page : row);
      return tab.open;
    },
    async folder(address) {
      if (address === "@Nowhere") throw new Error("not found");
      return address.replace("@Lab/work/ABC001_Thing", "@ABC001");
    },
    resolve: async (addresses) => ({ roots: addresses.map((address) => ({ address, path: `/x/${address}` })), unresolved: [] }),
    async writeReport(ticket, id, text) {
      reports.set(id, text);
      return `@${ticket}/searches/${id}.md`;
    },
    resultsChanged: (_ticket, id) => changed.push(id),
    runs: {
      start: () => "run_1",
      wait: () => new Promise<RunPortion>((resolve) => { release = resolve; }),
      stop: (id: string) => { stopped.push(id); },
      poll: () => null, dispose: () => {},
    } as unknown as ControlDeps["runs"],
    now: () => new Date("2026-12-28T01:00:00.000Z"),
  };
  const control = createSearchControl(deps);
  const done = (state: RunPortion["state"] = "done"): RunPortion => ({
    events: [{ type: "hits", file: { address: "@ABC001/a.md", size: 10, lines: [{ line: 2, text: "Basket", count: 1, ranges: [[0, 6]] }] } }],
    cursor: 1, state, totals: state === "done" ? { filesRead: 3, bytesRead: 30, matches: 1, filesWithMatches: 1, skipped: {} } : null,
    complete: state === "done", limit: false, error: null,
  });
  return { tab, control, reports, changed, stopped, release: (portion: RunPortion) => release(portion), done, deps };
}

test("a change lands on the latest search and keeps what someone else changed", async () => {
  const f = fixture();
  await f.control.patch("ABC001", "s_abc123", { include: ["*.md"] });
  const saved = await f.control.patch("ABC001", "s_abc123", { query: "Cart", in: ["@ABC001", "@Lab/work/ABC001_Thing/x"] });
  deepStrictEqual([saved.query, saved.include, saved.in], ["Cart", ["*.md"], ["@ABC001", "@ABC001/x"]]);
  await rejects(f.control.patch("ABC001", "s_abc123", { in: ["@Nowhere"] }), (error: SearchError) => error.code === "invalid_value");
  await rejects(f.control.patch("ABC001", "s_abc123", { in: [] }), /at least one folder/);
});

test("a search closed meanwhile isn't brought back by a change", async () => {
  const f = fixture();
  f.tab.open = [];
  await rejects(f.control.patch("ABC001", "s_abc123", { query: "x" }), (error: SearchError) => error.code === "not_found");
});

test("one run at a time per search; its results are kept and the windows told", async () => {
  const f = fixture();
  const { finished } = await f.control.start("ABC001", "s_abc123");
  await rejects(f.control.start("ABC001", "s_abc123"), (error: SearchError) => error.code === "search_busy");
  f.release(f.done());
  const outcome = await finished;
  deepStrictEqual(outcome.saved, { address: "@ABC001/searches/s_abc123.md" });
  const kept = parseReport(f.reports.get("s_abc123")!);
  deepStrictEqual([kept.state, kept.matches, kept.filesRead, kept.page.query], ["done", 1, 3, "Basket"]);
  deepStrictEqual(f.changed, ["s_abc123"]);
  equal(f.control.isRunning("ABC001", "s_abc123"), false);
});

test("a stopped run keeps what it saw, and leaves unknown totals unknown", async () => {
  const f = fixture();
  const { finished } = await f.control.start("ABC001", "s_abc123");
  f.release(f.done("stopped"));
  const kept = parseReport(f.reports.get("s_abc123") ?? (await finished, f.reports.get("s_abc123")!));
  deepStrictEqual([kept.state, kept.filesRead, kept.matches], ["stopped", null, 1]);
});

function cli() {
  const f = fixture();
  const opened: OpenPage[] = [];
  const commands = searchCliCommands({
    tabs: f.deps.freshTabs, callerTab: async () => "ABC001",
    async setOpen(_ticket, page, open) {
      if (open && "in" in page) { f.tab.open = [...f.tab.open, page]; opened.push(page); }
      return f.tab.open;
    },
    folder: f.deps.folder, control: f.control, stop: (id) => f.deps.runs.stop(id), newId: () => "s_new111",
  });
  const built = defineCli({ name: "duet", summary: "test", usageErrorExitCode: 2, commands });
  return { f, opened, run: (args: string[], context: Parameters<typeof built.run>[1]) => built.run(args, context) };
}

test("search open checks every folder and the pattern before it writes", async () => {
  const c = cli();
  const bad = await c.run(["search", "open", "@ABC001", "@Nowhere", "--query", "x"], { threadId: "thr_a" });
  equal(bad.exitCode, 1);
  const badRegex = await c.run(["search", "open", "@ABC001", "--query", "(", "--regex"], { threadId: "thr_a" });
  match(badRegex.stderr ?? "", /pattern/);
  deepStrictEqual(c.opened, []);
  const made = await c.run(["search", "open", "@ABC001", "--query", "Корзина", "--exclude", ".git,node_modules", "--exclude", "*.mp4",
    "--include", "*.{ts,tsx}", "--json"], { threadId: "thr_a" });
  deepStrictEqual(JSON.parse(made.stdout!).page.exclude, [".git", "node_modules", "*.mp4"]);
  deepStrictEqual(JSON.parse(made.stdout!).page.include, ["*.{ts,tsx}"]);
});

test("search edit changes only what it is given; an empty mask clears, nothing to change is an error", async () => {
  const c = cli();
  await c.run(["search", "edit", "s_abc123", "--include", "*.md"], { threadId: "thr_a" });
  const changed = await c.run(["search", "edit", "s_abc123", "--regex", "on", "--json"], { threadId: "thr_a" });
  const page = JSON.parse(changed.stdout!).page as SearchPage;
  deepStrictEqual([page.regex, page.include, page.query], [true, ["*.md"], "Basket"]);
  const cleared = await c.run(["search", "edit", "s_abc123", "--include=", "--json"], { threadId: "thr_a" });
  deepStrictEqual(JSON.parse(cleared.stdout!).page.include, []);
  const none = await c.run(["search", "edit", "s_abc123"], { threadId: "thr_a" });
  match(none.stderr ?? "", /Nothing to change/);
});

test("search run prints what it found and where it is kept; aborting stops this run", async () => {
  const c = cli();
  const pending = c.run(["search", "run", "s_abc123"], { threadId: "thr_a" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  c.f.release(c.f.done());
  const result = await pending;
  match(result.stdout ?? "", /1 matches in 1 files, 3 files read · complete[\s\S]*@ABC001\/a\.md\n  2: Basket[\s\S]*Kept in @ABC001\/searches\/s_abc123\.md/);
  const controller = new AbortController();
  const running = c.run(["search", "run", "s_abc123"], { threadId: "thr_a", signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  c.f.release(c.f.done("stopped"));
  await running;
  deepStrictEqual(c.f.stopped, ["run_1"]);
});
