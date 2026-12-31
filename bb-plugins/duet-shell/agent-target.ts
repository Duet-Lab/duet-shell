import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { callDuet } from "./duet-api.ts";

type Sdk = BbPluginApi["sdk"];
type Project = Awaited<ReturnType<Sdk["projects"]["create"]>>;
export type Agent = { name: string; path: string };

type DuetAgentRow = {
  name: string;
  path: string;
  icon?: string | null;
  visible?: boolean;
  retired?: boolean;
  /** The agent's place on the new-thread form, ascending; null when the form doesn't offer it. */
  rank?: number | null;
  /** The project whose `agents` offers the agent in this ticket. */
  offered_by?: string | null;
  /** Alpha path of the agent's definition, `@<Project>/instructions/<bundle>/agents/<Name>.md`. */
  source?: string | null;
};

export type ListedAgent = { name: string; icon: string; source?: string; group?: string };

const PORTRAIT_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"] as const;

/** Where an agent's portrait may lie: beside its definition, `<Name>.portrait.<ext>`. */
export function portraitCandidates(source: string): string[] {
  if (!source.endsWith(".md")) return [];
  const stem = source.slice(0, -".md".length);
  return PORTRAIT_EXTENSIONS.map(ext => `${stem}.portrait${ext}`);
}

function refuse(message: string): never {
  throw new PluginCliError(message, { code: "agent_unavailable" });
}

async function resolveAgentPath(rawPath: string): Promise<string> {
  try {
    return await realpath(rawPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = await realpath(dirname(rawPath)).catch(() => dirname(rawPath));
    return join(parent, basename(rawPath));
  }
}

/** Whose agents to list: those of a ticket, or those a new ticket of a project will have. */
export type AgentSource = { tab: string } | { project: string };

async function registeredAgents(backendUrl: string, source?: AgentSource): Promise<DuetAgentRow[]> {
  if (source && "project" in source) {
    // Duet refuses with a reason the person can act on.
    const { agents } = await callDuet<{ agents: DuetAgentRow[] }>(
      backendUrl, `/agents?project=${encodeURIComponent(source.project)}`, { timeoutMs: 10_000 });
    return agents;
  }
  const tab = source?.tab;
  const query = tab ? `?ticket=${encodeURIComponent(tab)}` : "";
  const response = await fetch(backendUrl + "/agents" + query, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) refuse(`Cannot list Duet agents (HTTP ${response.status}).`);
  const { agents } = await response.json();
  if (!Array.isArray(agents)) refuse("Invalid Duet agent list.");
  return agents as DuetAgentRow[];
}

/** The agents the new-thread form offers, in the order Duet gives them; without a rank, by name. */
export async function listAgents(backendUrl: string, source?: AgentSource): Promise<ListedAgent[]> {
  const rows = await registeredAgents(backendUrl, source);
  const place = (row: DuetAgentRow) => typeof row.rank === "number" ? row.rank : Number.POSITIVE_INFINITY;
  return rows
    .filter((row) => Boolean(row?.name) && Boolean(row?.path) && isAbsolute(row.path) && row.visible !== false && !row.retired)
    .sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name))
    .map((row) => ({
      name: row.name,
      icon: typeof row.icon === "string" ? row.icon : "",
      ...(typeof row.source === "string" && row.source ? { source: row.source } : {}),
      ...(typeof row.offered_by === "string" && row.offered_by ? { group: row.offered_by } : {}),
    }));
}

export async function agentByName(backendUrl: string, name: string): Promise<Agent> {
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u.test(name)) {
    refuse(`Invalid Duet agent name "${name}".`);
  }
  const rows = await registeredAgents(backendUrl);
  const matches = rows.filter((a) => a?.name === name);
  if (matches.length !== 1 || !matches[0].path || !isAbsolute(matches[0].path)) {
    refuse(`Expected one registered Duet agent named "${name}". Found ${matches.length}.`);
  }
  if (matches[0].retired) {
    refuse(`Duet agent "${name}" is retired.`);
  }
  return { name, path: await resolveAgentPath(matches[0].path) };
}

export const agentWorkspace = agentByName;

// Every launch deploys first, so a thread always starts on the current sources.
// An agent that does not build does not start: its folder may still hold the
// previous version, and running that would hide the error.
export async function deployAgent(backendUrl: string, agent: Agent, ticket: string): Promise<string> {
  let reason: string;
  try {
    const { status, path, warnings, reason: unknown } = await callDuet<{
      status: string;
      path?: unknown;
      warnings?: unknown;
      reason?: string;
    }>(backendUrl, "/deploy-instructions", { body: { agent: agent.name, ticket } });
    if (Array.isArray(warnings)) {
      for (const w of warnings) {
        if (typeof w === "string" && w.trim()) {
          console.warn(`[duet-shell] deploy warning (${agent.name} @ ${ticket}): ${w}`);
        }
      }
    }
    if (status === "ok" && typeof path === "string" && isAbsolute(path)) return path;
    reason = unknown ?? "Duet didn't say where the agent's folder is.";
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  refuse(`${agent.name} does not deploy. ${reason}`);
}

async function findOrCreate(sdk: Sdk, agent: Agent, hostId: string, expectedId?: string) {
  const targetPath = await resolveAgentPath(agent.path);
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
      if ((path ?? s.path) === targetPath) owners.push(p);
    }
  }
  if (!named.length && !owners.length)
    return sdk.projects.create({
      name: agent.name,
      source: { type: "local_path", hostId, path: targetPath },
    });
  if (owners.length !== 1 || owners[0].id !== named[0]?.id)
    refuse(
      `Expected one BB project named "${agent.name}" at ${targetPath}. Projects using that folder: ${owners.map((p) => p.name).join(", ") || "none"}. Correct the project name or checkout first.`,
    );
  return named[0];
}

export function agentProjects(sdk: Sdk, onProject?: (projectId: string) => void) {
  // Concurrent first launches share project creation, not their threads.
  const pending = new Map<string, Promise<Project>>();
  return async (agent: Agent, expectedId?: string) => {
    const { primaryHostId: hostId } = await sdk.system.config();
    if (!hostId) refuse("BB's local machine is unavailable.");
    // An inherited project must already exist. Never join a concurrent creation
    // under the same name without verifying the caller's project ID and source.
    if (expectedId !== undefined) {
      const project = await findOrCreate(sdk, agent, hostId, expectedId);
      onProject?.(project.id);
      return { projectId: project.id, hostId };
    }
    const key = JSON.stringify([hostId, agent.name, agent.path]);
    let project = pending.get(key);
    if (!project) {
      project = findOrCreate(sdk, agent, hostId).finally(() => pending.delete(key));
      pending.set(key, project);
    }
    const resolved = await project;
    onProject?.(resolved.id);
    return { projectId: resolved.id, hostId };
  };
}
