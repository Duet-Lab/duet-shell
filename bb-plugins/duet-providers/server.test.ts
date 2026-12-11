import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  BbPluginApi,
  PluginProviderDeclaration,
  PluginProviderOptionsContext,
} from "@get-bb/plugin-sdk";
import plugin from "./server.ts";

type ListedProject = Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["list"]>>[number];

function makeProject(id: string, path: string): ListedProject {
  return {
    id,
    kind: "standard",
    name: id,
    gitRemoteUrl: null,
    createdAt: 0,
    updatedAt: 0,
    sources: [
      {
        id: `src_${id}`,
        projectId: id,
        type: "local_path",
        hostId: "host_1",
        path,
        isDefault: true,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  };
}

function setupHost(listProjects: () => Promise<ListedProject[]>) {
  let provider: PluginProviderDeclaration | null = null;
  const bb = {
    log: { info() {}, error() {} },
    sdk: { projects: { list: listProjects } },
    providers: {
      register(declaration: PluginProviderDeclaration) {
        provider = declaration;
      },
    },
  } as unknown as BbPluginApi;
  plugin(bb);
  return {
    derive: (projectId: string) => {
      assert.ok(provider?.deriveProviderOptions);
      const context: PluginProviderOptionsContext = {
        threadId: "thr_1",
        projectId,
        model: "m",
        permissionMode: "full",
        settings: {},
      };
      return provider.deriveProviderOptions(context) as {
        acpLaunchSpec: { args: string[] };
      };
    },
  };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("project created after load is found on retry", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "duet-providers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "alpha");
  mkdirSync(join(workspace, ".agents", "agents", "Alpha"), { recursive: true });

  let projects: ListedProject[] = [];
  const host = setupHost(async () => projects);
  await tick();

  projects = [makeProject("proj_1", workspace)];
  assert.throws(() => host.derive("proj_1"), /does not know the folder/);
  await tick();
  assert.deepEqual(host.derive("proj_1").acpLaunchSpec.args, ["acp", "--agent", "Alpha"]);
});

test("renamed project folder is picked up on retry", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "duet-providers-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const oldDir = join(root, "proto");
  const newDir = join(root, "final");
  mkdirSync(join(oldDir, ".agents", "agents", "Proto"), { recursive: true });

  let currentPath = oldDir;
  const host = setupHost(async () => [makeProject("proj_1", currentPath)]);
  await tick();

  renameSync(oldDir, newDir);
  currentPath = newDir;

  // The cached path is stale: the first call fails and triggers a refresh.
  assert.throws(() => host.derive("proj_1"), /No Antigravity agent in .*proto/);
  await tick();

  assert.deepEqual(host.derive("proj_1").acpLaunchSpec.args, ["acp", "--agent", "Proto"]);
});
