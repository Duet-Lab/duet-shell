import { deepStrictEqual, equal, match, rejects } from "node:assert/strict";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ADDRESS, GATHER_LINE, duetFixture } from "./module-fixture.ts";
import {
  countLines,
  denoPermissions,
  describeCommands,
  isModuleName,
  listCommands,
  locateModule,
  mapModule,
  ModuleError,
  planRun,
  verifyEnvironment,
  type Locate,
} from "./module-store.ts";

async function refusal(work: Promise<unknown>, code: string) {
  await rejects(work, (error: unknown) => error instanceof ModuleError && error.code === code);
}

test("module names follow Duet's names: Unicode word characters, dots and dashes, NFC", () => {
  equal(isModuleName("writing:notes"), true);
  equal(isModuleName("работа:архив_1.2"), true);
  equal(isModuleName("writing:Редактор"), true);
  for (const bad of ["", "notes", ":notes", "writing:", "a:b:c", "../x:y", "a/b:c", "a:b/c", "a:b c", "a:й".normalize("NFD")]) {
    equal(isModuleName(bad), false, bad);
  }
});

test("environment folders are agent folders or BB workspace folders below Duet's data folder", async () => {
  const f = await duetFixture();
  try {
    const verified = await verifyEnvironment(f.environment, f.duetData);
    equal(verified.environment, f.environment);
    equal((await verifyEnvironment(f.workspace + "/", f.duetData)).environment, f.workspace);
    await refusal(verifyEnvironment(join(f.duetData, "agents"), f.duetData), "not_duet_environment");
    await refusal(verifyEnvironment(join(f.environment, ".duet"), f.duetData), "not_duet_environment");
    await refusal(verifyEnvironment(join(f.duetData, "workspaces", "bb", "ABC", "ABC007"), f.duetData), "not_duet_environment");
    await refusal(verifyEnvironment(join(f.root, "elsewhere", "agents", "X"), f.duetData), "not_duet_environment");
    await refusal(verifyEnvironment(join(f.duetData, "agents", "..", "agents", "Редактор", ".."), f.duetData), "not_duet_environment");
    await refusal(verifyEnvironment(join(f.duetData, "agents", "Missing"), f.duetData), "missing");
  } finally {
    await f.cleanup();
  }
});

test("a symbolic link below Duet's data folder is not followed, but the data folder itself may be one", async () => {
  const f = await duetFixture();
  try {
    await symlink(f.environment, join(f.duetData, "agents", "Alias"));
    await refusal(verifyEnvironment(join(f.duetData, "agents", "Alias"), f.duetData), "symlink");
    const linkedData = join(f.root, "LinkedData");
    await symlink(f.duetData, linkedData);
    const verified = await verifyEnvironment(join(linkedData, "agents", "Редактор"), linkedData);
    equal(verified.environment, f.environment);
    equal((await verifyEnvironment(f.environment, linkedData)).environment, f.environment);
    await refusal(verifyEnvironment(join(linkedData, "agents", "Alias"), linkedData), "symlink");
  } finally {
    await f.cleanup();
  }
});

test("a module is found by its exact name in the environment's own index and read in its source folder", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const module = await locateModule(f.environment, "writing:notes", f.locate);
  deepStrictEqual(module, { name: "writing:notes", address: ADDRESS, folder: f.module, entry: "main.md" });
  deepStrictEqual(f.locate.asked, [[ADDRESS]], "only the address from the index is resolved");
  await refusal(locateModule(f.environment, "writing:hidden", f.locate), "unknown_module");
  await rejects(locateModule(f.environment, "writing:hidden", f.locate), /Available: writing:notes\./);
  await refusal(locateModule(f.environment, "writing:Notes-X", f.locate), "unknown_module");
  for (const path of ["../hidden", "notes/main.md", join(f.module, "main.md"), ADDRESS]) {
    await refusal(locateModule(f.environment, path, f.locate), "bad_name");
  }
  equal(f.locate.asked.length, 1, "refused names never reach Duet");
});

test("a short name is always an error, with only the matching choices from this environment", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const lookup = (name: string) => locateModule(f.environment, name, f.locate);
  await rejects(lookup("notes"), /Expected <bundle>:<module>.*Use "writing:notes"/);
  await rejects(lookup("wrong:notes"), /no module "wrong:notes".*writing:notes/);
  const index = join(f.environment, ".duet", "modules.json");
  await writeFile(index, JSON.stringify({ modules: { "writing:notes": ADDRESS, "other:notes": "@Lab/instructions/other/modules/notes" } }));
  await rejects(lookup("notes"), /Matching modules: other:notes, writing:notes/);
  await rm(index);
  await rejects(lookup("notes"), /No module index.*Redeploy/);
});

test("an index of store keys or short names is outdated, and an address must be its own module's source folder", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const index = join(f.environment, ".duet", "modules.json");
  const lookup = () => locateModule(f.environment, "writing:notes", f.locate);
  const write = (modules: Record<string, unknown>) => writeFile(index, JSON.stringify({ modules }));
  await write({ "writing:notes": "a".repeat(64) });
  await rejects(lookup(), /Outdated module index.*Redeploy/);
  await write({ notes: ADDRESS });
  await rejects(lookup(), /Outdated module index.*Redeploy/);
  for (const address of [
    "@Lab/instructions/other/modules/notes",
    "@Lab/instructions/writing/modules/hidden",
    "@Lab/instructions/writing/modules/notes/references",
    "@Lab/sub/instructions/writing/modules/notes",
    "@../instructions/writing/modules/notes",
    "@/instructions/writing/modules/notes",
    "@Lab/instructions/writing/modules/../modules/notes",
    "Lab/instructions/writing/modules/notes",
    f.module,
    42,
  ]) {
    await write({ "writing:notes": address });
    await rejects(lookup(), (error: unknown) => error instanceof ModuleError && error.code === "bad_index" &&
      /must point to @<Project>\/instructions\/writing\/modules\/notes/.test(error.message), String(address));
  }
  await write({ "../x": ADDRESS });
  await refusal(lookup(), "bad_index");
  await writeFile(index, "not json");
  await refusal(lookup(), "bad_index");
  equal(f.locate.asked.length, 0, "a bad index never reaches Duet");
  await write({ "writing:notes": "@Резюме/instructions/writing/modules/notes" });
  await rejects(lookup(), (error: unknown) => error instanceof ModuleError && error.code === "unknown_head" &&
    /Duet cannot resolve @Резюме\/instructions\/writing\/modules\/notes on this machine \(.+\): Unknown project/.test(error.message));
});

test("Duet's answer must name the asked address and place the folder exactly there inside its project", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const answer = (row: Record<string, unknown>) => async (addresses: readonly string[]) => [
    { address: addresses[0], path: f.module, root: f.project, exists: true, canonical: addresses[0], ...row },
  ] as never;
  const lookup = (locate: Locate) => locateModule(f.environment, "writing:notes", locate);
  await refusal(lookup(async () => []), "invalid_resolution");
  await refusal(lookup(answer({ address: "@Lab/other" })), "invalid_resolution");
  await refusal(lookup(answer({ path: "relative" })), "invalid_resolution");
  await refusal(lookup(answer({ root: "relative" })), "invalid_resolution");
  await refusal(lookup(answer({ path: join(f.root, "elsewhere", "instructions", "writing", "modules", "notes") })), "outside_project");
  await refusal(lookup(answer({ root: f.module })), "outside_project");
  await refusal(lookup(answer({ path: join(f.project, "instructions", "writing", "modules", "hidden") })), "outside_project");
  await rejects(lookup(answer({ exists: false })), /does not exist on this machine \(.+\).*synced/);
  // A real path in place of the linked one is the same folder.
  const real = join(f.root, "CloudStorage", "Lab");
  equal((await lookup(answer({ root: real, path: join(real, "instructions", "writing", "modules", "notes") }))).folder,
    join(real, "instructions", "writing", "modules", "notes"));
});

test("the project folder may be reached through a link, but nothing below it may be one", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  equal((await locateModule(f.environment, "writing:notes", f.locate)).folder, f.module, "linked project root");
  const elsewhere = join(f.root, "Elsewhere");
  await rename(f.module, join(elsewhere + "-notes"));
  await symlink(elsewhere + "-notes", f.module);
  await refusal(locateModule(f.environment, "writing:notes", f.locate), "symlink");
  await rm(f.module);
  await rename(elsewhere + "-notes", f.module);
  const modules = join(f.project, "instructions", "writing", "modules");
  await rename(modules, elsewhere);
  await symlink(elsewhere, modules);
  await refusal(locateModule(f.environment, "writing:notes", f.locate), "symlink");
  await rm(modules);
  await rename(elsewhere, modules);
  const instructions = join(f.project, "instructions");
  await rename(instructions, elsewhere);
  await symlink(elsewhere, instructions);
  await refusal(locateModule(f.environment, "writing:notes", f.locate), "symlink");
});

test("a module has exactly one entry file: main.md or SKILL.md", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const lookup = () => locateModule(f.environment, "writing:notes", f.locate);
  await writeFile(join(f.module, "SKILL.md"), "---\nname: notes\n---\n");
  await refusal(lookup(), "ambiguous_entry");
  await rm(join(f.module, "main.md"));
  equal((await lookup()).entry, "SKILL.md");
  await rm(join(f.module, "SKILL.md"));
  await rejects(lookup(), /neither main\.md nor SKILL\.md/);
  await symlink(join(f.root, "x.md"), join(f.module, "main.md"));
  await refusal(lookup(), "symlink");
});

test("missing source folder and missing script give different recovery advice", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const lookup = () => locateModule(f.environment, "writing:notes", f.locate);
  const module = await lookup();
  await rejects(planRun(module, "typo.py", []), /writing:notes.*typo.py.*build.py/);
  await rm(f.scripts, { recursive: true });
  await rejects(planRun(module, "typo.py", []), /writing:notes.*no scripts/);
  await rm(f.module, { recursive: true });
  await rejects(lookup(), /writing:notes.*does not exist on this machine/);
});

test("a Unicode name is looked up in NFC", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const name = "архив-й";
  const folder = join(f.project, "instructions", "writing", "modules", name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "main.md"), "# Архив\n");
  await writeFile(join(f.environment, ".duet", "modules.json"),
    JSON.stringify({ modules: { ["writing:" + name]: "@Lab/instructions/writing/modules/" + name } }));
  equal((await locateModule(f.environment, "writing:" + name.normalize("NFD"), f.locate)).folder, folder);
});

test("the index itself is never read through a link", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const indexPath = join(f.environment, ".duet", "modules.json");
  await rm(indexPath);
  await symlink(join(f.workspace, ".duet", "modules.json"), indexPath);
  await refusal(locateModule(f.environment, "writing:notes", f.locate), "symlink");
});

test("the map lists the entry, references with lines, and other public files with sizes, never scripts or authors' files", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const put = async (path: string, content: string | Uint8Array) => {
    await mkdir(join(f.module, path, ".."), { recursive: true });
    await writeFile(join(f.module, path), content);
  };
  await put("main.md", "# Notes\n\nLast line without a line feed");
  await put("references/guide.md", "one\ntwo\n");
  await put("references/deep/empty.md", "");
  await put("references/deep/tail.md", "Длинная строка\nбез конца");
  await put("assets/logo.png", new Uint8Array([0x89, 0x50, 0x0a, 0x00, 0x0a]));
  await put("assets/nested/deeper/report.html", "<p>\n</p>\n");
  await put("templates/letter.md", "Dear\n");
  await put("examples/case.md", "x\n");
  await put("LICENSE.txt", "MIT\n");
  for (const hidden of ["tests/test_x.py", "evals/evals.json", "spec/notes.md", "parts/TXT-implementation.md", "references/.DS_Store", ".DS_Store",
    "assets/__pycache__/x.pyc", "assets/node_modules/x/index.js", ".venv/bin/python", "scripts/__pycache__/x.pyc"]) {
    await put(hidden, "hidden\n");
  }
  const module = await locateModule(f.environment, "writing:notes", f.locate);
  const map = await mapModule(module);
  const at = (path: string) => join(f.module, ...path.split("/"));
  deepStrictEqual(map.entry, { path: at("main.md"), bytes: Buffer.byteLength("# Notes\n\nLast line without a line feed"), lines: 3 });
  deepStrictEqual(map.references, [
    { path: at("references/deep/empty.md"), bytes: 0, lines: 0 },
    { path: at("references/deep/tail.md"), bytes: Buffer.byteLength("Длинная строка\nбез конца"), lines: 2 },
    { path: at("references/guide.md"), bytes: 8, lines: 2 },
  ]);
  deepStrictEqual(map.materials, [
    { path: at("LICENSE.txt"), bytes: 4 },
    { path: at("assets/logo.png"), bytes: 5 },
    { path: at("assets/nested/deeper/report.html"), bytes: 9 },
    { path: at("examples/case.md"), bytes: 2 },
    { path: at("templates/letter.md"), bytes: 5 },
  ]);
  await symlink(join(f.root, "secret.txt"), join(f.module, "assets", "nested", "link.txt"));
  await rejects(mapModule(module), (error: unknown) => error instanceof ModuleError && error.code === "symlink" &&
    error.message.includes(at("assets/nested/link.txt")));
});

test("line counts include a last line without a line feed", () => {
  equal(countLines(new Uint8Array()), 0);
  equal(countLines(Buffer.from("\n")), 1);
  equal(countLines(Buffer.from("a")), 1);
  equal(countLines(Buffer.from("a\nb")), 2);
  equal(countLines(Buffer.from("a\nb\n")), 2);
  equal(countLines(Buffer.from("a\r\nb\r\n")), 2);
});

test("commands are runnable scripts and Godot projects, not the helpers they use", async () => {
  const f = await duetFixture();
  try {
    await symlink(join(f.scripts, "build.py"), join(f.scripts, "alias.py"));
    const module = await locateModule(f.environment, "writing:notes", f.locate);
    const commands = await listCommands(module);
    deepStrictEqual(commands, [
      { script: "build.py", runner: "python", summary: "Build the index of a folder." },
      { script: "game", runner: "godot", summary: "A window to watch." },
      { script: "gather.ts", runner: "deno", summary: "Gathers new entries." },
      { script: "probe.py", runner: "python", summary: "Print the run context." },
    ]);
    const help = await describeCommands(module, commands);
    match(help, /`bb duet run writing:notes gather\.ts -- <code>\.\.\. --root <dir> \[--limit N\]` — Gathers new entries\./);
    match(help, /`bb duet run writing:notes build\.py -- \[args\.\.\.\]`/);
    match(help, /game -- \[args\.\.\.\]` \(opens a Godot window/);
    equal(/helper\.py|page\.js|alias\.py/.test(help), false);
  } finally {
    await f.cleanup();
  }
});

test("Deno permissions come only from the script's first line and only as --allow-* or --deny-*", () => {
  deepStrictEqual(denoPermissions(GATHER_LINE, "gather.ts"), [
    "--allow-env",
    "--allow-run=bb,uv",
    "--allow-net=127.0.0.1",
    "--allow-read",
    "--allow-write=/tmp,/private/tmp",
  ]);
  deepStrictEqual(denoPermissions("// deno run x.ts", "x.ts"), []);
  for (const line of [
    "// deno run --config=deno.json x.ts",
    "// deno run -A x.ts",
    "// deno run --allow-read --import-map=m.json x.ts",
    "// deno run --allow-read other.ts",
    "import x from 'y';",
  ]) {
    let threw = false;
    try {
      denoPermissions(line, "x.ts");
    } catch (error) {
      threw = error instanceof ModuleError;
    }
    equal(threw, true, line);
  }
});

test("a run plan comes from the file: uv for Python, Deno with declared permissions, Godot for a project", async () => {
  const f = await duetFixture();
  try {
    const module = await locateModule(f.environment, "writing:notes", f.locate);
    deepStrictEqual(await planRun(module, "build.py", ["--root", "a b"]), {
      command: "uv",
      args: ["run", "--no-project", "--script", join(f.scripts, "build.py"), "--root", "a b"],
      env: { PYTHONDONTWRITEBYTECODE: "1", PYTHONPATH: f.module },
    });
    const deno = await planRun(module, "gather.ts", ["--allow-all", "x"]);
    deepStrictEqual(deno.args.slice(0, 4), ["run", "--no-prompt", "--no-config", "--allow-env"]);
    deepStrictEqual(deno.args.slice(-3), [join(f.scripts, "gather.ts"), "--allow-all", "x"]);
    deepStrictEqual(await planRun(module, "game", ["--level", "2"]), {
      command: "godot",
      args: ["--path", join(f.scripts, "game"), "--", "--level", "2"],
      env: {},
    });
    await refusal(planRun(module, "scripts/build.py", []), "bad_script");
    await refusal(planRun(module, "../SKILL.md", []), "bad_script");
    await refusal(planRun(module, "page.js", []), "bad_script");
    await refusal(planRun(module, "missing.py", []), "unknown_script");
    await symlink(join(f.scripts, "build.py"), join(f.scripts, "alias.py"));
    await refusal(planRun(module, "alias.py", []), "symlink");
    await writeFile(join(f.scripts, "bare.ts"), "console.log(1);\n");
    await refusal(planRun(module, "bare.ts", []), "no_permissions");
  } finally {
    await f.cleanup();
  }
});
