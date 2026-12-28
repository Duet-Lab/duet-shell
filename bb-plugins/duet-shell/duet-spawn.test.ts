import { deepStrictEqual, equal, notEqual, match, doesNotMatch } from "node:assert/strict";
import test from "node:test";
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { ModelCheckError } from "./model-catalog.ts";
import { createDuetCli } from "./duet-spawn.ts";
import type { IntentTab } from "./tabs.ts";

type Sdk = BbPluginApi["sdk"];
type Spawn = Parameters<Sdk["threads"]["spawn"]>[0];

const selection = ["--model", "swift", "--effort", "high"];

function fixture() {
  const calls: Spawn[] = [];
  const reads: unknown[] = [];
  const uploads: unknown[] = [];
  const prepared: unknown[] = [];
  const state = {
    callerSectionId: "section-0" as string | null,
    callerParentId: null as string | null,
    threadsById: new Map<
      string,
      { id: string; sectionId: string | null; parentThreadId: string | null; environmentId: string; projectId: string }
    >([
      [
        "grandparent",
        {
          id: "grandparent",
          sectionId: "section-0",
          parentThreadId: null,
          environmentId: "manual-checkout",
          projectId: "Writer",
        },
      ],
    ]),
    intents: ["LABX01", "LABX02"].map((id, i): IntentTab => ({
      id, sectionId: "section-" + i, place: "active", emoji: "", name: "Name", open: [], color: null,
      archived: false, paused: null, page: null, errors: [],
    })),
    afterPreparation: () => {},
    unconfirmed: false,
    rejected: 0,
    uploadFailed: false,
    incomplete: false,
  };
  const sdk = {
    threads: {
      async get({ threadId }: { threadId: string }) {
        if (threadId === "parent") {
          return {
            id: "parent",
            sectionId: state.callerSectionId,
            parentThreadId: state.callerParentId,
            environmentId: "manual-checkout",
            projectId: "Writer",
          };
        }
        const row = state.threadsById.get(threadId);
        if (!row) throw new Error(`Unknown thread ${threadId}`);
        return row;
      },
      async spawn(request: Spawn) {
        calls.push(request);
        if (state.rejected) throw Object.assign(new Error(`HTTP ${state.rejected}: Invalid option`), { status: state.rejected });
        if (state.unconfirmed) throw new Error("Connection lost");
        return { id: "created", parentThreadId: request.parentThreadId };
      },
    },
    environments: {
      async get({ environmentId }: { environmentId: string }) {
        equal(environmentId, "manual-checkout");
        return { hostId: "caller-host" };
      },
    },
    files: {
      async read(args: { path: string }) {
        reads.push(args);
        if (args.path.endsWith("absent")) throw new Error("File not found");
        return args.path.endsWith(".md")
          ? { content: "Line one\nLine two", contentEncoding: "utf8" }
          : { content: "AP8=", contentEncoding: "base64" };
      },
    },
    projects: {
      async get({ projectId }: { projectId: string }) {
        return { name: projectId };
      },
      attachments: {
        async upload(args: unknown) {
          uploads.push(args);
          if (state.uploadFailed) throw new Error("Bad upload");
          return { path: "uploaded" };
        },
      },
    },
  };
  const cli = createDuetCli(
    sdk as unknown as Sdk,
    async () => ({
      intents: state.intents,
      async prepareAgent(name, tab, providerId, expectedId) {
        equal(providerId, "echo");
        prepared.push({ name, tab, expectedId });
        if (name === "Missing") throw new PluginCliError("No deployed agent", { code: "agent_unavailable" });
        state.afterPreparation();
        return { projectId: name, environmentId: name + "-" + tab };
      },
    }),
    {
      async list() {
        const rows = [{ name: "swift", provider: "echo", model: "echo-2", efforts: ["high"] }];
        if (state.incomplete) throw new ModelCheckError(rows, [{ name: "fast", reason: "timeout" }]);
        return rows;
      },
      async resolve(name, effort) {
        if (name !== "swift" || effort !== "high") throw new PluginCliError("Check bb duet models.", { code: "unsupported_effort" });
        return { providerId: "echo", model: "echo-2", reasoningLevel: effort };
      },
    },
  );
  const run = (args: string[], ctx = { threadId: "parent", cwd: "/from" }) =>
    cli.run(["spawn", "--json", ...args], ctx);
  return { state, cli, run, calls, prepared, reads, uploads };
}

test("discover the model and use the exact requested settings, no project defaults", async () => {
  const { cli, run, calls } = fixture();
  match((await cli.run(["models"], {})).stdout!, /swift\s+high/);
  const listing = await cli.run(["models", "--json"], {});
  deepStrictEqual(JSON.parse(listing.stdout!), [{ name: "swift", provider: "echo", model: "echo-2", efforts: ["high"] }]);
  for (const flags of [[], selection.slice(0, 2), selection.slice(2), ["--model", "swift", "--effort", "max"]]) {
    notEqual((await run([...flags, "Do it"])).exitCode, 0);
  }
  equal(calls.length, 0);
  const result = await run([...selection, "Do it"]);
  equal(result.exitCode, 0);
  equal(JSON.parse(result.stdout!).id, "created");
  equal(calls.length, 1);
  equal(calls[0].model, "echo-2");
  equal(calls[0].providerId, "echo");
  equal(calls[0].reasoningLevel, "high");
});

test("a partial model listing fails visibly without hiding the verified entries", async () => {
  const { cli, state } = fixture();
  state.incomplete = true;
  const plain = await cli.run(["models"], {});
  equal(plain.exitCode, 1);
  match(plain.stdout!, /swift/);
  match(plain.stderr!, /timeout/);
  const json = await cli.run(["models", "--json"], {});
  equal(json.exitCode, 1);
  const body = JSON.parse(json.stdout!);
  equal(body.error.code, "model_check_failed");
  equal(body.models[0].name, "swift");
  equal(body.unchecked[0].name, "fast");
});

for (const child of [false, true]) {
  for (const agent of [undefined, "Editor"]) {
    test(`${child ? "child" : "independent"} with ${agent ?? "inherited agent"} uses the pair, not the caller's checkout`, async () => {
      const { calls, prepared, run } = fixture();
      const result = await run([
        ...selection, ...(agent ? ["--agent", agent] : []),
        ...(child ? ["--child"] : []), "Review @LAB007",
      ]);
      equal(result.exitCode, 0);
      const name = agent ?? "Writer";
      deepStrictEqual(prepared, [{ name, tab: "LABX01", expectedId: agent ? undefined : "Writer" }]);
      const [args] = calls;
      equal(args.parentThreadId, child ? "parent" : undefined);
      equal(args.senderThreadId, "parent");
      deepStrictEqual(args.pluginMetadata, { tab: "LABX01" });
      equal(args.sectionId, "section-0");
      equal(args.projectId, name);
      deepStrictEqual(args.environment, { type: "reuse", environmentId: name + "-LABX01" });
      deepStrictEqual(args.input, [{ type: "text", text: "Review @LAB007", mentions: [] }]);
    });
  }
}

test("nested child threads, side-chats, and forks of children inherit their ancestor's Duet section while detached visible forks do not", async () => {
  const { state, run, calls } = fixture();
  state.callerSectionId = null;
  state.callerParentId = "grandparent";
  equal((await run([...selection, "--child", "Subtask"])).exitCode, 0);
  equal(calls[0].sectionId, "section-0");

  // Side chat (hidden fork of grandparent) inherits grandparent's section.
  state.threadsById.set("sidechat", {
    id: "sidechat",
    sectionId: null,
    parentThreadId: null,
    environmentId: "manual-checkout",
    projectId: "Writer",
    ...({
      sourceThreadId: "grandparent",
      visibility: "hidden",
      originKind: "fork",
      originPluginId: "side-chat",
    } as object),
  });
  const fromSideChat = await run(
    [...selection, "--child", "From side chat"],
    { threadId: "sidechat", cwd: "/from" },
  );
  equal(fromSideChat.exitCode, 0);
  equal(calls[1].sectionId, "section-0");

  // Manually detached visible fork of sectioned grandparent stays in Classic BB and refuses --child.
  state.threadsById.set("detached-fork", {
    id: "detached-fork",
    sectionId: null,
    parentThreadId: null,
    environmentId: "manual-checkout",
    projectId: "Writer",
    ...({
      sourceThreadId: "grandparent",
      visibility: "visible",
      originKind: "fork",
      originPluginId: null,
    } as object),
  });
  const fromDetached = await run(
    [...selection, "--child", "From detached"],
    { threadId: "detached-fork", cwd: "/from" },
  );
  equal(fromDetached.exitCode, 1);
  match(fromDetached.stderr!, /does not belong to a Duet Workspace Tab/);
});

test("switching tabs via --tab or --workspace does not switch agents or carry over the caller's folder", async () => {
  const { run, calls } = fixture();
  equal((await run([...selection, "--tab", "@LABX02", "Hi"])).exitCode, 0);
  deepStrictEqual(calls[0].environment, { type: "reuse", environmentId: "Writer-LABX02" });
  equal(calls[0].sectionId, "section-1");
  deepStrictEqual(calls[0].pluginMetadata, { tab: "LABX02" });
  equal((await run([...selection, "--workspace", "LABX02", "Hi again"])).exitCode, 0);
  deepStrictEqual(calls[1].environment, { type: "reuse", environmentId: "Writer-LABX02" });
  equal(calls[1].sectionId, "section-1");
});

test("rejects malformed, obsolete and contradictory inputs before preparing anything", async () => {
  const { run, calls, prepared } = fixture();
  for (const args of [
    ["--child", "--tab", "LABX01"], ["--parent-self", "--tab", "LABX02"],
    ["--tab", "LABX03"], ["--tab", "bad"], ["--agent", " "],
    ["--tab", "LABX02", "--tab", "LABX02"], ["--unknown"],
    ["--option", "key"], ["--prompt-file", "also.md"], ["--parent-notifications", "off"],
    ["--environment", "e"], ["--project", "p"], ["--machine", "m"],
    ["--provider", "echo"], ["--parent-thread", "other"], ["--new-environment", "worktree"],
    ["--send-at", "invalid"], ["--model", "other"], ["--effort", "high"],
  ]) {
    const result = await run([...selection, "task", ...args]);
    notEqual(result.exitCode, 0, args.join(" "));
    equal(JSON.parse(result.stdout!).ok, false);
  }
  equal(calls.length, 0);
  equal(prepared.length, 0);
});

test("the error explains what to fix; retrying creates exactly one child", async () => {
  const { run, calls } = fixture();
  const args = [...selection, "--child", "Read this"];
  const failure = await run([...args, "--tab", "LABX01"]);
  match(JSON.parse(failure.stdout!).error.message, /Omit --tab/);
  equal((await run(args)).exitCode, 0);
  equal(calls.length, 1);
  equal(calls[0].parentThreadId, "parent");
});

test("a thread of Classic BB or of a tab that can't open gives no tab to inherit, but an explicit launch works", async () => {
  const { run, state, calls } = fixture();
  for (const sectionId of [null, "classic-user-section"]) {
    state.callerSectionId = sectionId;
    const failure = await run([...selection, "--child", "Task"]);
    equal(JSON.parse(failure.stdout!).error.code, "missing_intent");
    match(JSON.parse(failure.stdout!).error.hint, /Do not substitute/);
    equal((await run([...selection, "Task"])).exitCode, 1);
  }
  state.callerSectionId = "section-0";
  // Two tabs name one section: Duet gives neither of them the section.
  state.intents[0] = { ...state.intents[0], sectionId: null, errors: ["Two tabs name the same section."] };
  equal((await run([...selection, "Task"])).exitCode, 1);
  equal(calls.length, 0);
  equal((await run([...selection, "--tab", "LABX02", "Task"])).exitCode, 0);
});

test("an invalid agent or changed destination cannot redirect the launch", async () => {
  const { run, state, calls } = fixture();
  const missing = await run([...selection, "--agent", "Missing", "Task"]);
  match(missing.stderr!, /No deployed agent/);
  match(JSON.parse(missing.stdout!).error.hint, /installation/);
  state.afterPreparation = () => { state.callerSectionId = "section-1"; };
  equal((await run([...selection, "Task"])).exitCode, 1);
  state.callerSectionId = "section-0";
  state.afterPreparation = () => { state.intents[0] = { ...state.intents[0], id: "new" }; };
  equal((await run([...selection, "--tab", "LABX01", "Task"])).exitCode, 1);
  equal(calls.length, 0);
});

test("external launches must explicitly address the tab, agent and input machine", async () => {
  const { run, calls, reads } = fixture();
  const outside = { threadId: "", cwd: "/outside" };
  const target = ["--agent", "Editor", "--tab", "LABX02"];
  for (const flags of [
    ["--tab", "LABX02", "Task"], ["--agent", "Editor", "Task"],
    [...target, "--child", "Task"], [...target, "--prompt-file", "brief.md"],
  ]) equal((await run([...selection, ...flags], outside)).exitCode, 1);
  equal(calls.length, 0);
  equal(reads.length, 0);
  const result = await run([...selection, ...target, "--input-machine", "source", "--prompt-file", "brief.md"], outside);
  equal(result.exitCode, 0);
  equal(calls[0].senderThreadId, undefined);
  deepStrictEqual(reads, [{ hostId: "source", path: "/outside/brief.md", signal: undefined }]);
});

test("input paths follow the sending machine's system, not this host's", async () => {
  const { run, reads, uploads } = fixture();
  const result = await run(
    [...selection, "--prompt-file", "brief.md", "--file", "D:\\from\\spec.bin", "--file", "team\\notes.bin",
      "--image", ".\\diagrams\\graph.png"],
    { threadId: "parent", cwd: "C:\\work" },
  );
  equal(result.exitCode, 0);
  deepStrictEqual(reads.map(read => (read as { path: string }).path),
    ["C:\\work\\brief.md", "D:\\from\\spec.bin", "C:\\work\\team\\notes.bin", "C:\\work\\diagrams\\graph.png"]);
  deepStrictEqual(uploads.map(upload => (upload as { filename: string }).filename), ["spec.bin", "notes.bin", "graph.png"]);
});

test("on a POSIX sender a backslash belongs to the file name", async () => {
  const { run, reads, uploads } = fixture();
  const result = await run([...selection, "--prompt-file", "brief.md", "--file", "odd\\name.bin"]);
  equal(result.exitCode, 0);
  deepStrictEqual(reads.map(read => (read as { path: string }).path), ["/from/brief.md", "/from/odd\\name.bin"]);
  equal((uploads[0] as { filename: string }).filename, "odd\\name.bin");
});

test("legacy examples get a complete correction in one response", async () => {
  const { cli, run, prepared } = fixture();
  for (const args of [
    ["--child", "--tab", "LABX01", "Review"],
    ["--provider", "echo", "--model", "echo-2", "--reasoning-level", "high", "Review"],
  ]) {
    const result = await run(args);
    equal(result.exitCode, 2);
    match(JSON.parse(result.stdout!).error.hint, /bb duet models.*--effort.*--child without --tab/);
    match((await cli.run(["spawn", ...args], {})).stderr!, /bb duet models/);
  }
  equal(prepared.length, 0);
});

test("check all attachments before creating an environment or uploading any files", async () => {
  const { run, prepared, uploads, calls } = fixture();
  const r = await run([...selection, "--file", "brief.md", "--image", "absent", "Task"]);
  equal(JSON.parse(r.stdout!).error.code, "input_unavailable");
  deepStrictEqual([prepared, uploads, calls], [[], [], []]);
});

test("a definite rejection is distinct from a lost response", async () => {
  const { run, state } = fixture();
  state.rejected = 400;
  const r = await run([...selection, "Task"]);
  const { error } = JSON.parse(r.stdout!);
  equal(error.code, "spawn_rejected");
  equal(error.message, "BB rejected the launch (HTTP 400): Invalid option");
  for (const [status, hint] of [[409, /conflict/], [429, /Wait/]] as const) {
    state.rejected = status;
    const { stdout } = await run([...selection, "Task"]);
    match(JSON.parse(stdout!).error.hint, hint);
  }
});

test("failed uploads stop the launch and identify the attachment", async () => {
  const { run, state, calls } = fixture();
  state.uploadFailed = true;
  const { stdout } = await run([...selection, "--file", "note.md", "Task"]);
  const { error } = JSON.parse(stdout!);
  equal(error.code, "upload_failed");
  match(error.message, /note.md/);
  equal(calls.length, 0);
});

test("a mistyped permission mode should not suggest changing the model", async () => {
  const { run } = fixture();
  const { stdout } = await run([...selection, "--permission-mode", "bad", "Task"]);
  doesNotMatch(stdout!, /Use bb duet models/);
});

test("an ambiguous response is not a safe retry", async () => {
  const { run, state } = fixture();
  state.unconfirmed = true;
  const result = await run([...selection, "Task"]);
  const { error } = JSON.parse(result.stdout!);
  equal(error.code, "spawn_unconfirmed");
  match(error.hint, /duplicate/);
});

test("preserves the caller's files, execution settings, and parent notifications", async () => {
  const { calls, reads, uploads, run } = fixture();
  const result = await run([
    ...selection, "--child", "--agent", "Editor",
    "--prompt-file",
    "brief.md",
    "--file",
    "/from/spec.bin",
    "--permission-mode",
    "auto",
    "--option",
    "foo=bar",
    "--option",
    "slow=false",
    "--title",
    "Review",
    "--parent-notifications",
    "stuck",
  ]);
  equal(result.exitCode, 0);
  const [args] = calls;
  deepStrictEqual(args.environment, { type: "reuse", environmentId: "Editor-LABX01" });
  equal(args.parentThreadId, "parent");
  equal(args.parentNotifications, "stuck");
  equal(args.providerId, "echo");
  equal(args.model, "echo-2");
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
      projectId: "Editor",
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
