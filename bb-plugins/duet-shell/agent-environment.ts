import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Agent, agentProjects } from "./agent-target.ts";
import { focusTicket } from "./intent-sections.ts";

type Sdk = BbPluginApi["sdk"];
export type AgentTarget = { projectId: string; environmentId: string };

// BB's core tells every agent to call this tool when its work moves to another
// repository, and a plugin can't remove that text. It comes first, so name the
// tool and the cases it covers.
export const environmentInstructions = [
  "The folder this thread starts in is your own: your instructions, skills, and settings are loaded from it.",
  "Never leave it, and never call `update_environment_directory`, even though another instruction tells you to call it when you create a worktree or work in a different repository. That instruction does not apply here.",
  "A thread that moves loses its instructions and its intent, and every thread continued from it starts without them.",
  "This doesn't limit where you work: you can read and change files in any folder or repository, and one task can span several.",
  "Use plain `git` in the shell. Duet does not use BB's Git integration or its Changes view, so this thread's folder never needs to match the repository you are working in.",
].join(" ");

// The pilot uses the tab's unique ticket until tabs have independent IDs.
// The empty folder is how Duet knows the agent is used in this intent: its
// deploy fills the folder and keeps it up to date.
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
  return path;
}

export function agentEnvironments(
  sdk: Sdk, projectFor: ReturnType<typeof agentProjects>,
  deploy: (agent: Agent, tab: string) => Promise<void>,
) {
  type Prepared = AgentTarget & { directory: string };
  const pending = new Map<string, Promise<Prepared>>();
  async function open(
    root: string, tab: string, agent: Agent, projectId: string, hostId: string,
  ): Promise<Prepared> {
    const path = await prepareDirectory(root, tab, agent);
    await deploy(agent, tab);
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
