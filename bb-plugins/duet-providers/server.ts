import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { AGY_COMMAND, AGY_PROVIDER } from "./agy.ts";

// Antigravity keeps project agents in `.agents/agents/<name>/agent.md`.
const AGY_AGENTS_DIR = join(".agents", "agents");
const PROJECT_REFRESH_THROTTLE_MS = 2_000;

const BASE_LAUNCH_SPEC = {
  displayName: "Antigravity (Duet)",
  command: AGY_COMMAND,
  args: ["acp"],
  env: {},
};

function hasAgentPromptFile(agentsRoot: string, dirName: string): boolean {
  try {
    return statSync(join(agentsRoot, dirName, "agent.md")).isFile();
  } catch {
    return false;
  }
}

/** The first valid agent folder in the workspace, by name; null when there is none. */
export function firstAgentName(workspacePath: string): string | null {
  const agentsRoot = join(workspacePath, AGY_AGENTS_DIR);
  let entries;
  try {
    entries = readdirSync(agentsRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  const names = entries
    .filter((entry) => entry.isDirectory() && hasAgentPromptFile(agentsRoot, entry.name))
    .map((entry) => entry.name)
    .sort();
  return names[0] ?? null;
}

function projectPath(
  project: {
    sources: readonly {
      type: string;
      hostId?: string;
      isDefault?: boolean;
      path: string;
    }[];
  },
  primaryHostId?: string,
): string | undefined {
  if (!primaryHostId) return undefined;
  const pool = project.sources.filter(
    (source) => source.type === "local_path" && source.hostId === primaryHostId,
  );
  return (pool.find((candidate) => candidate.isDefault) ?? pool[0])?.path;
}

export default function plugin(bb: BbPluginApi) {
  // deriveProviderOptions is synchronous, so project folders are cached ahead
  // and refreshed in the background (both on cache misses and throttled on hits
  // so source path updates are noticed even when the old folder still exists).
  // No message.dispatch hook here: it gates every message in every thread, and
  // its `project` carries no `sources`.
  const projectPaths = new Map<string, string>();
  let primaryHostId: string | undefined;
  let refreshing: Promise<void> | null = null;
  let lastRefreshedAt = 0;

  function refreshProjectPaths(): Promise<void> {
    refreshing ??= (async () => {
      try {
        const sysConfig = await bb.sdk.system?.config?.().catch(() => undefined);
        if (sysConfig !== undefined) {
          primaryHostId = sysConfig.primaryHostId ?? undefined;
        }
        const projects = await bb.sdk.projects.list();
        projectPaths.clear();
        for (const project of projects) {
          const path = projectPath(project, primaryHostId);
          if (path !== undefined) projectPaths.set(project.id, path);
        }
        lastRefreshedAt = Date.now();
      } catch (error) {
        bb.log.error(`Could not list projects: ${String(error)}`);
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }
  void refreshProjectPaths();

  bb.providers.register({
    id: AGY_PROVIDER,
    displayName: "Antigravity (Duet)",
    icon: "Zap",
    strings: {
      signInHint: "Run `agy` on the machine to sign in.",
      expiredHint: "Your Antigravity session expired. Run `agy`, then reload.",
      installUrl: "https://antigravity.google",
    },
    experimental_bridgeOptions: {
      acpDialect: AGY_PROVIDER,
      acpLaunchSpec: BASE_LAUNCH_SPEC,
    },
    models: { scope: "host" },
    maintenance: { health: false, usage: true, installation: false },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      supportsManualCompaction: false,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      fork: "none",
      permissionModes: ["accept-edits", "full"],
      reasoningLevels: ["low", "medium", "high"],
    },
    composerActions: [],
    deriveProviderOptions(context) {
      if (Date.now() - lastRefreshedAt >= PROJECT_REFRESH_THROTTLE_MS) {
        void refreshProjectPaths();
      }
      const workspacePath = projectPaths.get(context.projectId);
      if (workspacePath === undefined) {
        void refreshProjectPaths();
        throw new Error(
          `Duet does not know the folder of project ${context.projectId} yet; retry in a moment.`,
        );
      }
      const agent = firstAgentName(workspacePath);
      if (agent === null) {
        void refreshProjectPaths();
        throw new Error(`No Antigravity agent in ${join(workspacePath, AGY_AGENTS_DIR)}.`);
      }
      bb.log.info(`thread ${context.threadId}: ${workspacePath} -> agy acp --agent ${agent}`);
      return {
        acpLaunchSpec: { ...BASE_LAUNCH_SPEC, args: ["acp", "--agent", agent] },
      };
    },
  });
}
