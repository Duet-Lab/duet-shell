import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { saveDocument, type WriteFile } from "./document-save.ts";
import { byteRange, mediaOf, pageRoot, readFileView, sha256Of } from "./file-reader.ts";
import { PART_BYTES } from "./file-types.ts";

async function withFolder(run: (folder: string) => Promise<void>) {
  const folder = await mkdtemp(join(tmpdir(), "duet-shell-reader-"));
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
const view = async (path: string, part?: "start" | "end") => readFileView(path, await stat(path), `@Lab/${basename(path)}`, basename(path), part);

test("a text comes with the version of its very bytes", () => withFolder(async (folder) => {
  const path = join(folder, "a.md");
  const bytes = Buffer.from("\ufeffone\r\ntwo\n");
  await writeFile(path, bytes);
  const file = await view(path);
  assert.ok(file.kind === "text");
  assert.equal(file.content, "\ufeffone\r\ntwo\n");
  assert.equal(file.sha256, sha256Of(bytes));
  assert.equal(file.lock, null);
}));

test("text in another encoding comes as bytes, not as spoiled letters", () => withFolder(async (folder) => {
  const path = join(folder, "old.txt");
  await writeFile(path, Buffer.from([0xcf, 0xee, 0xe5, 0xe7, 0xe4]));
  const file = await view(path);
  assert.ok(file.kind === "bytes");
  assert.deepEqual([...Buffer.from(file.base64, "base64")], [0xcf, 0xee, 0xe5, 0xe7, 0xe4]);
}));

test("a long text comes in parts cut between lines", () => withFolder(async (folder) => {
  const path = join(folder, "long.log");
  const line = "2026-01-01 a line of a log\n";
  const count = Math.ceil((11 * 1024 * 1024) / line.length);
  await writeFile(path, line.repeat(count));
  const start = await view(path);
  const end = await view(path, "end");
  assert.ok(start.kind === "bytes" && end.kind === "bytes");
  assert.equal(start.from, 0);
  assert.ok(start.to <= PART_BYTES && start.to % line.length === 0);
  assert.equal(end.to, end.size);
  assert.equal(end.from % line.length, 0);
}));

test("a long text without line breaks still shows a whole part of itself", () => withFolder(async (folder) => {
  const path = join(folder, "minified.json");
  await writeFile(path, "[\n" + "x".repeat(12 * 1024 * 1024) + "\n");
  for (const part of ["start", "end"] as const) {
    const file = await view(path, part);
    assert.ok(file.kind === "bytes");
    assert.ok(Math.abs(file.to - file.from - PART_BYTES) <= 1);
  }
}));

test("a script with a program after its first lines isn't shown as text", () => withFolder(async (folder) => {
  const path = join(folder, "install.sh");
  const program = Buffer.from(Array.from({ length: 200_000 }, (_, i) => (i * 7919) % 256));
  await writeFile(path, Buffer.concat([Buffer.from("# a line of a script\n".repeat(600)), program]));
  assert.equal((await view(path)).kind, "other");
}));

test("what the system protects and what Duet writes itself is locked", { skip: process.platform === "win32" }, () => withFolder(async (folder) => {
  const guarded = join(folder, "guarded.md");
  await writeFile(guarded, "a");
  await chmod(guarded, 0o444);
  assert.equal(((await view(guarded)) as { lock: string }).lock, "protected");
  await writeFile(join(folder, "bb-open-pages.yaml"), "open: []\n");
  assert.equal(((await view(join(folder, "bb-open-pages.yaml"))) as { lock: string }).lock, "duet");
  await mkdir(join(folder, "searches"));
  await writeFile(join(folder, "searches", "s_abc123.md"), "a");
  assert.equal(((await view(join(folder, "searches", "s_abc123.md"))) as { lock: string }).lock, "duet");
}));

test("a save names the version it replaces and never makes folders", () => withFolder(async (folder) => {
  const path = join(folder, "a.md");
  await writeFile(path, "a");
  const asked: Parameters<WriteFile>[0][] = [];
  const write: WriteFile = async (request) => { asked.push(request); return { outcome: "written", sha256: "f".repeat(64) }; };
  const version = sha256Of(Buffer.from("a"));
  assert.deepEqual(await saveDocument(path, "b", version, write), { outcome: "written", sha256: "f".repeat(64) });
  assert.deepEqual(asked, [{ path, rootPath: folder, content: "b", expectedSha256: version, createParents: false }]);
  assert.deepEqual(await saveDocument(path, "b", version, async () => ({ outcome: "conflict", currentSha256: "x" })), { outcome: "conflict" });
  assert.deepEqual(await saveDocument(path, "b", version, async () => ({ outcome: "conflict", currentSha256: null })), { outcome: "gone" });
  await assert.rejects(saveDocument(path, "half \ud83d", version, write), /broken character/);
}));

test("a locked file isn't written even when asked", { skip: process.platform === "win32" }, () => withFolder(async (folder) => {
  const write: WriteFile = async () => assert.fail("It must not be written.");
  const state = join(folder, "tabs.yaml");
  await writeFile(state, "a");
  await assert.rejects(saveDocument(state, "b", "0".repeat(64), write), /Duet keeps/);
  const guarded = join(folder, "a.md");
  await writeFile(guarded, "a");
  await chmod(guarded, 0o444);
  await assert.rejects(saveDocument(guarded, "b", "0".repeat(64), write), /doesn't allow/);
  assert.equal(await readFile(guarded, "utf8"), "a");
}));

test("only what a browser plays goes to a player, and ranges stay inside the file", () => withFolder(async (folder) => {
  const page = join(folder, "page.html");
  await writeFile(page, "<script>alert(1)</script>");
  assert.equal(await mediaOf(page, 25, "page.html"), null);
  assert.equal(await mediaOf(page, 25, "page.mp4"), null);
  assert.deepEqual(byteRange("bytes=0-", 10), { start: 0, end: 9 });
  assert.deepEqual(byteRange("bytes=2-4", 10), { start: 2, end: 4 });
  assert.deepEqual(byteRange("bytes=-3", 10), { start: 7, end: 9 });
  assert.deepEqual(byteRange("bytes=5-100", 10), { start: 5, end: 9 });
  assert.equal(byteRange("bytes=10-", 10), "none");
  assert.equal(byteRange(null, 10), null);
}));

test("a page is shown from its own folder, or from the one above that it names, and never from outside", () => withFolder(async (folder) => {
  const pages = join(folder, "site", "pages");
  await mkdir(pages, { recursive: true });
  const page = join(pages, "index.html");
  await writeFile(page, "<script src=\"./support.js\"></script>");
  assert.equal(await pageRoot(page, folder), pages);
  await writeFile(page, "<link href='../style.css'><style>a{background:url(../pic.png)}</style>");
  assert.equal(await pageRoot(page, folder), join(folder, "site"));
  await writeFile(page, "<img src=\"../../../../secret.png\">");
  assert.equal(await pageRoot(page, folder), folder);
}));
