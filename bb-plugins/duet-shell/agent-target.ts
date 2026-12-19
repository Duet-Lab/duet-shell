import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { callDuet } from "./duet-api.ts";

type Sdk = BbPluginApi["sdk"];
type Project = Awaited<ReturnType<Sdk["projects"]["create"]>>;
export type Agent = { name: string; path: string };

function refuse(message: string): never {
  throw new PluginCliError(message, { code: "agent_unavailable" });
}

// Names select registered workspaces. Never use the CLI argument as a path
// or treat another workspace that imports the agent as a second identity.
async function registeredWorkspaces(backendUrl: string) {
  const response = await fetch(backendUrl + "/workspaces", { signal: AbortSignal.timeout(10000) });
  if (!response.ok) refuse(`Cannot list Duet workspaces (HTTP ${response.status}).`);
  const { workspaces } = await response.json();
  if (!Array.isArray(workspaces)) refuse("Invalid Duet workspace list.");
  return workspaces as { name: string; absolute_path: string; icon?: string }[];
}

export async function listAgents(backendUrl: string) {
  const rows = await registeredWorkspaces(backendUrl);
  const agents = await Promise.all(rows.map(async (row) => {
    if (!row?.absolute_path || !isAbsolute(row.absolute_path) || !row.name) return;
    try {
      await checkAgent(row.name, row.absolute_path);
      return { name: row.name, icon: typeof row.icon === "string" ? row.icon : "" };
    } catch {
      // Ordinary workspaces are not launch targets.
      return;
    }
  }));
  return agents.filter(a => a !== undefined).sort((a,b) => a.name.localeCompare(b.name));
}

export async function agentWorkspace(backendUrl: string, name: string): Promise<Agent> {
  const workspaces = await registeredWorkspaces(backendUrl);
  const matches = workspaces.filter((w) => w?.name === name);
  if (matches.length !== 1 || !matches[0].absolute_path || !isAbsolute(matches[0].absolute_path))
    refuse(
      `Expected exactly one registered agent workspace named "${name}". Found ${matches.length}.`,
    );
  return checkAgent(name, matches[0].absolute_path);
}

export async function checkAgent(name: string, root: string): Promise<Agent> {
  const path = await realpath(root);
  const manifest = JSON.parse(await readFile(join(path, "context.json"), "utf8"));
  const a = manifest.agent;
  if (
    manifest.workspace_type !== "agent" ||
    "system_prompt" in manifest ||
    "skills" in manifest ||
    !a ||
    a.name !== name ||
    a.workspace !== "@" + name ||
    typeof a.sysprompt !== "string" ||
    !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(name)
  ) {
    refuse(
      `Check @${name}/context.json. Set workspace_type to "agent". The workspace and its agent must both be named "${name}".`,
    );
  }
  return { name, path };
}

// Every launch deploys first, so a thread always starts on the current sources.
// An agent that does not build does not start: its folder may still hold the
// previous version, and running that would hide the error.
export async function deployAgent(backendUrl: string, agent: Agent, ticket: string): Promise<string> {
  let reason: string;
  try {
    const { status, path, reason: unknown } = await callDuet<{ status: string; path?: unknown; reason?: string }>(
      backendUrl, "/deploy-instructions", { body: { workspace_path: "@" + agent.name, ticket } });
    if (status === "ok" && typeof path === "string" && isAbsolute(path)) return path;
    reason = unknown ?? "Duet didn't say where the agent's folder is.";
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  refuse(`@${agent.name} does not deploy. ${reason}`);
}

async function findOrCreate(sdk: Sdk, agent: Agent, hostId: string, expectedId?: string) {
  const projects = await sdk.projects.list();
  const named = projects.filter((p) => p.name === agent.name);
  if (named.length > 1)
    refuse(`Duplicate BB project "${agent.name}". Resolve the duplicate first.`);
  if (expectedId !== undefined && named[0]?.id !== expectedId)
    refuse("The calling project does not match the agent. Specify --agent explicitly.");
  const owners = [];
  for (const p of projects) {
    for (const s of p.sources) {
      if (s.hostId !== hostId) continue;
      const path = await realpath(s.path).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (path === agent.path) owners.push(p);
    }
  }
  if (!named.length && !owners.length)
    return sdk.projects.create({
      name: agent.name,
      source: { type: "local_path", hostId, path: agent.path },
    });
  if (owners.length !== 1 || owners[0].id !== named[0]?.id)
    refuse(
      `Expected one BB project named "${agent.name}" at ${agent.path}. Projects using that folder: ${owners.map((p) => p.name).join(", ") || "none"}. Correct the project name or checkout first.`,
    );
  return named[0];
}

export function agentProjects(sdk: Sdk) {
  // Concurrent first launches share project creation, not their threads.
  const pending = new Map<string, Promise<Project>>();
  return async (agent: Agent, expectedId?: string) => {
    const { primaryHostId: hostId } = await sdk.system.config();
    if (!hostId) refuse("BB's local machine is unavailable.");
    // An inherited project must already exist. Never join a concurrent creation
    // under the same name without verifying the caller's project ID and source.
    if (expectedId !== undefined) {
      const project = await findOrCreate(sdk, agent, hostId, expectedId);
      return { projectId: project.id, hostId };
    }
    const key = JSON.stringify([hostId, agent.name, agent.path]);
    let project = pending.get(key);
    if (!project) {
      project = findOrCreate(sdk, agent, hostId).finally(() => pending.delete(key));
      pending.set(key, project);
    }
    return { projectId: (await project).id, hostId };
  };
}
