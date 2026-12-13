import { deepStrictEqual, equal, match, rejects } from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { checkAgent } from "./agent-target.ts";
import { createDuetCli } from "./duet-spawn.ts";
type Sdk = BbPluginApi["sdk"];
type Project = { name: string; id: string; sources: { path: string; hostId: string }[] };

function fixture(projects: Project[] = []) {
  const calls: Parameters<Sdk["threads"]["spawn"]>[0][] = [];
  let created = 0;
  const sdk = {
    threads: {
      async get() {
        return { projectId: "mine", environmentId: "env" };
      },
      async spawn(input: (typeof calls)[number]) {
        calls.push(input);
        return { id: "new" };
      },
    },
    projects: {
      async list() {
        return [...projects];
      },
      async create(args: Parameters<Sdk["projects"]["create"]>[0]) {
        created++;
        projects.push({ name: args.name, id: "other", sources: [args.source] });
        return projects.at(-1);
      },
    },
    system: {
      async config() {
        return { primaryHostId: "local" };
      },
    },
  };
  const cmd = createDuetCli(
    sdk as unknown as Sdk,
    async () => [
      {
        id: "tab",
        name: "tab",
        sectionId: "sec",
        fileName: "tab.yaml",
        path: null,
        color: null,
        emoji: "",
        ticket: "LABX01",
      },
    ],
    async (name) => ({ name, path: await realpath(".") }),
  );
  const run = (...args: string[]) =>
    cmd.run(["spawn", "--tab", "LABX01", "--json", ...args], { threadId: "origin" });
  return { calls, run, created: () => created };
}

test("the short form reuses both caller IDs, regardless of parentage", async () => {
  const { calls, run, created } = fixture();
  for (const args of [[], ["--child"]]) equal((await run(...args, "Test")).exitCode, 0);
  equal(created(), 0);
  for (const c of calls) {
    equal(c.projectId, "mine");
    deepStrictEqual(c.environment, { type: "reuse", environmentId: "env" });
  }
  equal(calls[0].parentThreadId, undefined);
  equal(calls[1].parentThreadId, "origin");
});

test("first simultaneous launches create one project and two threads in the actual checkout", async () => {
  const { calls, run, created } = fixture();
  const results = await Promise.all([
    run("--agent", "Editor", "First"),
    run("--agent", "Editor", "--child", "Second"),
  ]);
  deepStrictEqual(
    results.map((r) => r.exitCode),
    [0, 0],
  );
  equal((await run("--agent", "Editor", "Again")).exitCode, 0);
  equal(created(), 1);
  equal(calls.length, 3);
  for (const c of calls) {
    equal(c.projectId, "other");
    deepStrictEqual(c.pluginMetadata, { tab: "LABX01" });
    deepStrictEqual(c.environment, {
      type: "provider",
      environmentProviderId: "project-checkout",
      machine: { type: "existing", hostId: "local" },
      inputs: { path: await realpath(".") },
    });
  }
});

test("name, folder, duplicate or machine conflicts fail before creating anything", async () => {
  const local = { name: "Editor", id: "one", sources: [{ hostId: "local", path: "." }] };
  for (const projects of [
    [local, local],
    [{ ...local, name: "Old" }],
    [local, { ...local, name: "Other" }],
    [{ ...local, sources: [{ hostId: "local", path: ".." }] }],
    [{ ...local, sources: [{ hostId: "remote", path: "." }] }],
  ]) {
    const f = fixture(projects);
    const result = await f.run("--agent", "Editor", "Test");
    equal(result.exitCode, 1);
    match(result.stderr!, /project/i);
    equal(f.created(), 0);
    equal(f.calls.length, 0);
  }
});

test("rejects blank selectors and conflicting messages instead of changing destinations", async () => {
  const f = fixture();
  for (const args of [
    ["--environment", ""],
    ["--machine", " "],
    ["--agent", ""],
    ["--parent-thread", ""],
    ["--agent", "Editor", "--project", "p"],
    ["--agent", "Editor", "--environment", "e"],
    ["--prompt", "another"],
    ["--project", "p", "--environment", "."],
    ["--project", "p", "--environment", "~"],
  ]) {
    equal((await f.run(...args, "Test")).exitCode, 1, args.join(" "));
  }
  equal(f.calls.length, 0);
  equal(f.created(), 0);
});

test("a legacy prompt, an imported agent, or an undeployed workspace is not a target", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "duet-target-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const folder = join(tmp, "Editor");
  const dir = join(folder, ".agents", "agents", "Editor");
  await mkdir(dir, { recursive: true });
  const agent = { name: "Editor", workspace: "@Editor", sysprompt: "@Editor/prompt.md" };
  const manifest = (data: unknown) => writeFile(join(folder, "context.json"), JSON.stringify(data));
  await manifest({ workspace_type: "agent", agent });
  await rejects(checkAgent("Editor", folder), /Deploy/);
  await writeFile(
    join(dir, "agent.md"),
    "<!-- AUTO-GENERATED by Duet from @Editor/prompt.md — edit the source, not this file -->",
  );
  await symlink(folder, join(tmp, "alias"));
  equal((await checkAgent("Editor", join(tmp, "alias"))).path, await realpath(folder));
  for (const m of [
    { agent },
    { workspace_type: "ordinary", agent },
    { workspace_type: "agent", agent, system_prompt: "@Something/doc.md" },
    { workspace_type: "agent", agent, skills: [] },
    { workspace_type: "agent", agent: { ...agent, workspace: "@Other" } },
    { workspace_type: "agent", agent: { ...agent, name: "Other" } },
    {},
  ]) {
    await manifest(m);
    await rejects(checkAgent("Editor", folder), /context.json/);
  }
});
