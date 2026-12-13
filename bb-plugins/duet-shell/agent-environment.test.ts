import { deepStrictEqual, equal, rejects } from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { agentEnvironments, prepareDirectory } from "./agent-environment.ts";
import { agentProjects } from "./agent-target.ts";

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "duet-environments-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agent = { path: join(root, "source"), name: "Editor" };
  for (const layer of [".agents", ".claude", ".codex"]) {
    await mkdir(join(agent.path, layer), { recursive: true });
  }
  type Row = {
    id: string; projectId: string; hostId: string; path: string;
    environmentProviderId: string; status: string;
  };
  const rows: Row[] = [];
  const sdk = {
    system: { config: async () => ({ primaryHostId: "local" }) },
    projects: { list: async () => [{
      name: agent.name, id: "project", sources: [{ path: agent.path, hostId: "local" }],
    }] },
    environments: {
      list: async ({ path }: { path: string }) => rows.filter(r => r.path === path),
      async experimental_create(args: Parameters<BbPluginApi["sdk"]["environments"]["experimental_create"]>[0]) {
        equal(args.hold, "user");
        equal(args.provider?.id, "project-checkout");
        const row = {
          id: "env-" + rows.length, projectId: args.projectId, hostId: args.hostId!,
          path: (args.provider!.inputs as { path: string }).path,
          environmentProviderId: args.provider!.id, status: "ready",
        };
        rows.push(row);
        return { ...row, status: "creating", path: null };
      },
      get: async ({ environmentId }: { environmentId: string }) => rows.find(r => r.id === environmentId),
    },
  } as unknown as BbPluginApi["sdk"];
  const ready: string[] = [];
  const open = agentEnvironments(sdk, agentProjects(sdk), async path => { ready.push(path); });
  return { agent, root, rows, ready, pick: (tab = "LABX01") => open(root, tab, agent) };
}

test("one environment per agent and tab, including concurrent first selections", async t => {
  const { rows, pick, agent, ready } = await fixture(t);
  const [one, two] = await Promise.all([pick(), pick()]);
  deepStrictEqual(one, two);
  deepStrictEqual(await pick(), one);
  deepStrictEqual(await pick("LABX02"), { projectId: "project", environmentId: "env-1" });
  equal(rows.length, 2);
  deepStrictEqual(ready, [rows[0].path, rows[0].path, rows[1].path]);
  for (const row of rows) {
    for (const layer of [".agents", ".claude", ".codex"]) {
      equal(await realpath(join(row.path, layer)), join(agent.path, layer));
    }
  }
});

test("do not substitute another project or a failed environment", async t => {
  const { rows, pick, ready } = await fixture(t);
  await pick();
  rows[0].projectId = "other";
  await rejects(pick(), /different environment/);
  rows[0].status = "error";
  await rejects(pick(), /not ready/);
  equal(rows.length, 1);
  equal(ready.length, 1);
});

test("invalid names and redirected directories cannot become deployment targets", async t => {
  const { root, agent } = await fixture(t);
  await rejects(prepareDirectory(root, "../other", agent), /Invalid/);
  await rejects(prepareDirectory(root, "LABX01", { ...agent, name: ".." }), /Invalid/);
  await symlink(agent.path, join(root, "int_LABX01"), "junction");
  await rejects(prepareDirectory(root, "LABX01", agent), /Unexpected link/);
});
