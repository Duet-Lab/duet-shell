import assert from "node:assert/strict";
import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  compileQuery, MAX_LINE_BYTES, maskTest, matchLine, searchRoots, type SearchEvent, type SearchQuery,
} from "./search-engine.ts";
import { splitMasks } from "./search-pattern.ts";

const plain: SearchQuery = { query: "", regex: false, case: false, word: false, include: [], exclude: [] };

function pattern(query: Partial<SearchQuery>): RegExp {
  const compiled = compileQuery({ ...plain, ...query });
  assert.ok("pattern" in compiled, JSON.stringify(compiled));
  return compiled.pattern;
}

test("a phrase is literal text unless regex is on", () => {
  assert.equal(matchLine(pattern({ query: "a.b" }), "axb a.b", 1)?.ranges.length, 1);
  assert.equal(matchLine(pattern({ query: "a.b", regex: true }), "axb a.b", 1)?.ranges.length, 2);
  assert.equal(matchLine(pattern({ query: "Tab", case: true }), "tab", 1), null);
});

test("a whole word is a word in any script", () => {
  const word = pattern({ query: "Корзина", word: true });
  assert.ok(matchLine(word, "в «Корзина» лежит", 1));
  assert.equal(matchLine(word, "Корзинами", 1), null);
  assert.equal(matchLine(word, "ПодКорзина", 1), null);
});

test("a pattern that isn't one, or matches nothing at all, is refused with the reason", () => {
  assert.ok("error" in compileQuery({ ...plain, query: "(", regex: true }));
  assert.ok("error" in compileQuery({ ...plain, query: "x*", regex: true }));
  assert.ok("error" in compileQuery(plain));
});

test("every match on a line counts, beyond the highlights and the preview", () => {
  const many = matchLine(pattern({ query: "a" }), "a".repeat(51), 1)!;
  assert.equal(many.count, 51);
  const apart = matchLine(pattern({ query: "x" }), `x${" ".repeat(400)}x`, 1)!;
  assert.deepEqual([apart.count, apart.ranges.length], [2, 1]);
});

test("an empty match before an emoji moves on", () => {
  assert.equal(matchLine(pattern({ query: "(?=😀)x?", regex: true }), "😀a😀", 1)?.count, 2);
});

test("a long line is cut around its first match", () => {
  const hit = matchLine(pattern({ query: "needle" }), `${"x".repeat(1000)}needle${"y".repeat(1000)}`, 7)!;
  assert.equal(hit.line, 7);
  const [from, to] = hit.ranges[0]!;
  assert.equal(hit.text.slice(from, to), "needle");
  assert.ok(hit.text.length < 300);
});

test("masks in one line split at commas outside braces", () => {
  assert.deepEqual(splitMasks("*.md, *.{ts,tsx},, *.md ,.git"), ["*.md", "*.{ts,tsx}", ".git"]);
});

test("masks: a name, a path, folders, and alternatives", () => {
  assert.ok(maskTest("*.md")("docs/a.md", "a.md"));
  assert.ok(!maskTest("*.md")("docs/a.mdx", "a.mdx"));
  assert.ok(maskTest("docs/*.md")("docs/a.md", "a.md"));
  assert.ok(!maskTest("docs/*.md")("docs/x/a.md", "a.md"));
  assert.ok(maskTest("docs/**/*.md")("docs/x/y/a.md", "a.md"));
  assert.ok(maskTest("*.{mp4,mov}")("v.MOV", "v.MOV"));
  assert.ok(maskTest("node_modules")("a/node_modules", "node_modules"));
});

async function run(roots: { address: string; path: string }[], query: Partial<SearchQuery>) {
  const events: SearchEvent[] = [];
  const result = await searchRoots(roots, { ...plain, ...query }, (event) => events.push(event), () => false);
  assert.ok(!("error" in result));
  const hits = events.flatMap((event) => event.type === "hits" ? [event.file] : []);
  const skipped = events.flatMap((event) => event.type === "skipped" ? [event.entry] : []);
  return { result, hits, skipped };
}

test("every file it doesn't read is reported with the reason", async () => {
  const root = await mkdtemp(join(tmpdir(), "duet-search-"));
  await mkdir(join(root, "notes"));
  await mkdir(join(root, ".git"));
  await writeFile(join(root, "notes/a.md"), "one\nthe Basket here\nthree\n");
  await writeFile(join(root, "notes/b.txt"), "Basket\r\n");
  await writeFile(join(root, ".git/HEAD"), "Basket");
  await writeFile(join(root, "video.mp4"), Buffer.from([0, 1, 2, 66, 97, 115, 107, 101, 116]));
  await writeFile(join(root, "bb-open-pages.yaml"), 'query: "Basket"\n');
  await writeFile(join(root, "long.log"), `${"x".repeat(2 * MAX_LINE_BYTES)}\nBasket\n`);
  await symlink(join(root, "notes"), join(root, "link"));
  await mkdir(join(root, "searches"));
  await writeFile(join(root, "searches/s_abc123.md"), '---\nformat: "duet-search-results/1"\nquery: "Basket"\n---\n');
  await writeFile(join(root, "searches/mine.md"), "my own Basket notes\n");

  const { result, hits, skipped } = await run([{ address: "@T", path: root }], { query: "basket", exclude: [".git"] });
  assert.deepEqual(hits.map((file) => [file.address, file.lines.map((line) => line.line)]),
    [["@T/notes/a.md", [2]], ["@T/notes/b.txt", [1]], ["@T/searches/mine.md", [1]]]);
  assert.equal(hits[1]!.lines[0]!.text, "Basket", "no carriage return in the preview");
  assert.deepEqual(skipped.map((entry) => [entry.address, entry.reason]).sort(), [
    ["@T/.git", "mask"], ["@T/bb-open-pages.yaml", "settings"], ["@T/link", "link"], ["@T/long.log", "longLine"],
    ["@T/searches/s_abc123.md", "report"], ["@T/video.mp4", "binary"]]);
  assert.ok(skipped.find((entry) => entry.reason === "binary")?.size === 9);
  assert.ok(!("error" in result) && result.complete && result.totals.filesWithMatches === 3);
});

test("a place reached twice, or inside another, is searched once; a missing one is reported", async () => {
  const root = await mkdtemp(join(tmpdir(), "duet-search-"));
  await mkdir(join(root, "inner"));
  await writeFile(join(root, "inner/a.md"), "hit\n");
  const { hits, skipped } = await run([
    { address: "@T", path: root }, { address: "@T/inner", path: join(root, "inner") }, { address: "@U", path: root },
    { address: "@Gone", path: join(root, "missing") }], { query: "hit" });
  assert.deepEqual(hits.map((file) => file.address), ["@T/inner/a.md"]);
  assert.deepEqual(skipped.map((entry) => [entry.address, entry.reason, entry.folder]), [["@Gone", "unreadable", true]]);
});

test("include masks choose the files; others are listed as left out", async () => {
  const root = await mkdtemp(join(tmpdir(), "duet-search-"));
  await writeFile(join(root, "a.md"), "hit\n");
  await writeFile(join(root, "b.ts"), "hit\n");
  const { hits, skipped } = await run([{ address: "@T", path: root }], { query: "hit", include: ["*.md"] });
  assert.deepEqual(hits.map((file) => file.address), ["@T/a.md"]);
  assert.deepEqual(skipped.map((entry) => [entry.address, entry.reason]), [["@T/b.ts", "mask"]]);
});
