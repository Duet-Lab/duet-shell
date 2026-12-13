import { deepStrictEqual, equal, match, rejects } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { codexTrust, trustAction, trustCodexDirectory } from "./codex-trust.ts";

test("a Windows drive or UNC alias cannot override an explicit denial", () => {
  const deny = { trust_level: "untrusted" };
  equal(trustAction({ "C:/Data/Agent": deny }, "c:\\data\\Agent", true), "declined");
  equal(trustAction({ "//server/share/Agent": deny }, "\\\\?\\UNC\\Server\\Share\\Agent", true), "declined");
  equal(trustAction({ "/data/A": deny }, "/data/B", false), "add");
  equal(trustAction({ "/data/A": { trust_level: "trusted" } }, "/data/A", false), "trusted");
});

test("overlapping trust requests serialize, and a failed write never blocks a launch", async () => {
  const steps: string[] = [];
  const log = { info() {}, warn() { steps.push("warning"); } };
  const prepare = codexTrust(log, async path => {
    steps.push(path);
    await Promise.resolve();
    if (path === "one") throw new Error("configVersionConflict");
    return { status: "trusted" };
  });
  await Promise.all([prepare("one"), prepare("two")]);
  deepStrictEqual(steps, ["one", "warning", "two"]);
});

test("Codex updates only one existing user file, with a private backup and no repeat edits", {
  skip: process.env.DUET_TEST_CODEX !== "1",
}, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "duet-codex-test-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = join(home, "work.space", "Эдитор one");
  const denied = join(home, "other");
  const file = join(home, "config.toml");
  await mkdir(directory, { recursive: true });
  await mkdir(denied);
  const original = '# Keep me\n[projects.' + JSON.stringify(denied) + ']\ntrust_level = "untrusted"\n';
  await writeFile(file, original);
  const options = { cwd: home, temp: home, env: { ...process.env, CODEX_HOME: home, HOME: home, USERPROFILE: home } };
  const prepare = (folder: string) => trustCodexDirectory(folder, options);
  equal((await prepare(denied)).status, "declined");
  equal(await readFile(file, "utf8"), original);
  await rejects(trustCodexDirectory(directory, { ...options, temp: file }));
  equal(await readFile(file, "utf8"), original);
  const added = await prepare(directory);
  equal(added.status, "added");
  equal(await readFile(added.backup!, "utf8"), original);
  if (process.platform !== "win32") equal((await stat(added.backup!)).mode & 0o777, 0o600);
  const updated = await readFile(file, "utf8");
  match(updated, /# Keep me/);
  equal((await prepare(directory)).status, "trusted");
  equal((await prepare(denied)).status, "declined");
  equal(await readFile(file, "utf8"), updated);
});
