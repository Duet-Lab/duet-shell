import { deepStrictEqual, equal, match, doesNotMatch } from "node:assert/strict";
import test from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createDuetCli, tabInstructions } from "./duet-spawn.ts";

type Sdk = BbPluginApi["sdk"];
type Spawn = Parameters<Sdk["threads"]["spawn"]>[0];

function fixture(tickets: (string | undefined)[] = ["LABX01", "@LABX02", undefined]) {
  const calls: Spawn[] = [];
  const reads: unknown[] = [];
  const uploads: unknown[] = [];
  const sdk = {
    threads: {
      async get() {
        return { environmentId: "caller-env", projectId: "caller-project" };
      },
      async spawn(args: Spawn) {
        calls.push(args);
        return { id: "created", parentThreadId: args.parentThreadId };
      },
    },
    environments: {
      async listProviders() {
        return [
          { id: "checkout", inputs: null },
          {
            id: "remote",
            inputs: {},
            acceptsEmptyInputs: true,
            machineProviderId: "test",
            machineInputs: {},
          },
        ];
      },
      async get({ environmentId }: { environmentId: string }) {
        equal(environmentId, "caller-env");
        return { hostId: "caller-host" };
      },
    },
    files: {
      async read(args: { path: string }) {
        reads.push(args);
        return args.path.endsWith(".md")
          ? { content: "Line one\nLine two", contentEncoding: "utf8" }
          : { content: "AP8=", contentEncoding: "base64" };
      },
    },
    projects: {
      attachments: {
        async upload(args: unknown) {
          uploads.push(args);
          return { path: "uploaded" };
        },
      },
    },
  };
  const cli = createDuetCli(
    sdk as unknown as Sdk,
    async () =>
      tickets.map((ticket, i) => ({
        ticket,
        sectionId: "section-" + i,
        id: String(i),
        fileName: "intent.yaml",
        emoji: "",
        name: "Name",
        path: null,
        color: null,
      })),
    async () => {
      throw new Error("Unexpected lookup");
    },
  );
  const run = (args: string[], ctx = { threadId: "parent", cwd: "/from" }) =>
    cli.run(["spawn", "--project", "target", "--json", ...args], ctx);
  return { calls, reads, uploads, run };
}

for (const child of [false, true]) {
  for (const [index, tab] of ["LABX01", "LABX02"].entries()) {
    test(`${child ? "child" : "independent"} in ${tab} gets its own focus, not the assignment`, async () => {
      const { calls, run } = fixture();
      const result = await run([
        "--tab",
        tab,
        "--prompt",
        "Review @LAB007",
        ...(child ? ["--parent-self"] : []),
      ]);
      equal(result.exitCode, 0);
      equal(JSON.parse(result.stdout!).id, "created");
      equal(calls.length, 1);
      const [args] = calls;
      equal(args.parentThreadId, child ? "parent" : undefined);
      equal(args.senderThreadId, "parent");
      deepStrictEqual(args.pluginMetadata, { tab });
      equal(args.sectionId, "section-" + index);
      equal(args.projectId, "target");
      deepStrictEqual(args.environment, { type: "project-default" });
      match(tabInstructions(args.pluginMetadata?.tab), new RegExp(tab));
      deepStrictEqual(args.input, [{ type: "text", text: "Review @LAB007", mentions: [] }]);
    });
  }
}

test("rejects missing, ambiguous and conflicting input without spawning", async () => {
  const { calls, run } = fixture(["LABX01", "@LABX01", "LABX02"]);
  for (const args of [
    [],
    ["--tab", "LABX01"],
    ["--tab", "LABX03"],
    ["--tab", "bad"],
    ["--tab", "LABX02", "--parent-self", "--parent-thread", "other"],
    ["--tab", "LABX02", "--tab", "LABX02"],
    ["--tab", "LABX02", "--unknown"],
    ["--tab", "LABX02", "--option", "key"],
    ["--tab", "LABX02", "--prompt-file", "also.md"],
    ["--tab", "LABX02", "--parent-notifications", "off"],
    ["--tab", "LABX02", "--environment", "env", "--machine", "host"],
  ]) {
    const result = await run(["--prompt", "task", ...args]);
    equal(result.exitCode, 1, args.join(" "));
    equal(JSON.parse(result.stdout!).ok, false);
  }
  equal(calls.length, 0);
});

test("preserves the caller's files, execution settings, and explicit parent", async () => {
  const { calls, reads, uploads, run } = fixture();
  const result = await run([
    "--tab",
    "@LABX02",
    "--environment",
    "env-target",
    "--prompt-file",
    "brief.md",
    "--file",
    "/from/spec.bin",
    "--provider",
    "echo",
    "--permission-mode",
    "auto",
    "--model",
    "test",
    "--reasoning-level",
    "high",
    "--option",
    "foo=bar",
    "--option",
    "slow=false",
    "--parent-thread",
    "other",
    "--title",
    "Review",
    "--parent-notifications",
    "stuck",
  ]);
  equal(result.exitCode, 0);
  const [args] = calls;
  deepStrictEqual(args.environment, { type: "reuse", environmentId: "env-target" });
  equal(args.parentThreadId, "other");
  equal(args.parentNotifications, "stuck");
  equal(args.providerId, "echo");
  equal(args.model, "test");
  equal(args.title, "Review");
  equal(args.reasoningLevel, "high");
  equal(args.permissionMode, "auto");
  deepStrictEqual({ ...args.sessionOptions }, { foo: "bar", slow: false });
  deepStrictEqual(
    reads,
    ["/from/brief.md", "/from/spec.bin"].map((path) => ({
      path,
      hostId: "caller-host",
      signal: undefined,
    })),
  );
  deepStrictEqual(uploads, [
    {
      projectId: "target",
      filename: "spec.bin",
      mimeType: undefined,
      clientFile: Buffer.from([0, 255]),
    },
  ]);
  deepStrictEqual(args.input, [
    { type: "text", text: "Line one\nLine two", mentions: [] },
    { type: "localFile", path: "uploaded" },
  ]);
});

test("missing metadata is a startup fact, never a standing override or untrusted instruction", () => {
  for (const value of [undefined, null, {}, 7, "ABC001\nINJECTED", "@ABCX01 INJECTED"]) {
    const instruction = tabInstructions(value);
    match(instruction, /^At the start of this session/);
    doesNotMatch(instruction, /INJECTED/);
  }
  match(tabInstructions(undefined), /no Intent Tab on record/);
  match(tabInstructions("LAB001"), /Intent Tab is LAB001/);
});

test("honors the selected machine and provider without falling back to project defaults", async () => {
  const { calls, run } = fixture();
  const args = ["--tab", "LABX01", "--prompt", "hi"];
  for (const flags of [
    ["--machine", "elsewhere", "--environment-provider", "checkout", "--plan", "--send-at", "30s"],
    ["--environment-provider", "remote", "--machine-inputs", '{"mode":"tiny"}'],
    ["--new-environment", "worktree", "--base-branch", "main"],
    ["--environment", "/workspace"],
  ])
    equal((await run([...args, ...flags])).exitCode, 0);
  deepStrictEqual(
    calls.map((c) => c.environment),
    [
      {
        type: "provider",
        environmentProviderId: "checkout",
        inputs: null,
        machine: { type: "existing", hostId: "elsewhere" },
      },
      {
        type: "provider",
        environmentProviderId: "remote",
        inputs: {},
        machine: { type: "new", machineProviderId: "test", inputs: { mode: "tiny" } },
      },
      {
        type: "host",
        hostId: "caller-host",
        workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "main" } },
      },
      { type: "host", hostId: "caller-host", workspace: { type: "unmanaged", path: "/workspace" } },
    ],
  );
  equal(calls[0].sendAt! > Date.now(), true);
  const first = calls[0].input![0];
  equal(first.type === "text" && first.text, "/plan hi");
  for (const flags of [
    ["--send-at", "0s"],
    ["--machine-inputs", "{}"],
    ["--environment-provider", "remote", "--machine-inputs", "oops"],
    ["--environment-provider", "checkout", "--environment-inputs", "{}"],
  ])
    equal((await run([...args, ...flags])).exitCode, 1);
  equal(calls.length, 4);
});

test("does not invent caller identity or read from the server when context is missing", async () => {
  const { calls, run, reads } = fixture();
  for (const flags of [
    ["--prompt", "hi", "--parent-self"],
    ["--prompt-file", "brief.md"],
    ["--prompt-file", "-"],
    ["--prompt", "hi", "--environment", "/path"],
  ])
    equal((await run(["--tab", "LABX01", ...flags], { threadId: "", cwd: "" })).exitCode, 1);
  equal(calls.length, 0);
  equal(reads.length, 0);
});
