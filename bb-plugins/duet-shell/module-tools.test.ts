import { deepStrictEqual, equal, match } from "node:assert/strict";
import test from "node:test";
import { defineCli } from "@get-bb/plugin-sdk";
import type { HostAnswer, LoadedModule, RunOutcome } from "./module-contract.ts";
import { RUN_LIMIT_MS } from "./module-contract.ts";
import {
  LOAD_MODULE_TOOL,
  looksLikeDuetEnvironment,
  moduleCliCommands,
  registerModuleTool,
  runResult,
} from "./module-tools.ts";

const ENV_PATH = "/home/u/DuetData/workspaces/bb/ABC/ABC007/Редактор";
const loaded: LoadedModule = {
  name: "notes",
  folder: "/home/u/DuetData/modules/" + "a".repeat(64) + "/notes",
  text: "# Notes\n",
  commands: "Commands (run with `bb duet run`):\n- `bb duet run notes build.py -- [args...]`",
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

test("the tool is offered only in environments shaped like Duet agent folders", () => {
  equal(looksLikeDuetEnvironment(ENV_PATH), true);
  equal(looksLikeDuetEnvironment("/home/u/DuetData/agents/Редактор"), true);
  equal(looksLikeDuetEnvironment("C:\\Users\\u\\DuetData\\agents\\Editor"), true);
  equal(looksLikeDuetEnvironment("/home/u/code/app"), false);
  equal(looksLikeDuetEnvironment(null), false);
});

test("load_module reads from the calling thread's environment on its machine, by name only", async () => {
  const f = fixture();
  let tool: any;
  let configure: any;
  registerModuleTool(
    {
      sdk: f.sdk,
      agents: { registerTool: (t: unknown) => (tool = t), configure: (c: unknown) => (configure = c) },
    } as any,
    f.host,
  );
  equal(tool.name, LOAD_MODULE_TOOL);
  deepStrictEqual(tool.parameters.required, ["name"]);
  deepStrictEqual(configure({ environment: { path: ENV_PATH } }), { tools: [LOAD_MODULE_TOOL], skills: [] });
  deepStrictEqual(configure({ environment: { path: "/tmp/x" } }), { tools: [], skills: [] });

  const signal = new AbortController().signal;
  const text = await tool.execute({ name: "notes" }, { threadId: "thr_a", projectId: "proj_a", signal });
  deepStrictEqual(f.calls, [
    { method: "loadModule", input: { environmentPath: ENV_PATH, name: "notes" }, options: { hostId: "host_far", signal } },
  ]);
  match(text, /^Module: notes\nFolder: \/home\/u\/DuetData\/modules\/a{64}\/notes\n/);
  match(text, /bb duet run notes build\.py/);
  match(text, /---\n\n# Notes\n$/);

  const missing = await tool.execute({}, { threadId: "thr_a", projectId: "proj_a", signal });
  equal(missing.isError, true);
  const none = await tool.execute({ name: "notes" }, { threadId: "thr_none", projectId: "proj_a", signal });
  equal(none.isError, true);
  match(none.content[0].text, /no environment/);
});

test("a host refusal reaches the agent as an error with its message", async () => {
  const f = fixture({ ok: false, code: "unknown_module", message: 'This environment has no module "x".' });
  let tool: any;
  registerModuleTool({ sdk: f.sdk, agents: { registerTool: (t: unknown) => (tool = t), configure() {} } } as any, f.host);
  const result = await tool.execute({ name: "x" }, { threadId: "thr_a", projectId: "proj_a", signal: new AbortController().signal });
  deepStrictEqual(result, { content: [{ type: "text", text: 'This environment has no module "x".' }], isError: true });
});

test("bb duet load-module prints the same text and needs a calling thread", async () => {
  const f = fixture();
  const result = await cli(f).run(["load-module", "notes"], { threadId: "thr_a" });
  equal(result.exitCode, 0);
  match(result.stdout ?? "", /^Module: notes\n/);
  const outside = await cli(f).run(["load-module", "notes"], {});
  equal(outside.exitCode, 1);
  match(outside.stderr ?? "", /Run this from a BB thread/);
});

test("bb duet run passes everything after -- to the script and nothing to the runner", async () => {
  const outcome: RunOutcome = { kind: "exited", exitCode: 3, stdout: "out\n", stderr: "err\n", truncated: false };
  const f = fixture({ ok: true, value: outcome });
  const result = await cli(f).run(
    ["run", "notes", "build.py", "--", "--root", "a b", "--", "--allow-all"],
    { threadId: "thr_a", projectId: "proj_a", cwd: "/elsewhere" },
  );
  deepStrictEqual(result, { exitCode: 3, stdout: "out\n", stderr: "err\n" });
  deepStrictEqual(f.calls[0].input, {
    environmentPath: ENV_PATH,
    name: "notes",
    script: "build.py",
    args: ["--root", "a b", "--", "--allow-all"],
    thread: { threadId: "thr_a", projectId: "proj_a", environmentId: "env_a" },
  });
  deepStrictEqual(f.calls[0].options.hostId, "host_far");
  equal(f.calls[0].options.timeoutMs, RUN_LIMIT_MS);
  const usage = await cli(f).run(["run", "notes"], { threadId: "thr_a" });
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
