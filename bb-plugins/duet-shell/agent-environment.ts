import { realpath } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Agent, agentProjects } from "./agent-target.ts";

type Sdk = BbPluginApi["sdk"];
export type AgentTarget = { projectId: string; environmentId: string };

/**
 * The BB environment an agent's threads start in. Duet creates the agent's
 * folder in the tab, deploys into it, and says where it is. Every launch
 * deploys: a launch that shared an earlier one's deploy could start on old
 * instructions. Only the work in BB after it is shared.
 */
export function agentEnvironments(
  sdk: Sdk, projectFor: ReturnType<typeof agentProjects>,
  deploy: (agent: Agent, tab: string) => Promise<string>,
) {
  type Prepared = AgentTarget & { directory: string };
  const pending = new Map<string, Promise<Prepared>>();
  async function open(
    path: string, tab: string, projectId: string, hostId: string,
  ): Promise<Prepared> {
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
    // A thread moved here before the first launch leaves an environment with no provider. BB allows
    // one environment per project, host and path, so it is this folder's only one.
    const foreignProvider = row.environmentProviderId !== null && row.environmentProviderId !== "project-checkout";
    if (row.hostId !== hostId || row.projectId !== projectId || row.path !== path ||
        foreignProvider || row.heldBy?.startsWith("plugin:")) {
      throw new Error("BB returned a different environment. Check the project's checkout.");
    }
    return { projectId, environmentId: row.id, directory: path };
  }
  return async (tab: string, agent: Agent, expectedProjectId?: string) => {
    if (expectedProjectId !== undefined) {
      await projectFor(agent, expectedProjectId);
    }
    const path = await realpath(await deploy(agent, tab));
    const { projectId, hostId } = await projectFor(agent, expectedProjectId);
    const key = JSON.stringify([path, projectId, hostId]);
    const existing = pending.get(key);
    if (existing) return existing;
    const result = open(path, tab, projectId, hostId).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}
