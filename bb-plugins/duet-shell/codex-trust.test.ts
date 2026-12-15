import { deepStrictEqual, equal, match, rejects, doesNotMatch } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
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

test("a failed composer request does not block the CLI or poison its queue", async () => {
  const steps: string[] = [];
  const log = { info() {}, warn() { steps.push("warning"); } };
  const prepare = codexTrust(log, async path => {
    steps.push(path);
    await Promise.resolve();
    if (path === "one") throw new Error("configVersionConflict");
    return { status: "trusted" };
  });
  await Promise.all([prepare("one", "best-effort"), prepare("two", "required")]);
  deepStrictEqual(steps, ["one", "warning", "two"]);
});

test("a Codex CLI launch requires trust; denial and errors leave the next request usable", async () => {
  const warnings: string[] = [];
  const prepare = codexTrust({ info() {}, warn(message) { warnings.push(message); } }, async directory => {
    if (directory === "blocked") return { status: "declined" };
    if (directory === "conflict") throw new Error("private config content");
    return { status: "trusted" };
  });
  const blocked = prepare("blocked", "required");
  const conflict = prepare("conflict", "required");
  const next = prepare("allowed", "required");
  await rejects(blocked, /explicitly distrusts/);
  await rejects(conflict, /Cannot confirm Codex trust/);
  await next;
  match(warnings[0], /explicitly distrusts blocked/);
  match(warnings[1], /conflict/);
  doesNotMatch(warnings.join(" "), /private config content/);
});

test("a missing Codex executable is actionable and does not mention the config contents", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "duet-no-cli-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const prepare = codexTrust({ info() {}, warn() {} }, directory =>
    trustCodexDirectory(directory, { cwd: home, env: { ...process.env, PATH: home, CODEX_HOME: home } }));
  await rejects(prepare(home, "required"), /Codex CLI not found on PATH/);
});

test("a linked config and a broken config produce distinct, sanitized refusals", {
  skip: process.env.DUET_TEST_CODEX !== "1" || process.platform === "win32",
}, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "duet-codex-config-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const folder = join(home, "project");
  await mkdir(folder);
  const target = join(home, "config-copy");
  await writeFile(target, "# personal\n");
  await symlink(target, join(home, "config.toml"));
  const warnings: string[] = [];
  const prepare = codexTrust({ info() {}, warn(message) { warnings.push(message); } }, directory =>
    trustCodexDirectory(directory, { cwd: home, temp: home, env: { ...process.env, HOME: home, CODEX_HOME: home } }));
  await rejects(prepare(folder, "required"), /not a regular file/);
  equal(await readFile(target, "utf8"), "# personal\n");
  await writeFile(target, "personal = [invalid input\n");
  await rejects(prepare(folder, "required"), /Codex (exited|rejected|closed)/);
  doesNotMatch(warnings.join(" "), /personal|invalid input/);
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
  await codexTrust({ info() {}, warn() {} }, prepare)(directory, "required");
  match(updated, /# Keep me/);
  equal((await prepare(directory)).status, "trusted");
  equal((await prepare(denied)).status, "declined");
  equal(await readFile(file, "utf8"), updated);
});
