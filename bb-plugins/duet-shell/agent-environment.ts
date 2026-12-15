import { lstat, mkdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Agent, agentProjects } from "./agent-target.ts";
import { focusTicket } from "./intent-sections.ts";

type Sdk = BbPluginApi["sdk"];
export type AgentTarget = { projectId: string; environmentId: string };

// The pilot uses the tab's unique ticket until tabs have independent IDs.
// Only link the installed client layers, never the agent's whole workspace.
export async function prepareDirectory(root: string, tab: string, agent: Agent) {
  if (!tab || focusTicket(tab) !== tab || !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(agent.name)) {
    throw new Error("Invalid agent or focus ticket.");
  }
  let path = await realpath(root);
  for (const part of ["int_" + tab, agent.name]) {
    path = join(path, part);
    await mkdir(path, { recursive: true });
    if (!(await lstat(path)).isDirectory()) throw new Error("Unexpected link in the environment path.");
  }
  for (const layer of [".agents", ".codex", ".claude"]) {
    const source = join(agent.path, layer);
    const link = join(path, layer);
    if (!(await lstat(source)).isDirectory()) throw new Error("Missing agent layer: " + layer);
    try {
      await symlink(source, link, "junction");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await realpath(link) !== source) throw new Error("Unexpected agent layer: " + layer);
    }
  }
  return path;
}

export function agentEnvironments(
  sdk: Sdk, projectFor: ReturnType<typeof agentProjects>,
) {
  type Prepared = AgentTarget & { directory: string };
  const pending = new Map<string, Promise<Prepared>>();
  async function open(
    root: string, tab: string, agent: Agent, projectId: string, hostId: string,
  ): Promise<Prepared> {
    const path = await prepareDirectory(root, tab, agent);
    const api = sdk.environments;
    const matches = (await api.list({ projectId, hostId, path, limit: 2 }))
      .filter(row => row.status !== "destroyed");
    if (matches.length > 1) throw new Error("Multiple BB environments at " + path);
    let row = matches[0] ?? await api.experimental_create({
      projectId, hostId, hold: "user", name: tab,
      provider: { id: "project-checkout", inputs: { path } },
    });
    const until = Date.now() + 15000;
    while (row.status === "creating" || row.status === "provisioning") {
      if (Date.now() >= until) throw new Error("Environment is still starting. Try again.");
      await delay(150);
      row = await api.get({ environmentId: row.id });
    }
    if (row.status !== "ready") throw new Error(row.statusMessage || "Environment is not ready.");
    if (row.hostId !== hostId || row.projectId !== projectId || row.path !== path ||
        row.environmentProviderId !== "project-checkout" || row.heldBy?.startsWith("plugin:")) {
      throw new Error("BB returned a different environment. Check the project's checkout.");
    }
    return { projectId, environmentId: row.id, directory: path };
  }
  return async (root: string, tab: string, agent: Agent, expectedProjectId?: string) => {
    const { projectId, hostId } = await projectFor(agent, expectedProjectId);
    const key = JSON.stringify([root, tab, agent.name, agent.path, projectId, hostId]);
    const existing = pending.get(key);
    if (existing) return existing;
    const result = open(root, tab, agent, projectId, hostId).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}
