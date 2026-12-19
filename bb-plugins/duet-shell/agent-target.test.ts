import { deepStrictEqual, equal, rejects } from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, realpath, rm, writeFile, symlink } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { agentProjects, checkAgent, deployAgent } from "./agent-target.ts";
type Sdk = BbPluginApi["sdk"];
type Project = { name: string; id: string; sources: { path: string; hostId: string }[] };

function fixture(projects: Project[] = []) {
  let created = 0;
  const sdk = {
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
  const projectFor = agentProjects(sdk as unknown as Sdk);
  const run = async (expected?: string) =>
    projectFor({ name: "Editor", path: await realpath(".") }, expected);
  return { run, created: () => created };
}

test("concurrent first launches create a single project for the installation", async () => {
  const { run, created } = fixture();
  const results = await Promise.all([run(), run()]);
  for (const row of [...results, await run("other")]) {
    deepStrictEqual(row, { projectId: "other", hostId: "local" });
  }
  equal(created(), 1);
});

test("an inherited project must already match the installation", async () => {
  const empty = fixture();
  await rejects(empty.run("missing"), /--agent/);
  equal(empty.created(), 0);
  const f = fixture([{ name: "Editor", id: "other", sources: [{ hostId: "local", path: "." }] }]);
  await rejects(f.run("caller"), /--agent/);
  equal(f.created(), 0);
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
    await rejects(f.run(), /project/i);
    await rejects(f.run("one"), /project/i);
    equal(f.created(), 0);
  }
});

test("a legacy prompt or an imported agent is not a target", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "duet-target-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const folder = join(tmp, "Editor");
  await mkdir(folder);
  const agent = { name: "Editor", workspace: "@Editor", sysprompt: "@Editor/prompt.md" };
  const manifest = (data: unknown) => writeFile(join(folder, "context.json"), JSON.stringify(data));
  await manifest({ workspace_type: "agent", agent });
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

test("a deploy names the agent and the ticket, says where the agent's folder is, and passes a refusal on", async (t) => {
  const seen: unknown[] = [];
  let reply: [number, unknown] = [200, { status: "ok", path: "/data/ABC/ABCX01/Editor" }];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; }).on("end", () => {
      seen.push([request.method, request.url, JSON.parse(body)]);
      response.writeHead(reply[0], { "Content-Type": "application/json" }).end(JSON.stringify(reply[1]));
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const run = () => deployAgent(url, { name: "Editor", path: "/agents/Editor" }, "ABCX01");
  equal(await run(), "/data/ABC/ABCX01/Editor");
  deepStrictEqual(seen, [["POST", "/deploy-instructions", { workspace_path: "@Editor", ticket: "ABCX01" }]]);
  reply = [422, { error: "Error: @Editor/prompt.md: invalid Mustache template", code: "AGENT_BUILD_ERROR" }];
  await rejects(run(), /: @Editor does not deploy\. @Editor\/prompt\.md: invalid Mustache template$/);
  reply = [200, { status: "unknown", reason: "not_a_workspace_folder" }];
  await rejects(run(), /not_a_workspace_folder/);
  reply = [200, { status: "ok" }];
  await rejects(run(), /didn't say where/);
});
