// A temporary Duet data folder and project for the module tests.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PathResult } from "./duet-api.ts";
import type { Locate } from "./module-store.ts";

export const ADDRESS = "@Lab/instructions/writing/modules/notes";
export const GATHER_LINE =
  "// deno run --allow-env --allow-run=bb,uv --allow-net=127.0.0.1 --allow-read --allow-write=/tmp,/private/tmp gather.ts <code>... --root <dir> [--limit N]";

/** What the local Duet answers for `@Lab/...`: a project folder reached through a link, as a synced drive is. */
export function projectLocator(project: string): Locate & { asked: string[][] } {
  const asked: string[][] = [];
  const locate = async (addresses: readonly string[]): Promise<PathResult[]> => {
    asked.push([...addresses]);
    return addresses.map(address => {
      const [head, ...rest] = address.slice(1).split("/");
      if (head !== "Lab") return { address, error: `Unknown project "${head}".`, code: "unknown_head" };
      const path = join(project, ...rest);
      return { address, path, root: project, exists: existsSync(path), canonical: address };
    });
  };
  return Object.assign(locate, { asked });
}

/** A Duet data folder with one agent environment, one workspace environment, and one module in a project. */
export async function duetFixture(agent = "Редактор") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "duet-modules-")));
  const duetData = join(root, "DuetData");
  const environment = join(duetData, "agents", agent);
  const workspace = join(duetData, "workspaces", "bb", "ABC", "ABC007", agent);
  // The project lies in a synced folder that the registered path reaches through a link.
  await mkdir(join(root, "CloudStorage", "Lab"), { recursive: true });
  await symlink(join(root, "CloudStorage"), join(root, "Dropbox"));
  const project = join(root, "Dropbox", "Lab");
  const module = join(project, "instructions", "writing", "modules", "notes");
  const scripts = join(module, "scripts");
  await mkdir(join(environment, ".duet"), { recursive: true });
  await mkdir(join(workspace, ".duet"), { recursive: true });
  await mkdir(join(scripts, "game"), { recursive: true });
  const index = JSON.stringify({ modules: { "writing:notes": ADDRESS } });
  await writeFile(join(environment, ".duet", "modules.json"), index);
  await writeFile(join(workspace, ".duet", "modules.json"), index);
  await writeFile(join(module, "main.md"), "---\nname: notes\n---\n\n# Notes\n");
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
  // Another module of the same bundle, present on disk but not in the index.
  const hidden = join(project, "instructions", "writing", "modules", "hidden");
  await mkdir(hidden, { recursive: true });
  await writeFile(join(hidden, "main.md"), "# Hidden\n");
  return {
    root,
    duetData,
    environment,
    workspace,
    project,
    module,
    scripts,
    locate: projectLocator(project),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
