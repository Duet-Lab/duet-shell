// Runs real uv and Deno in a temporary Duet data folder; skips a runner that is not installed.
import { deepStrictEqual, equal, match, rejects } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { experimental_spawnPortableOutputProcess } from "@get-bb/plugin-sdk/host";
import type { RunOutcome, RunRequest } from "./module-contract.ts";
import { loadModule, moduleArguments, runScript } from "./module-host.ts";
import { ANSWER_LIMIT_BYTES } from "./module-runner.ts";
import { runResult } from "./module-tools.ts";
import { duetFixture } from "./module-fixture.ts";
import { DuetError } from "./duet-api.ts";

/** Every entry below `folder` with its size and modification time. */
async function tree(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true });
  return Promise.all(entries.sort().map(async entry => {
    const stats = await lstat(join(folder, entry));
    return `${entry} ${stats.size} ${stats.mtimeMs}`;
  }));
}

const has = (command: string) => spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0;
const thread = { threadId: "thr_test", projectId: "proj_test", environmentId: "env_test" };

function request(environmentPath: string, script: string, args: string[] = []): RunRequest {
  return { environmentPath, name: "writing:notes", script, args, thread };
}

async function run(f: Awaited<ReturnType<typeof duetFixture>>, script: string, args: string[] = [], extra = {}) {
  const answer = await runScript({
    request: request(f.environment, script, args),
    duetDataPath: f.duetData,
    locate: f.locate,
    spawner: experimental_spawnPortableOutputProcess,
    signal: new AbortController().signal,
    ...extra,
  });
  if (!answer.ok) throw new Error(`${answer.code}: ${answer.message}`);
  return answer.value;
}

function exited(outcome: RunOutcome) {
  if (outcome.kind !== "exited") throw new Error(`expected an exit, got ${JSON.stringify(outcome)}`);
  return outcome;
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("load returns the module's map from its source folder, never its text", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  await mkdir(join(f.module, "references"));
  await writeFile(join(f.module, "references", "guide.md"), "a\nb");
  const answer = await loadModule({ environmentPath: f.environment, name: "writing:notes" }, f.duetData, f.locate);
  if (!answer.ok) throw new Error(answer.message);
  deepStrictEqual(answer.value, {
    name: "writing:notes",
    folder: f.module,
    entry: { path: join(f.module, "main.md"), bytes: Buffer.byteLength("---\nname: notes\n---\n\n# Notes\n"), lines: 5 },
    references: [{ path: join(f.module, "references", "guide.md"), bytes: 3, lines: 2 }],
    materials: [],
    commands: answer.value.commands,
  });
  match(answer.value.commands, /bb duet run writing:notes build\.py/);
  equal(JSON.stringify(answer.value).includes("# Notes"), false);
  const refused = await loadModule({ environmentPath: f.environment, name: "writing:hidden" }, f.duetData, f.locate);
  deepStrictEqual(refused.ok ? null : refused.code, "unknown_module");
  const outside = await loadModule({ environmentPath: f.root, name: "writing:notes" }, f.duetData, f.locate);
  deepStrictEqual(outside.ok ? null : outside.code, "not_duet_environment");
  const unreachable = await loadModule({ environmentPath: f.environment, name: "writing:notes" }, f.duetData,
    async () => { throw new DuetError("Duet is unreachable: connect ECONNREFUSED", null); });
  deepStrictEqual(unreachable.ok ? null : [unreachable.code, unreachable.message],
    ["resolve_failed", "Duet is unreachable: connect ECONNREFUSED"]);
});

test("a map larger than one host answer is a clear refusal", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  // Long names make the map large with few files. Every entry carries at least the
  // folder's and the file's name, so the map passes the limit wherever the
  // temporary folder is: Linux's /tmp is much shorter than macOS's.
  const long = "x".repeat(240);
  const assets = join(f.module, "assets", long);
  await mkdir(assets, { recursive: true });
  const count = Math.ceil(ANSWER_LIMIT_BYTES / (2 * long.length)) + 1;
  for (let start = 0; start < count; start += 500) {
    const batch = Math.min(500, count - start);
    await Promise.all(Array.from({ length: batch }, (_, i) => writeFile(join(assets, `${long}-${start + i}.txt`), "")));
  }
  const answer = await loadModule({ environmentPath: f.environment, name: "writing:notes" }, f.duetData, f.locate);
  deepStrictEqual(answer.ok ? null : answer.code, "too_large");
  if (!answer.ok) match(answer.message, new RegExp(`${count + 1} files.*larger than one BB host answer carries`));
});

test("loading and running read the source folder and write nothing into it", { skip: !has("uv") }, async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const before = await tree(f.module);
  const loaded = await loadModule({ environmentPath: f.workspace, name: "writing:notes" }, f.duetData, f.locate);
  equal(loaded.ok, true);
  equal(exited(await run(f, "build.py")).stdout.trim(), "hi");
  if (has("deno")) equal(exited(await run(f, "gather.ts")).stdout.trim(), "1");
  deepStrictEqual(await tree(f.module), before);
});

test("run rejects short names before path resolution or script execution", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  const result = await runScript({
    request: { ...request(f.environment, "build.py", ["@X"]), name: "notes" },
    duetDataPath: f.duetData,
    locate: async () => { throw new Error("must not resolve anything"); },
    spawner: () => { throw new Error("must not spawn"); },
    signal: new AbortController().signal,
  });
  if (result.ok) throw new Error("short name accepted");
  equal(result.code, "bad_name");
  match(result.message, /Use "writing:notes"/);
});

test("Python runs with uv as a script, imports from the module root, and gets argv intact", { skip: !has("uv") }, async () => {
  const f = await duetFixture();
  try {
    await writeFile(
      join(f.scripts, "probe.py"),
      [
        '"""Print the run context."""',
        "import json, os, sys",
        "from scripts.helper import greet",
        'if __name__ == "__main__":',
        "    print(json.dumps({'greet': greet(), 'cwd': os.getcwd(), 'argv': sys.argv[1:],",
        "        'bytecode': os.environ.get('PYTHONDONTWRITEBYTECODE'), 'thread': os.environ.get('BB_THREAD_ID'),",
        "        'environment': os.environ.get('BB_ENVIRONMENT_ID'), 'project': os.environ.get('BB_PROJECT_ID')}))",
        "    sys.exit(int(sys.argv[-1]) if sys.argv[-1].isdigit() else 0)",
      ].join("\n") + "\n",
    );
    // A project file in a parent folder must not be picked up.
    await writeFile(join(f.duetData, "pyproject.toml"), '[project]\nname = "x"\nversion = "0"\ndependencies = ["nonexistent-package-xyz==9.9.9"]\n');
    const tricky = ["a b", "$(echo no)", "'q'", '"d"', "--flag", "; rm -rf /", "7"];
    const outcome = exited(await run(f, "probe.py", tricky));
    equal(outcome.exitCode, 7, outcome.stderr);
    deepStrictEqual(JSON.parse(outcome.stdout), {
      greet: "hi",
      cwd: f.environment,
      argv: tricky,
      bytecode: "1",
      thread: "thr_test",
      environment: "env_test",
      project: "proj_test",
    });
    equal(exited(await run(f, "build.py")).stdout.trim(), "hi");
  } finally {
    await f.cleanup();
  }
});

test("Deno gets the permissions its first line declares and nothing more", { skip: !has("deno") }, async () => {
  const f = await duetFixture();
  try {
    const secret = join(f.root, "secret.txt");
    await writeFile(secret, "secret");
    await writeFile(
      join(f.scripts, "env.ts"),
      "// deno run --allow-env=BB_THREAD_ID env.ts <file>\n" +
        "console.log(Deno.env.get('BB_THREAD_ID'), Deno.args.join('|'));\n" +
        "try { Deno.readTextFileSync(Deno.args[0]); console.log('read'); } catch (e) { console.log(e.name); Deno.exit(3); }\n",
    );
    const outcome = exited(await run(f, "env.ts", [secret, "--allow-read"]));
    equal(outcome.exitCode, 3, outcome.stderr);
    equal(outcome.stdout.trim(), `thr_test ${secret}|--allow-read\nNotCapable`);
  } finally {
    await f.cleanup();
  }
});

test("a run past its deadline is reported as such and its whole process tree is stopped", { skip: !has("uv") }, async () => {
  const f = await duetFixture();
  try {
    const pidFile = join(f.root, "child.pid");
    await writeFile(
      join(f.scripts, "hang.py"),
      "import subprocess, sys, time\nif __name__ == '__main__':\n" +
        "    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])\n" +
        "    open(sys.argv[1], 'w').write(str(child.pid))\n    print('started', flush=True)\n    time.sleep(600)\n",
    );
    const outcome = await run(f, "hang.py", [pidFile], { deadlineMs: 4_000 });
    equal(outcome.kind, "timed-out");
    if (outcome.kind === "timed-out") match(outcome.stdout, /started/);
    const pid = Number(await readFile(pidFile, "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    equal(alive(pid), false, "the script's child survived");
  } finally {
    await f.cleanup();
  }
});

test("a cancelled run is reported as cancelled, not as the runner's exit", { skip: !has("uv") }, async () => {
  const f = await duetFixture();
  try {
    await writeFile(join(f.scripts, "wait.py"), "import time\nif __name__ == '__main__':\n    print('up', flush=True)\n    time.sleep(600)\n");
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 3_000);
    const outcome = await run(f, "wait.py", [], { signal: controller.signal });
    equal(outcome.kind, "cancelled");
  } finally {
    await f.cleanup();
  }
});

test("alpha paths arrive in one batch; spaces and option boundaries survive, including output paths", async () => {
  const f = await duetFixture();
  try {
    const args = ["@ABC007", "--to=@Project/Папка с пробелом/out.md", "a@b", "find @ABC007", "--id=@@person", "@@scope/lib", f.root];
    let lookups = 0;
    const expanded = await moduleArguments(args, async addresses => {
      lookups++;
      deepStrictEqual(addresses, ["@ABC007", "@Project/Папка с пробелом/out.md"]);
      return addresses.map((address, i) => ({
        address, path: i ? join(f.root, "Папка с пробелом", "out.md") : f.root,
        root: f.root, exists: i === 0, canonical: address,
      }));
    });
    equal(lookups, 1);
    deepStrictEqual(expanded, [f.root, "--to=" + join(f.root, "Папка с пробелом", "out.md"),
      "a@b", "find @ABC007", "--id=@person", "@scope/lib", f.root]);
    await rejects(moduleArguments(["@One"], async () => []), /matching path/);
    await rejects(moduleArguments(["@One"], async () => [
      { address: "@One", path: "relative", root: f.root, exists: false, canonical: "@One" },
    ]), /absolute path/);
  } finally {
    await f.cleanup();
  }
});

test("an unresolved address stops the run before the host spawns anything", async () => {
  const f = await duetFixture();
  try {
    const response = await runScript({
      request: request(f.workspace, "game", ["@Missing/File.md"]),
      duetDataPath: f.duetData,
      locate: async addresses => addresses[0] === "@Missing/File.md"
        ? [{ address: addresses[0], error: "Unknown project", code: "unknown_head" }]
        : f.locate(addresses),
      spawner: () => { throw new Error("must not spawn"); },
      signal: new AbortController().signal,
    });
    equal(response.ok, false);
    if (!response.ok) {
      equal(response.code, "unknown_head");
      match(response.message, /@Missing\/File.md: Unknown project/);
    }
  } finally {
    await f.cleanup();
  }
});

test("the three real missing-executable failures reach the CLI with installation advice", async () => {
  const f = await duetFixture();
  try {
    for (const [script, command, name] of [
      ["game", "godot", "Godot"], ["build.py", "uv", "uv"], ["gather.ts", "deno", "Deno"],
    ]) {
      // The SDK also searches standard install locations even with an empty PATH.
      // Ask the real spawner for each binary in a directory that doesn't exist.
      const spawner: typeof experimental_spawnPortableOutputProcess = options => {
        equal(options.command, command);
        return experimental_spawnPortableOutputProcess({ ...options, command: join(f.root, "absent", options.command) });
      };
      const result = runResult(await run(f, script, [], { spawner }), script);
      equal(result.exitCode, 127);
      match(result.stderr ?? "", new RegExp("Install " + name));
      match(result.stderr ?? "", /https:\/\//);
    }
  } finally {
    await f.cleanup();
  }
});

test("a missing runner is a clear refusal, not an empty success", async () => {
  const f = await duetFixture();
  try {
    const spawner = () => {
      throw Object.assign(new Error("spawn uv ENOENT"), { code: "ENOENT" });
    };
    const outcome = await run(f, "build.py", [], { spawner });
    equal(outcome.kind, "not-started");
    if (outcome.kind === "not-started") match(outcome.message, /`uv` is not installed or not on PATH/);
  } finally {
    await f.cleanup();
  }
});

test("output that would not fit in one host answer keeps its end and says it was cut", async () => {
  const { fitOutcome } = await import("./module-runner.ts");
  const quotes = '"'.repeat(3000);
  const fitted = fitOutcome({ kind: "exited", exitCode: 0, stdout: quotes + "END", stderr: "e", truncated: false }, 4000);
  equal(fitted.kind, "exited");
  if (fitted.kind !== "exited") return;
  equal(fitted.truncated, true);
  equal(fitted.stdout.endsWith("END"), true);
  equal(Buffer.byteLength(JSON.stringify(fitted)) <= 4000, true);
});

test("already-open BB threads resolve modules live after .duet/modules.json removal and alias duet-core:* to common:*", async t => {
  const f = await duetFixture();
  t.after(f.cleanup);
  await rm(join(f.environment, ".duet"), { recursive: true, force: true });

  const commonSave = join(f.project, "instructions", "common", "modules", "save");
  await mkdir(commonSave, { recursive: true });
  await writeFile(join(commonSave, "main.md"), "---\nread_when: !save\n---\nSave point.\n");

  const live = async () =>
    new Map<string, string>([
      ["writing:notes", "@Lab/instructions/writing/modules/notes"],
      ["common:save", "@Lab/instructions/common/modules/save"],
    ]);

  const direct = await loadModule({ environmentPath: f.environment, name: "writing:notes" }, f.duetData, f.locate, live);
  equal(direct.ok, true);
  if (direct.ok) equal(direct.value.folder, f.module);

  const aliased = await loadModule({ environmentPath: f.environment, name: "duet-core:save" }, f.duetData, f.locate, live);
  equal(aliased.ok, true);
  if (aliased.ok) {
    equal(aliased.value.name, "common:save");
    equal(aliased.value.folder, commonSave);
  }
});
