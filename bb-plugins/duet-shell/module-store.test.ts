import { deepStrictEqual, equal, match, rejects } from "node:assert/strict";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { GATHER_LINE, duetFixture, KEY } from "./module-fixture.ts";
import {
  denoPermissions,
  describeCommands,
  isModuleName,
  listCommands,
  locateModule,
  ModuleError,
  planRun,
  readModuleEntry,
  verifyEnvironment,
} from "./module-store.ts";

async function refusal(work: Promise<unknown>, code: string) {
  await rejects(work, (error: unknown) => error instanceof ModuleError && error.code === code);
}

test("module names follow Duet's names: Unicode word characters, dots and dashes, NFC", () => {
  equal(isModuleName("notes"), true);
  equal(isModuleName("архив_1.2"), true);
  equal(isModuleName("Редактор"), true);
  for (const bad of ["", ".", "..", "-x", "a/b", "a\\b", "../x", "notes/SKILL.md", "a b", "й".normalize("NFD")]) {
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

test("a module is found by its exact name in the environment's own index", async () => {
  const f = await duetFixture();
  try {
    const module = await locateModule(f.environment, f.duetData, "notes");
    deepStrictEqual(module, { name: "notes", key: KEY, folder: f.module });
    match(await readModuleEntry(module), /# Notes/);
    await refusal(locateModule(f.environment, f.duetData, "hidden"), "unknown_module");
    await rejects(locateModule(f.environment, f.duetData, "hidden"), /Available: notes\./);
    await refusal(locateModule(f.environment, f.duetData, "Notes-X"), "unknown_module");
    for (const path of ["../hidden", "notes/SKILL.md", join(f.module, "SKILL.md")]) {
      await refusal(locateModule(f.environment, f.duetData, path), "bad_name");
    }
  } finally {
    await f.cleanup();
  }
});

test("a Unicode name is looked up in NFC", async () => {
  const f = await duetFixture();
  try {
    const name = "архив-й";
    const folder = join(f.duetData, "modules", KEY, name);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "SKILL.md"), "# Архив\n");
    await writeFile(join(f.environment, ".duet", "modules.json"), JSON.stringify({ modules: { [name]: KEY } }));
    equal((await locateModule(f.environment, f.duetData, name.normalize("NFD"))).folder, folder);
  } finally {
    await f.cleanup();
  }
});

test("the index and the store refuse symbolic links and malformed entries", async () => {
  const f = await duetFixture();
  try {
    const indexPath = join(f.environment, ".duet", "modules.json");
    await writeFile(indexPath, JSON.stringify({ modules: { "notes": "ABC" } }));
    await refusal(locateModule(f.environment, f.duetData, "notes"), "bad_index");
    await writeFile(indexPath, JSON.stringify({ modules: { "../x": KEY } }));
    await refusal(locateModule(f.environment, f.duetData, "notes"), "bad_index");
    await writeFile(indexPath, "not json");
    await refusal(locateModule(f.environment, f.duetData, "notes"), "bad_index");
    await rm(indexPath);
    await symlink(join(f.workspace, ".duet", "modules.json"), indexPath);
    await refusal(locateModule(f.environment, f.duetData, "notes"), "symlink");
    await rm(indexPath);
    await writeFile(indexPath, JSON.stringify({ modules: { linked: KEY } }));
    await symlink(f.module, join(f.duetData, "modules", KEY, "linked"));
    await refusal(locateModule(f.environment, f.duetData, "linked"), "symlink");
  } finally {
    await f.cleanup();
  }
});

test("commands are runnable scripts and Godot projects, not the helpers they use", async () => {
  const f = await duetFixture();
  try {
    await symlink(join(f.scripts, "build.py"), join(f.scripts, "alias.py"));
    const module = await locateModule(f.environment, f.duetData, "notes");
    const commands = await listCommands(module);
    deepStrictEqual(commands, [
      { script: "build.py", runner: "python", summary: "Build the index of a folder." },
      { script: "game", runner: "godot", summary: "A window to watch." },
      { script: "gather.ts", runner: "deno", summary: "Gathers new entries." },
      { script: "probe.py", runner: "python", summary: "Print the run context." },
    ]);
    const help = await describeCommands(module, commands);
    match(help, /`bb duet run notes gather\.ts -- <code>\.\.\. --root <dir> \[--limit N\]` — Gathers new entries\./);
    match(help, /`bb duet run notes build\.py -- \[args\.\.\.\]`/);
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
    const module = await locateModule(f.environment, f.duetData, "notes");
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
