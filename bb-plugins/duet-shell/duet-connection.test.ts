import { deepEqual, equal } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { probeDuetAvailability } from "./duet-connection.ts";

test("missing pointer file reports not-installed without calling fetch", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "duet-conn-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  let called = false;
  const status = await probeDuetAvailability({
    pointerPath: join(root, "missing.json"),
    fetchImpl: async () => {
      called = true;
      throw new Error("should not fetch");
    },
  });
  equal(called, false);
  equal(status.state, "not-installed");
});

test("pointer + machine config resolves deployRoot separately from intentsDir override and custom port", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "duet-conn-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dataDir = join(root, "DuetData");
  const configDir = join(root, "DuetConfig");
  const customTabsDir = join(root, "CustomTabs");
  await mkdir(configDir, { recursive: true });
  const pointerPath = join(root, ".org.ve68.duet");
  await writeFile(
    pointerPath,
    JSON.stringify({
      machine: "workstation",
      duetDataPath: dataDir,
      duetConfigPath: configDir,
    }),
  );
  await writeFile(
    join(configDir, "workstation.json"),
    JSON.stringify({ port: 21450 }),
  );

  const urls: string[] = [];
  const ready = await probeDuetAvailability({
    pointerPath,
    env: {},
    fetchImpl: (async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }) as typeof fetch,
  });

  const expectedDeployRoot = join(dataDir, "intents", "bb");
  deepEqual(urls, ["http://127.0.0.1:21450/health"]);
  deepEqual(ready, {
    state: "ready",
    intentsDir: expectedDeployRoot,
    deployRoot: expectedDeployRoot,
    backendUrl: "http://127.0.0.1:21450",
    mcpUrl: "http://127.0.0.1:21450/mcp",
  });

  const overridden = await probeDuetAvailability({
    pointerPath,
    intentsDirOverride: customTabsDir,
    env: {},
    fetchImpl: (async () =>
      new Response(JSON.stringify({ status: "ok" }), { status: 200 })) as typeof fetch,
  });
  deepEqual(overridden, {
    state: "ready",
    intentsDir: customTabsDir,
    deployRoot: expectedDeployRoot,
    backendUrl: "http://127.0.0.1:21450",
    mcpUrl: "http://127.0.0.1:21450/mcp",
  });

  const offline = await probeDuetAvailability({
    pointerPath,
    intentsDirOverride: customTabsDir,
    env: {},
    fetchImpl: (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch,
  });
  equal(offline.state, "backend-offline");
  if (offline.state === "backend-offline") {
    equal(offline.intentsDir, customTabsDir);
    equal(offline.deployRoot, expectedDeployRoot);
  }
});
