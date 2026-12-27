// A temporary Duet data folder for the module tests.

import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const KEY = "a".repeat(64);
export const GATHER_LINE =
  "// deno run --allow-env --allow-run=bb,uv --allow-net=127.0.0.1 --allow-read --allow-write=/tmp,/private/tmp gather.ts <code>... --root <dir> [--limit N]";

/** A Duet data folder with one agent environment and one module in the store. */
export async function duetFixture(agent = "Редактор") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "duet-modules-")));
  const duetData = join(root, "DuetData");
  const environment = join(duetData, "agents", agent);
  const workspace = join(duetData, "workspaces", "bb", "ABC", "ABC007", agent);
  const module = join(duetData, "modules", KEY, "notes");
  const scripts = join(module, "scripts");
  await mkdir(join(environment, ".duet"), { recursive: true });
  await mkdir(join(workspace, ".duet"), { recursive: true });
  await mkdir(join(scripts, "game"), { recursive: true });
  await mkdir(join(module, "references"), { recursive: true });
  const index = JSON.stringify({ modules: { "notes": KEY } });
  await writeFile(join(environment, ".duet", "modules.json"), index);
  await writeFile(join(workspace, ".duet", "modules.json"), index);
  await writeFile(join(module, "SKILL.md"), "---\nname: notes\n---\n\n# Notes\n");
  await writeFile(
    join(scripts, "build.py"),
    '#!/usr/bin/env -S uv run --script\n# /// script\n# requires-python = ">=3.11"\n# dependencies = []\n# ///\n' +
      '"""Build the index of a folder.\n\nMore."""\nfrom scripts.helper import greet\nprint(greet())\n',
  );
  await writeFile(join(scripts, "helper.py"), '"""Shared helpers."""\ndef greet():\n    return "hi"\n');
  await writeFile(join(scripts, "probe.py"), '"""Print the run context."""\nimport os, sys\nif __name__ == "__main__":\n    print(os.getcwd())\n');
  await writeFile(join(scripts, "gather.ts"), GATHER_LINE + "\n//\n// Gathers new entries.\nconsole.log(1);\n");
  await writeFile(join(scripts, "page.js"), "(() => 1)();\n");
  await writeFile(join(scripts, "game", "project.godot"), 'config_version=5\n[application]\nconfig/name="ABC007 game"\nconfig/description="A window to watch."\n');
  // Another bundle's module of another name, present in the store but not in the index.
  const other = join(duetData, "modules", "b".repeat(64), "hidden");
  await mkdir(other, { recursive: true });
  await writeFile(join(other, "SKILL.md"), "# Hidden\n");
  return {
    root,
    duetData,
    environment,
    workspace,
    module,
    scripts,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
