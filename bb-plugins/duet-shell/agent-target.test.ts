import { deepStrictEqual, equal, rejects } from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { agentByName, agentProjects, deployAgent, listAgents, portraitCandidates } from "./agent-target.ts";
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

test("listAgents filters hidden and retired agents and passes ticket scope while agentByName resolves any non-retired agent", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "duet-target-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const realDir = join(tmp, "agents", "Editor");
  await mkdir(realDir, { recursive: true });
  const aliasDir = join(tmp, "alias-editor");
  await symlink(realDir, aliasDir);
  const undeployedDir = join(tmp, "agents", "HiddenProbe");

  const urls: string[] = [];
  const server = createServer((request, response) => {
    urls.push(request.url ?? "");
    const parsed = new URL(request.url ?? "/", "http://127.0.0.1");
    const ticket = parsed.searchParams.get("ticket");
    const rows = [
      { name: "Genesis", icon: "🌱", path: join(tmp, "agents", "Genesis"), visible: true, retired: false },
      { name: "Editor", icon: "✍️", path: aliasDir, visible: ticket !== "MC001", retired: false },
      { name: "HiddenProbe", icon: "🧪", path: undeployedDir, visible: false, retired: false },
      { name: "OldAgent", icon: "🕰️", path: join(tmp, "agents", "OldAgent"), visible: true, retired: true },
    ];
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ agents: rows }));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  deepStrictEqual(await listAgents(url), [
    { name: "Editor", icon: "✍️" },
    { name: "Genesis", icon: "🌱" },
  ]);
  deepStrictEqual(await listAgents(url, { tab: "MC001" }), [
    { name: "Genesis", icon: "🌱" },
  ]);
  equal((await agentByName(url, "Editor")).path, await realpath(realDir));
  // Hidden probe or out-of-scope domain agent is still addressable explicitly by CLI/name.
  equal((await agentByName(url, "HiddenProbe")).name, "HiddenProbe");
  await rejects(agentByName(url, "OldAgent"), /retired/);
  await rejects(agentByName(url, "Unknown"), /Expected one registered Duet agent/);
  deepStrictEqual(urls, ["/agents", "/agents?ticket=MC001", "/agents", "/agents", "/agents", "/agents"]);
});

test("a deploy names the agent and the ticket, says where the agent's folder is, and passes a refusal on", async (t) => {
  const seen: unknown[] = [];
  let reply: [number, unknown] = [200, { status: "ok", path: "/data/workspaces/bb/ABC/ABCX01/Editor" }];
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
  equal(await run(), "/data/workspaces/bb/ABC/ABCX01/Editor");
  deepStrictEqual(seen, [["POST", "/deploy-instructions", { agent: "Editor", ticket: "ABCX01" }]]);
  reply = [422, { error: "Error: @Lab/instructions/ed/agents/Editor.md: invalid Mustache template", code: "AGENT_BUILD_ERROR" }];
  await rejects(run(), /: Editor does not deploy\. @Lab\/instructions\/ed\/agents\/Editor\.md: invalid Mustache template$/);
  reply = [200, { status: "unknown", reason: "unknown_agent" }];
  await rejects(run(), /unknown_agent/);
  reply = [200, { status: "ok" }];
  await rejects(run(), /didn't say where/);
});

test("listAgents keeps Duet's rank, puts unranked agents after it by name, and passes the source on", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "duet-rank-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const rows = [
    { name: "Alpha", icon: "a", path: join(tmp, "Alpha"), visible: true, rank: null },
    { name: "Genesis", icon: "g", path: join(tmp, "Genesis"), visible: true, rank: 1, offered_by: "Root", source: "@Root/instructions/genesis/agents/Genesis.md" },
    { name: "ChiefEngineer", icon: "c", path: join(tmp, "ChiefEngineer"), visible: true, rank: 0 },
    { name: "Beta", icon: "b", path: join(tmp, "Beta"), visible: true },
  ];
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ agents: rows }));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  deepStrictEqual(await listAgents(url, { tab: "DUE117" }), [
    { name: "ChiefEngineer", icon: "c" },
    { name: "Genesis", icon: "g", source: "@Root/instructions/genesis/agents/Genesis.md", group: "Root" },
    { name: "Alpha", icon: "a" },
    { name: "Beta", icon: "b" },
  ]);
});

test("portraitCandidates looks beside the agent's definition and nowhere else", () => {
  deepStrictEqual(portraitCandidates("@Nexus/instructions/elon/agents/Элон.md"), [
    "@Nexus/instructions/elon/agents/Элон.portrait.png",
    "@Nexus/instructions/elon/agents/Элон.portrait.jpg",
    "@Nexus/instructions/elon/agents/Элон.portrait.jpeg",
    "@Nexus/instructions/elon/agents/Элон.portrait.webp",
  ]);
  deepStrictEqual(portraitCandidates("@Nexus/instructions/elon/agents/Элон.txt"), []);
});
