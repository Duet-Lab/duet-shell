import { deepStrictEqual, equal, match, throws } from "node:assert/strict";
import test from "node:test";
import { defineCli, PluginCliError } from "@get-bb/plugin-sdk";
import { pageCliCommands, parsePage, type PageDeps, type SearchRef } from "./page-cli.ts";
import type { IntentTab, OpenPage } from "./tabs.ts";

function tab(id: string, open: OpenPage[] = [], sectionId: string | null = `sec_${id}`): IntentTab {
  return { id, place: "active", sectionId, name: id, emoji: "", color: null, archived: false, paused: null, page: null, open, errors: [] };
}

function fixture(tabs: IntentTab[] = [tab("ABC001", [{ file: "@ABC001/Plan.md" }]), tab("XYZ002")], failOn?: string) {
  const calls: Array<{ ticket: string; page: OpenPage | SearchRef; open: boolean }> = [];
  const files = new Map([
    ["@ABC001/Report.md", "@ABC001/Report.md"],
    ["@abc001/report.md", "@ABC001/Report.md"],
    ["@ABC001/Plan.md", "@ABC001/Plan.md"],
    ["@ABC001/Notepad.md", "@ABC001/Notepad.md"],
    ["@Lab/work/ABC001_Thing/Notepad.md", "@ABC001/Notepad.md"],
    ["@Lab/work/ABC001_Thing/INDEX.md", "@ABC001/INDEX.md"],
    ["@ABC001/searches/s_abc123.md", "@ABC001/searches/s_abc123.md"],
  ]);
  const deps: PageDeps = {
    tabs: async () => tabs,
    async callerTab(threadId) {
      if (threadId === "thr_classic") {
        throw new PluginCliError("The calling thread does not belong to a Duet Workspace Tab.", { code: "missing_intent" });
      }
      return "ABC001";
    },
    async setOpen(ticket, asked, open) {
      if (failOn && JSON.stringify(asked).includes(failOn)) throw new Error("the drive doesn't answer");
      calls.push({ ticket, page: asked, open });
      const target = tabs.find(({ id }) => id === ticket)!;
      // Like Duet, a search closes by its ID.
      if ("search" in asked && !("in" in asked)) {
        const id = asked.search;
        target.open = target.open.filter((other) => !("search" in other && other.search === id));
        return target.open;
      }
      let page = asked as OpenPage;
      // Like Duet, a file is written under its one address and closed under that and the spelling asked.
      const canonical = "file" in page ? { file: files.get(page.file) ?? page.file } : page;
      if (open) page = canonical;
      const same = (other: OpenPage) => JSON.stringify(other) === JSON.stringify(page) ||
        (!open && JSON.stringify(other) === JSON.stringify(canonical));
      if (open && !target.open.some(same)) target.open = [...target.open, page];
      if (!open) target.open = target.open.filter((other) => !same(other));
      return target.open;
    },
    async closeSearch(ticket, id) {
      const target = tabs.find(({ id: tabId }) => tabId === ticket)!;
      const was = target.open.some((other) => "search" in other && other.search === id);
      target.open = target.open.filter((other) => !("search" in other && other.search === id));
      calls.push({ ticket, page: { search: id }, open: false });
      const pinned = target.open.some((other) => "file" in other && other.file === `@${ticket}/searches/${id}.md`);
      return { open: target.open, deleted: was && !pinned ? [`@${ticket}/searches/${id}.md`] : [] };
    },
    async existing(address) {
      const found = files.get(address);
      if (!found) throw new Error(`${address} is no longer there.`);
      return found;
    },
  };
  const cli = defineCli({ name: "duet", summary: "test", usageErrorExitCode: 2, commands: pageCliCommands(deps) });
  return { cli, calls, tabs };
}

test("a page is an alpha path or a full web address, and nothing else", () => {
  deepStrictEqual(parsePage("@ABC001/Report.md"), { file: "@ABC001/Report.md" });
  deepStrictEqual(parsePage("https://example.com"), { url: "https://example.com/" });
  deepStrictEqual(parsePage(" http://example.com/a?b=1 "), { url: "http://example.com/a?b=1" });
  throws(() => parsePage("thr_abc123"), /thread/);
  throws(() => parsePage("/Users/u/Report.md"), /path on disk/);
  throws(() => parsePage("C:\\Users\\u\\Report.md"), /path on disk/);
  throws(() => parsePage("example.com"), /neither an alpha path nor a web address/);
  throws(() => parsePage("ftp://example.com/"), /not a web page/);
  throws(() => parsePage("https://user:secret@example.com/"), /login/);
});

test("open puts a file into the calling thread's workspace under its one address", async () => {
  const f = fixture();
  const result = await f.cli.run(["page", "open", "@abc001/report.md"], { threadId: "thr_a" });
  equal(result.exitCode, 0);
  deepStrictEqual(f.calls, [{ ticket: "ABC001", page: { file: "@ABC001/Report.md" }, open: true }]);
  equal(result.stdout, "Open in ABC001: @ABC001/Report.md");
});

test("open takes several pages, web addresses among them, and says which were open already", async () => {
  const f = fixture();
  const result = await f.cli.run(["page", "open", "@ABC001/Plan.md", "https://example.com", "@ABC001/Notepad.md"], { threadId: "thr_a" });
  equal(result.exitCode, 0);
  equal(result.stdout, [
    "Open in ABC001: @ABC001/Plan.md",
    "Open in ABC001: https://example.com/",
    "Always open in ABC001: @ABC001/Notepad.md",
  ].join("\n"));
});

test("a file that isn't there opens nothing, not even the pages before it", async () => {
  const f = fixture();
  const result = await f.cli.run(["page", "open", "https://example.com", "@ABC001/Typo.md"], { threadId: "thr_a" });
  equal(result.exitCode, 1);
  match(result.stderr ?? "", /Typo\.md is no longer there/);
  deepStrictEqual(f.calls, []);
});

test("--workspace chooses another workspace; outside a thread it is required", async () => {
  const f = fixture();
  const other = await f.cli.run(["page", "open", "https://example.com", "--workspace", "XYZ002"], {});
  equal(other.stdout, "Open in XYZ002: https://example.com/");
  const missing = await f.cli.run(["page", "list"], {});
  equal(missing.exitCode, 1);
  match(missing.stderr ?? "", /specify --workspace/);
  const unknown = await f.cli.run(["page", "list", "--tab", "QQQ999"], {});
  match(unknown.stderr ?? "", /QQQ999 has no Workspace Tab/);
});

test("a thread of Classic BB has no workspace to open pages in", async () => {
  const f = fixture();
  const result = await f.cli.run(["page", "open", "https://example.com"], { threadId: "thr_classic" });
  equal(result.exitCode, 1);
  match(result.stderr ?? "", /does not belong to a Duet Workspace Tab/);
  deepStrictEqual(f.calls, []);
});

test("list shows the notepad first, then what is open in its order", async () => {
  const f = fixture([tab("ABC001", [{ file: "@ABC001/Plan.md" }, { url: "https://example.com/" }])]);
  const text = await f.cli.run(["page", "list"], { threadId: "thr_a" });
  equal(text.stdout, ["Open in ABC001:", "@ABC001/Notepad.md  (always open)", "@ABC001/Plan.md", "https://example.com/",
    "Threads and built-in web pages are not listed."].join("\n"));
  const json = await f.cli.run(["page", "list", "--json"], { threadId: "thr_a" });
  deepStrictEqual(JSON.parse(json.stdout!), {
    workspace: "ABC001",
    pages: [{ file: "@ABC001/Notepad.md" }, { file: "@ABC001/Plan.md" }, { url: "https://example.com/" }],
  });
});

test("close removes a page without asking whether the file is there, and keeps the notepad", async () => {
  const f = fixture([tab("ABC001", [{ file: "@ABC001/Gone.md" }, { url: "https://example.com/" }])]);
  const result = await f.cli.run(["page", "close", "@ABC001/Gone.md", "https://example.com", "https://other.org"], { threadId: "thr_a" });
  equal(result.stdout, [
    "Not open in ABC001: @ABC001/Gone.md",
    "Not open in ABC001: https://example.com/",
    "Not open in ABC001: https://other.org/",
  ].join("\n"));
  const notepad = await f.cli.run(["page", "close", "@ABC001/notepad.md"], { threadId: "thr_a" });
  equal(notepad.exitCode, 1);
  match(notepad.stderr ?? "", /always open/);
});

test("checks every argument before the first write, as Duet would", async () => {
  const f = fixture();
  const long = `https://example.com/${"a".repeat(4100)}`;
  for (const argv of [
    ["page", "open", "https://example.com", long],
    ["page", "close", "https://example.net", "@ABC001/../f"],
    ["page", "open", "https://example.com", "@/f"],
  ]) {
    const result = await f.cli.run(argv, { threadId: "thr_a" });
    equal(result.exitCode, 1, argv.join(" "));
  }
  deepStrictEqual(f.calls, []);
  match((await f.cli.run(["page", "open", long], { threadId: "thr_a" })).stderr ?? "", /at most 4096/);
  // An old long address can still be closed.
  equal((await f.cli.run(["page", "close", long], { threadId: "thr_a" })).exitCode, 0);
});

test("a failure on the way says what was done before it", async () => {
  const f = fixture(undefined, "broken");
  const result = await f.cli.run(["page", "open", "https://example.com", "https://broken.org", "https://later.org"], { threadId: "thr_a" });
  equal(result.exitCode, 1);
  match(result.stderr ?? "", /Open in ABC001: https:\/\/example\.com\/\nStopped at https:\/\/broken\.org\/: the drive doesn't answer/);
  deepStrictEqual(f.calls.map(({ page }) => page), [{ url: "https://example.com/" }]);
});

test("a web page saved under another spelling is the one opened and closed", async () => {
  const kept = [{ url: "https://example.com" }, { url: "https://other.org/path", scroll: 3 }];
  const f = fixture([tab("ABC001", [...kept])]);
  await f.cli.run(["page", "open", "https://example.com/"], { threadId: "thr_a" });
  await f.cli.run(["page", "close", "https://other.org/path"], { threadId: "thr_a" });
  deepStrictEqual(f.calls.map(({ page }) => page), kept);
  deepStrictEqual(f.tabs[0].open, [{ url: "https://example.com" }]);
});

test("a tab that can't be shown, or whose list is unknown, takes no pages", async () => {
  const f = fixture([
    tab("ABC001", [], null),
    { ...tab("XYZ002"), errors: ["/x/XYZ002/bb-open-pages.yaml: not valid YAML"] },
  ]);
  match((await f.cli.run(["page", "open", "https://example.com", "--workspace", "ABC001"], {})).stderr ?? "", /can't open/);
  match((await f.cli.run(["page", "list", "--workspace", "XYZ002"], {})).stderr ?? "", /What is open in XYZ002 is unknown/);
  deepStrictEqual(f.calls, []);
});

test("list shows search pages after the files and web pages, and close takes a search by its ID", async () => {
  const search = {
    search: "s_abc123", in: ["@ABC001", "@Lab/notes"], query: "Корзина", regex: true, case: false, word: false,
    include: ["*.md"], exclude: [],
  };
  const f = fixture([tab("ABC001", [search, { url: "https://example.com/" }])]);
  const text = await f.cli.run(["page", "list"], { threadId: "thr_a" });
  match(text.stdout ?? "", /https:\/\/example\.com\/\nsearch s_abc123 "Корзина" in @ABC001, @Lab\/notes · regex · include \*\.md · results @ABC001\/searches\/s_abc123\.md\n/);
  const json = await f.cli.run(["page", "list", "--json"], { threadId: "thr_a" });
  deepStrictEqual(JSON.parse(json.stdout!).pages,
    [{ file: "@ABC001/Notepad.md" }, { url: "https://example.com/" }, { ...search, results: "@ABC001/searches/s_abc123.md" }]);
  const mixed = await f.cli.run(["page", "close", "@ABC001/searches/s_abc123.md", "s_abc123"], { threadId: "thr_a" });
  match(mixed.stderr ?? "", /also unpins its report/);
  deepStrictEqual(f.calls, [], "refused before any write");
  const closed = await f.cli.run(["page", "close", "s_abc123", "https://example.com"], { threadId: "thr_a" });
  equal(closed.stdout, "Not open in ABC001: search s_abc123 · deleted @ABC001/searches/s_abc123.md\nNot open in ABC001: https://example.com/");
  deepStrictEqual(f.calls[0], { ticket: "ABC001", page: { search: "s_abc123" }, open: false });
  const refused = await f.cli.run(["page", "open", "s_abc123"], { threadId: "thr_a" });
  match(refused.stderr ?? "", /bb duet search open/);
});

test("round 02: a line break or a control character stops the command before any write", async () => {
  const f = fixture([tab("ABC001", [{ url: "https://example.com/" }])]);
  const result = await f.cli.run(["page", "close", "https://example.com", "@ABC001/a\nb.md"], { threadId: "thr_a" });
  equal(result.exitCode, 1);
  match(result.stderr ?? "", /one line of text/);
  deepStrictEqual(f.calls, []);
});

test("round 02: the notepad is recognized however its path is spelled", async () => {
  const f = fixture();
  const result = await f.cli.run(["page", "close", "@ABC001//Notepad.md/"], { threadId: "thr_a" });
  equal(result.exitCode, 1);
  match(result.stderr ?? "", /always open/);
  deepStrictEqual(parsePage("@ABC001//03_Step\\\\Report.md/"), { file: "@ABC001/03_Step/Report.md" });
});

test("round 02: two names that differ in case are two files", async () => {
  const f = fixture([tab("ABC001", [{ file: "@ABC001/A.md" }, { file: "@ABC001/a.md" }])]);
  const result = await f.cli.run(["page", "close", "@ABC001/a.md"], { threadId: "thr_a" });
  equal(result.stdout, "Not open in ABC001: @ABC001/a.md");
  deepStrictEqual(f.tabs[0].open, [{ file: "@ABC001/A.md" }]);
});

test("round 02: closing a web address closes every spelling it was saved with, and list shows it once", async () => {
  const f = fixture([tab("ABC001", [{ url: "https://example.com" }, { url: "https://example.com/", scroll: 4 }])]);
  const listed = await f.cli.run(["page", "list", "--json"], { threadId: "thr_a" });
  deepStrictEqual(JSON.parse(listed.stdout!).pages, [{ file: "@ABC001/Notepad.md" }, { url: "https://example.com" }]);
  const result = await f.cli.run(["page", "close", "https://example.com/"], { threadId: "thr_a" });
  equal(result.stdout, "Not open in ABC001: https://example.com/");
  deepStrictEqual(f.tabs[0].open, []);
});

test("round 02: an empty list with any error is unknown, whatever the error says", async () => {
  const f = fixture([{ ...tab("ABC001"), errors: ["couldn't read the ticket list: the drive stalled"] }]);
  const result = await f.cli.run(["page", "list"], { threadId: "thr_a" });
  equal(result.exitCode, 1);
  match(result.stderr ?? "", /What is open in ABC001 is unknown: couldn't read the ticket list/);
});

test("round 03: the notepad under a long address is refused before anything closes", async () => {
  const f = fixture([tab("ABC001", [{ url: "https://example.com/" }])]);
  const result = await f.cli.run(["page", "close", "https://example.com", "@Lab/work/ABC001_Thing/Notepad.md"], { threadId: "thr_a" });
  equal(result.exitCode, 1);
  match(result.stderr ?? "", /@ABC001\/Notepad\.md is always open/);
  deepStrictEqual(f.calls, []);
});

test("round 03: a page kept under an older spelling closes when given in that spelling", async () => {
  const f = fixture([tab("ABC001", [{ file: "@Lab/work/ABC001_Thing/INDEX.md" }])]);
  const result = await f.cli.run(["page", "close", "@Lab/work/ABC001_Thing/INDEX.md"], { threadId: "thr_a" });
  equal(result.stdout, "Not open in ABC001: @ABC001/INDEX.md");
  deepStrictEqual(f.calls.map(({ page }) => page), [{ file: "@Lab/work/ABC001_Thing/INDEX.md" }]);
  deepStrictEqual(f.tabs[0].open, []);
});
