import { deepStrictEqual, equal, match } from "node:assert/strict";
import test from "node:test";
import { defineCli } from "@get-bb/plugin-sdk";
import type { HostAnswer, LoadedModule, RunOutcome } from "./module-contract.ts";
import { RUN_LIMIT_MS } from "./module-contract.ts";
import { moduleCliCommands, runResult } from "./module-tools.ts";

const ENV_PATH = "/home/u/DuetData/workspaces/bb/ABC/ABC007/Редактор";
const FOLDER = "/Users/u/Dropbox/Lab/instructions/writing/modules/notes";
const loaded: LoadedModule = {
  name: "writing:notes",
  folder: FOLDER,
  entry: { path: FOLDER + "/main.md", bytes: 1234, lines: 56 },
  references: [{ path: FOLDER + "/references/guide.md", bytes: 1, lines: 1 }],
  materials: [{ path: FOLDER + "/assets/nested/logo.png", bytes: 2048 }, { path: FOLDER + "/templates/letter.md", bytes: 10 }],
  commands: "Commands (run with `bb duet run`):\n- `bb duet run writing:notes build.py -- [args...]`",
};

function fixture(answer: HostAnswer<unknown> = { ok: true, value: loaded }) {
  const calls: Array<{ method: string; input: any; options: any }> = [];
  const threads: Record<string, { environmentId: string | null; projectId: string }> = {
    thr_a: { environmentId: "env_a", projectId: "proj_a" },
    thr_none: { environmentId: null, projectId: "proj_a" },
  };
  const sdk = {
    threads: { get: async ({ threadId }: { threadId: string }) => threads[threadId] },
    environments: { get: async () => ({ path: ENV_PATH, hostId: "host_far" }) },
  } as any;
  const host = {
    call: async (method: string, input: unknown, options: unknown) => {
      calls.push({ method, input, options });
      return answer;
    },
  } as any;
  return { sdk, host, calls };
}

function cli(f: ReturnType<typeof fixture>) {
  return defineCli({ name: "duet", summary: "test", usageErrorExitCode: 2, commands: moduleCliCommands(f.sdk, f.host) });
}

test("load-module resolves a name on the thread's machine and prints a compact map, not the module's text", async () => {
  const f = fixture();
  const result = await cli(f).run(["load-module", "writing:notes"], { threadId: "thr_a" });
  equal(result.exitCode, 0);
  equal(f.calls.length, 1);
  equal(f.calls[0].method, "loadModule");
  deepStrictEqual(f.calls[0].input, { environmentPath: ENV_PATH, name: "writing:notes" });
  equal(f.calls[0].options.hostId, "host_far");
  equal(result.stdout, [
    "Module: writing:notes",
    `Folder: ${FOLDER}`,
    `Entry: ${FOLDER}/main.md (1234 bytes, 56 lines)`,
    "Read the whole entry file in order, from its first line to line 56, before acting on it; " +
      "if your reader truncates, continue in chunks. Relative paths in it start in the Folder printed above.",
    "",
    "References (read when the entry file says so):",
    `- ${FOLDER}/references/guide.md (1 byte, 1 line)`,
    "",
    "Files (assets, templates and other materials the entry file names):",
    `- ${FOLDER}/assets/nested/logo.png (2048 bytes)`,
    `- ${FOLDER}/templates/letter.md (10 bytes)`,
    "",
    "Commands (run with `bb duet run`):",
    "- `bb duet run writing:notes build.py -- [args...]`",
    "",
  ].join("\n"));
  const bare = fixture({ ok: true, value: { ...loaded, references: [], materials: [], commands: "" } });
  const short = (await cli(bare).run(["load-module", "writing:notes"], { threadId: "thr_a" })).stdout ?? "";
  equal(short.split("\n").length, 5);
  equal(/References|Files|Commands/.test(short), false);
});

test("load-module reports a host refusal and rejects missing names and environments", async () => {
  const f = fixture({ ok: false, code: "bad_name", message: 'Expected <bundle>:<module>. Use "writing:notes" instead.' });
  const result = await cli(f).run(["load-module", "notes"], { threadId: "thr_a" });
  equal(result.exitCode, 1);
  match(result.stderr ?? "", /Use "writing:notes"/);
  const run = await cli(f).run(["run", "notes", "build.py"], { threadId: "thr_a" });
  equal(run.exitCode, 1);
  match(run.stderr ?? "", /Use "writing:notes"/);
  const missing = await cli(f).run(["load-module"], { threadId: "thr_a" });
  equal(missing.exitCode, 2);
  const none = await cli(f).run(["load-module", "writing:notes"], { threadId: "thr_none" });
  equal(none.exitCode, 1);
  match(none.stderr ?? "", /no environment/);
  const outside = await cli(f).run(["load-module", "writing:notes"], {});
  equal(outside.exitCode, 1);
  match(outside.stderr ?? "", /Run this from a BB thread/);
});

test("bb duet run passes everything after -- to the script and nothing to the runner", async () => {
  const outcome: RunOutcome = { kind: "exited", exitCode: 3, stdout: "out\n", stderr: "err\n", truncated: false };
  const f = fixture({ ok: true, value: outcome });
  const result = await cli(f).run(
    ["run", "writing:notes", "build.py", "--", "--root", "a b", "--", "--allow-all"],
    { threadId: "thr_a", projectId: "proj_a", cwd: "/elsewhere" },
  );
  deepStrictEqual(result, { exitCode: 3, stdout: "out\n", stderr: "err\n" });
  deepStrictEqual(f.calls[0].input, {
    environmentPath: ENV_PATH,
    name: "writing:notes",
    script: "build.py",
    args: ["--root", "a b", "--", "--allow-all"],
    thread: { threadId: "thr_a", projectId: "proj_a", environmentId: "env_a" },
  });
  deepStrictEqual(f.calls[0].options.hostId, "host_far");
  equal(f.calls[0].options.timeoutMs, RUN_LIMIT_MS);
  const usage = await cli(f).run(["run", "writing:notes"], { threadId: "thr_a" });
  equal(usage.exitCode, 2);
});

test("stops, time-outs and failures to start are errors, never a success", () => {
  const base = { stdout: "o", stderr: "e", truncated: false };
  deepStrictEqual(runResult({ kind: "exited", exitCode: 0, ...base }, "s.py"), { exitCode: 0, stdout: "o", stderr: "e" });
  const late = runResult({ kind: "timed-out", ...base }, "s.py");
  equal(late.exitCode, 124);
  match(late.stderr ?? "", /^e\nbb duet run: s\.py ran past the 30-minute limit and was stopped\.\n$/);
  equal(runResult({ kind: "cancelled", ...base }, "s.py").exitCode, 130);
  equal(runResult({ kind: "signaled", signal: "SIGKILL", ...base }, "s.py").exitCode, 128);
  deepStrictEqual(runResult({ kind: "not-started", message: "`uv` is not installed." }, "s.py"), {
    exitCode: 127,
    stderr: "`uv` is not installed.\n",
  });
  match(runResult({ kind: "exited", exitCode: 0, ...base, truncated: true }, "s.py").stderr ?? "", /only its end is shown/);
});
