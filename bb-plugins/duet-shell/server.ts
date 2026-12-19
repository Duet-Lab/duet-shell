import { agentProjects, agentWorkspace, deployAgent, listAgents } from "./agent-target";
import { agentEnvironments, type AgentTarget } from "./agent-environment";
import { codexTrust } from "./codex-trust";
import { createDuetCli } from "./duet-spawn";
import { locate, parseAlphaAddress, type Location } from "./alpha-links";
import { watch } from "node:fs";
import { mkdir, readdir, readFile, stat, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, join, sep } from "node:path";
import {
  defineRpcContract,
  PluginCliError,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type StandardSchemaV1,
} from "@get-bb/plugin-sdk";
import {
  probeDuetAvailability,
  toDuetStatusWire,
  type DuetAvailability,
  type DuetStatusWire,
} from "./duet-connection";
import {
  bindIntentSections,
  createIntentSelection,
  parseIntentYaml,
  threadDestination,
  type IntentTab,
} from "./intent-sections";
import { threadTickets } from "./thread-ticket";
import { createIntentRootResolver, resolveProjectEntry } from "./intent-paths";

export const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const IGNORED_NAMES = new Set([".DS_Store"]);
const WATCH_POLL_INTERVAL_MS = 2_000;
const WATCH_DEBOUNCE_MS = 150;
const OPEN_FILE_WATCH_TTL_MS = 10 * 60_000;
const MAX_OPEN_WATCHED_FILES = 32;

const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

export interface WorkspaceEntry {
  name: string;
  /** Workspace-relative POSIX path, e.g. "intents/Intent1.yaml". */
  path: string;
  kind: "directory" | "file";
}

export type WorkspaceFileResult =
  | {
      kind: "text";
      path: string;
      name: string;
      size: number;
      content: string;
    }
  | {
      kind: "image";
      path: string;
      name: string;
      size: number;
      dataUrl: string;
    }
  | {
      kind: "binary" | "too-large";
      path: string;
      name: string;
      size: number;
    };

// Hand-written StandardSchemaV1 validators keep runtime dependencies at zero.
function schema<T>(
  accepts: (value: unknown) => boolean,
  message: string,
): StandardSchemaV1<T, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "duet-shell",
      validate: (value) =>
        accepts(value) ? { value: value as T } : { issues: [{ message }] },
    },
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type ProjectFileRequest = { path: string; intentId: string };

function isProjectFileRequest(value: unknown): value is ProjectFileRequest {
  return (
    isObjectRecord(value) &&
    typeof value.path === "string" &&
    typeof value.intentId === "string" &&
    value.intentId.length > 0
  );
}

export const rpcContract = defineRpcContract({
  listAgents: {
    input: schema<null>((v) => v === null, "Expected null"),
    output: schema<{ name: string; icon: string }[]>(
      (v) =>
        Array.isArray(v) &&
        v.every(
          (a) =>
            isObjectRecord(a) &&
            typeof a.name === "string" &&
            typeof a.icon === "string",
        ),
      "Expected Duet agents",
    ),
  },
  prepareAgent: {
    input: schema<{
      name: string;
      tab: string;
      intentId: string;
      providerId?: string;
    }>(
      (v) =>
        isObjectRecord(v) &&
        typeof v.name === "string" &&
        typeof v.tab === "string" &&
        typeof v.intentId === "string" &&
        (v.providerId === undefined || typeof v.providerId === "string"),
      "Expected agent, ticket and Intent Tab",
    ),
    output: schema<AgentTarget>(
      (v) =>
        isObjectRecord(v) &&
        typeof v.projectId === "string" &&
        typeof v.environmentId === "string",
      "Expected agent target",
    ),
  },
  alphaTarget: {
    input: schema<{ intentId: string; address: string }>(
      (v) =>
        isObjectRecord(v) &&
        typeof v.intentId === "string" &&
        !!v.intentId &&
        typeof v.address === "string",
      "Expected intent and address",
    ),
    output: schema<{
      target: { kind: "host"; hostId: string; path: string };
      location: Location | null;
    }>(
      (v) =>
        isObjectRecord(v) &&
        isObjectRecord(v.target) &&
        v.target.kind === "host" &&
        typeof v.target.hostId === "string" &&
        typeof v.target.path === "string",
      "Expected file target",
    ),
  },
  listDirectory: {
    input: schema<ProjectFileRequest>(
      isProjectFileRequest,
      "Expected { path: string, intentId: non-empty string }",
    ),
    output: schema<{ entries: WorkspaceEntry[] }>(
      (value) => isObjectRecord(value) && Array.isArray(value.entries),
      "Expected a list of directory entries",
    ),
  },
  readWorkspaceFile: {
    input: schema<ProjectFileRequest>(
      (value) => isProjectFileRequest(value) && value.path.length > 0,
      "Expected { path: non-empty string, intentId: non-empty string }",
    ),
    output: schema<WorkspaceFileResult>(
      (value) =>
        isObjectRecord(value) &&
        typeof value.kind === "string" &&
        typeof value.path === "string" &&
        typeof value.name === "string" &&
        typeof value.size === "number",
      "Expected a workspace file result",
    ),
  },
  listIntents: {
    input: schema<null>((value) => value === null, "Expected null"),
    output: schema<{
      intents: IntentTab[];
      duetStatus: DuetStatusWire;
      conflicts: string[];
    }>(
      (value) =>
        isObjectRecord(value) &&
        Array.isArray(value.intents) &&
        isObjectRecord(value.duetStatus) &&
        typeof value.duetStatus.state === "string" &&
        Array.isArray(value.conflicts) &&
        value.conflicts.every((c) => typeof c === "string"),
      "Expected a list of intents, Duet status, and conflicts",
    ),
  },
  watchIntent: {
    input: schema<{ clientId: string; intentId: string | null }>(
      (value) =>
        isObjectRecord(value) &&
        typeof value.clientId === "string" &&
        value.clientId.length > 0 &&
        (value.intentId === null ||
          (typeof value.intentId === "string" && value.intentId.length > 0)),
      "Expected { clientId: non-empty string, intentId: non-empty string or null }",
    ),
    output: schema<null>((value) => value === null, "Expected null"),
  },
});

function isYamlEntryName(name: string): boolean {
  return !name.startsWith(".") && /\.(?:ya?ml)$/i.test(name);
}

interface ReadIntentsResult {
  definitions: IntentTab[];
  parseErrors: string[];
}

async function readIntents(
  intentsDir: string,
  options: {
    previousValidById?: ReadonlyMap<string, IntentTab>;
    onError?: (message: string) => void;
  } = {},
): Promise<ReadIntentsResult> {
  let entries;
  try {
    entries = await readdir(intentsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { definitions: [], parseErrors: [] };
    }
    throw error;
  }

  const yamlFiles = entries
    .filter((entry) => entry.isFile() && isYamlEntryName(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const parseErrors: string[] = [];
  const parsed = await Promise.all(
    yamlFiles.map(async (fileName): Promise<IntentTab | null> => {
      try {
        const content = await readFile(join(intentsDir, fileName), "utf8");
        return parseIntentYaml(fileName, content);
      } catch (error) {
        const fallback = options.previousValidById?.get(fileName);
        const detail = error instanceof Error ? error.message : String(error);
        const msg = `Invalid Intent Tab YAML ${fileName}: ${detail}${fallback ? " (keeping last valid binding)" : ""}`;
        options.onError?.(msg);
        if (!fallback) parseErrors.push(msg);
        return fallback ?? null;
      }
    }),
  );

  return {
    definitions: parsed.filter((item): item is IntentTab => item !== null),
    parseErrors,
  };
}

async function listDirectory(
  projectRoot: string,
  relativePath: string,
): Promise<WorkspaceEntry[]> {
  const { absolutePath, normalizedRelPath } =
    await resolveProjectEntry(projectRoot, relativePath);
  const entries = await readdir(absolutePath, { withFileTypes: true });
  return entries
    .filter((entry) => !IGNORED_NAMES.has(entry.name))
    .map((entry): WorkspaceEntry => {
      const kind = entry.isDirectory() ? "directory" : "file";
      const entryPath = normalizedRelPath
        ? `${normalizedRelPath}/${entry.name}`
        : entry.name;
      return {
        name: entry.name,
        path: entryPath,
        kind,
      };
    })
    .sort((a, b) =>
      a.kind === b.kind
        ? a.name.localeCompare(b.name)
        : a.kind === "directory"
          ? -1
          : 1,
    );
}

function isLikelyBinary(buffer: Buffer): boolean {
  const limit = Math.min(buffer.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < limit; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

async function readWorkspaceFile(
  projectRoot: string,
  relativePath: string,
): Promise<WorkspaceFileResult> {
  const { absolutePath, normalizedRelPath, info } =
    await resolveProjectEntry(projectRoot, relativePath);
  if (!normalizedRelPath) {
    throw new Error("File path must not point to workspace root");
  }
  if (!info.isFile()) {
    throw new Error(`Not a file: ${normalizedRelPath}`);
  }

  const name = basename(normalizedRelPath);
  const ext = extname(name).toLowerCase();
  const imageMime = IMAGE_MIME_BY_EXT[ext];

  if (imageMime !== undefined) {
    if (info.size > MAX_IMAGE_FILE_BYTES) {
      return {
        kind: "too-large",
        path: normalizedRelPath,
        name,
        size: info.size,
      };
    }
    const bytes = await readFile(absolutePath);
    return {
      kind: "image",
      path: normalizedRelPath,
      name,
      size: info.size,
      dataUrl: `data:${imageMime};base64,${bytes.toString("base64")}`,
    };
  }

  if (info.size > MAX_TEXT_FILE_BYTES) {
    return {
      kind: "too-large",
      path: normalizedRelPath,
      name,
      size: info.size,
    };
  }

  const bytes = await readFile(absolutePath);
  if (isLikelyBinary(bytes)) {
    return {
      kind: "binary",
      path: normalizedRelPath,
      name,
      size: info.size,
    };
  }

  return {
    kind: "text",
    path: normalizedRelPath,
    name,
    size: info.size,
    content: bytes.toString("utf8"),
  };
}

function isIgnoredWatchPath(relPath: string): boolean {
  const normalized = relPath.split(sep).join("/");
  if (!normalized) return false;
  if (
    normalized === "bb-plugin/dist" ||
    normalized.startsWith("bb-plugin/dist/")
  ) {
    return true;
  }
  const parts = normalized.split("/");
  return parts.some((part) => IGNORED_NAMES.has(part));
}

async function computeWorkspaceDigest(
  dirPath: string,
  relPrefix = "",
  depth = 0,
): Promise<string> {
  if (depth > 4) return "";
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return "";
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const chunks: string[] = [];
  for (const entry of entries) {
    if (IGNORED_NAMES.has(entry.name)) continue;
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (isIgnoredWatchPath(rel)) continue;
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = await computeWorkspaceDigest(fullPath, rel, depth + 1);
      chunks.push(`D:${rel}[${sub}]`);
    } else if (entry.isFile()) {
      try {
        const info = await stat(fullPath);
        chunks.push(`F:${rel}:${info.size}:${Math.trunc(info.mtimeMs)}`);
      } catch {
        chunks.push(`F:${rel}:gone`);
      }
    }
  }
  return chunks.join("|");
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    intentsDir: {
      type: "string",
      label:
        "Intents folder override (optional absolute path; empty uses DuetData/intents/bb)",
      default: "",
    },
  });
  let { intentsDir: intentsDirOverride } = await settings.get();
  let availability: DuetAvailability = await probeDuetAvailability({
    intentsDirOverride,
  });
  const trimmedOverride = intentsDirOverride.trim();
  if (trimmedOverride !== "" && !isAbsolute(trimmedOverride)) {
    bb.status.needsConfiguration(
      availability.state === "not-installed"
        ? availability.message
        : "The intentsDir setting in duet-shell must be an absolute path.",
    );
  }

  let onSettingChanged: (() => void) | null = null;
  settings.onChange((next, previous) => {
    if (next.intentsDir !== previous.intentsDir) {
      intentsDirOverride = next.intentsDir;
      onSettingChanged?.();
    }
  });

  let primaryHostId: string | undefined;
  const refreshPrimaryHostId = async (signal?: AbortSignal) => {
    try {
      const config = await bb.sdk.system.config({ signal });
      primaryHostId = config.primaryHostId ?? undefined;
    } catch {
      // Keep previous primaryHostId only on transient transport failure.
    }
  };

  const recentOpenFiles = new Map<string, number>();
  const trackOpenFile = (absolutePath: string) => {
    const now = Date.now();
    for (const [filePath, seenAt] of recentOpenFiles) {
      if (now - seenAt > OPEN_FILE_WATCH_TTL_MS) recentOpenFiles.delete(filePath);
    }
    recentOpenFiles.delete(absolutePath);
    recentOpenFiles.set(absolutePath, now);
    while (recentOpenFiles.size > MAX_OPEN_WATCHED_FILES) {
      const oldest = recentOpenFiles.keys().next().value;
      if (oldest === undefined) break;
      recentOpenFiles.delete(oldest);
    }
  };

  const selection = createIntentSelection();
  const resolveIntentRoot = createIntentRootResolver(
    () => (availability.state === "ready" ? availability.intentsDir : "/"),
    () =>
      availability.state === "ready"
        ? availability.mcpUrl
        : "http://127.0.0.1:19680/mcp",
  );

  // A tab whose YAML is being edited keeps its last valid definition.
  const lastValidDefinitions = new Map<string, IntentTab>();

  const requireDuetReady = () => {
    if (availability.state !== "ready") {
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: availability.message,
      });
    }
  };
  const getProjectRoot = async (intentId: string | undefined) => {
    requireDuetReady();
    if (!intentId) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: "Expected an intentId",
      });
    }
    const intent = selection.get(intentId);
    if (!intent) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: "Intent does not exist",
      });
    }
    return intent.path ? resolveIntentRoot(intent.path) : null;
  };

  let refresh:
    | Promise<{
        intents: IntentTab[];
        duetStatus: DuetStatusWire;
        conflicts: string[];
      }>
    | undefined;
  const refreshIntents = () =>
    (refresh ??= (async () => {
      availability = await probeDuetAvailability({ intentsDirOverride });
      const duetStatus = toDuetStatusWire(availability);
      if (availability.state === "not-installed") {
        lastValidDefinitions.clear();
        selection.refresh([]);
        return { intents: [], duetStatus, conflicts: [] };
      }
      if (availability.state === "backend-offline") {
        selection.refresh([]);
        return { intents: [], duetStatus, conflicts: [] };
      }
      await mkdir(availability.intentsDir, { recursive: true });
      const { definitions, parseErrors } = await readIntents(availability.intentsDir, {
        previousValidById: lastValidDefinitions,
        onError: (msg) => bb.log.warn(msg),
      });
      const { tabs, conflicts } = await bindIntentSections(definitions, bb.sdk.threadSections);
      for (const conflict of conflicts) bb.log.warn(conflict);
      lastValidDefinitions.clear();
      for (const tab of tabs) lastValidDefinitions.set(tab.id, tab);
      return {
        intents: selection.refresh(tabs),
        duetStatus,
        conflicts: [...parseErrors, ...conflicts],
      };
    })().finally(() => {
      refresh = undefined;
    }));

  const projectFor = agentProjects(bb.sdk);
  const prepare = agentEnvironments(bb.sdk, projectFor, (agent, tab) => {
    if (availability.state !== "ready") throw new Error(availability.message);
    return deployAgent(availability.backendUrl, agent, tab);
  });
  const trust = codexTrust(bb.log);

  bb.cli.register(
    createDuetCli(bb.sdk, async () => {
      const { intents } = await refreshIntents();
      if (availability.state !== "ready")
        throw new PluginCliError(availability.message, {
          code: "duet_unavailable",
        });
      const { intentsDir, deployRoot, backendUrl } = availability;
      return {
        intents,
        intentsDir,
        async prepareAgent(name, tab, providerId, expectedProjectId) {
          const agent = await agentWorkspace(backendUrl, name);
          const { directory, projectId, environmentId } = await prepare(
            deployRoot,
            tab,
            agent,
            expectedProjectId,
          );
          if (providerId === "codex") {
            await trust(directory, "required").catch((error: Error) => {
              throw new PluginCliError(error.message, {
                code: "codex_trust_required",
                hint: "No thread was started. Report the problem to the user. Do not edit Codex configuration manually.",
              });
            });
          }
          return { projectId, environmentId };
        },
      };
    }),
  );

  const tickets = threadTickets(bb.sdk.threads, () => selection.list());
  const warnTicket = (error: unknown) =>
    bb.log.warn(`Could not record a thread's ticket: ${error instanceof Error ? error.message : String(error)}`);
  bb.events.on("thread.created", ({ thread }) => {
    void tickets.record(thread).catch(warnTicket);
  });

  bb.rpc.register(rpcContract, {
    async listAgents() {
      if (availability.state !== "ready") throw new Error(availability.message);
      return listAgents(availability.backendUrl);
    },
    async prepareAgent({ name, tab, intentId, providerId }) {
      const { intents } = await refreshIntents();
      if (availability.state !== "ready") throw new Error(availability.message);
      try {
        threadDestination(intents, tab, intentId);
        const { deployRoot, backendUrl } = availability;
        const agent = await agentWorkspace(backendUrl, name);
        const { directory, projectId, environmentId } = await prepare(
          deployRoot,
          tab,
          agent,
        );
        if (providerId === "codex") {
          await trust(directory, "required");
        } else if (providerId === undefined) {
          await trust(directory, "best-effort");
        }
        return { projectId, environmentId };
      } catch (error) {
        throw new experimental_PluginRpcRefusal({
          code: "conflict",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
    async alphaTarget({ intentId, address }) {
      requireDuetReady();
      const tab = selection.get(intentId);
      const link = parseAlphaAddress(address);
      if (!link || !tab?.path || link.root !== tab.path || !tab.bbProjectId)
        throw new Error(
          "The address is outside this intent's Project Files root.",
        );
      await refreshPrimaryHostId();
      const root = await resolveIntentRoot(tab.path);
      const { absolutePath, info } = await resolveProjectEntry(root, link.path);
      if (!info.isFile())
        throw new Error("The address does not point to a file.");
      const project = await bb.sdk.projects.get({ projectId: tab.bbProjectId });
      const checkout = project.sources.find((s) => s.isDefault);
      if (
        !checkout ||
        !primaryHostId ||
        checkout.hostId !== primaryHostId ||
        (await realpath(checkout.path)) !== (await realpath(root))
      )
        throw new Error("The BB project root does not match Project Files.");
      if (link.selector && info.size > MAX_TEXT_FILE_BYTES)
        throw new Error("The file is too large to jump to a location in it.");
      return {
        target: {
          kind: "host" as const,
          hostId: checkout.hostId,
          path: absolutePath,
        },
        location: link.selector
          ? locate(link.selector, await readFile(absolutePath, "utf8"))
          : null,
      };
    },
    async listDirectory({ path, intentId }) {
      if (availability.state !== "ready") return { entries: [] };
      const root = await getProjectRoot(intentId);
      return { entries: root === null ? [] : await listDirectory(root, path) };
    },
    async readWorkspaceFile({ path, intentId }) {
      const root = await getProjectRoot(intentId);
      if (root === null) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "This intent has no Project Files folder.",
        });
      }
      const { absolutePath } = await resolveProjectEntry(root, path);
      trackOpenFile(absolutePath);
      return readWorkspaceFile(root, path);
    },
    async listIntents() {
      return refreshIntents();
    },
    watchIntent({ clientId, intentId }) {
      selection.watch(clientId, intentId);
      return null;
    },
  });

  bb.http.route("GET", "/asset", async (context) => {
    if (availability.state !== "ready") {
      return new Response("Duet unavailable", { status: 503 });
    }
    const params = new URL(context.req.url).searchParams;
    const rawPath = params.get("path") ?? "";
    if (!rawPath.trim()) {
      return new Response("Missing path", { status: 400 });
    }
    try {
      const root = await getProjectRoot(params.get("intentId") ?? undefined);
      if (root === null) return new Response("Not found", { status: 404 });
      const { absolutePath, normalizedRelPath, info } =
        await resolveProjectEntry(root, rawPath);
      if (!normalizedRelPath) {
        return new Response("Invalid path", { status: 400 });
      }
      if (!info.isFile() || info.size > MAX_IMAGE_FILE_BYTES) {
        return new Response("Not found", { status: 404 });
      }
      const ext = extname(absolutePath).toLowerCase();
      const mime = IMAGE_MIME_BY_EXT[ext] ?? "application/octet-stream";
      const bytes = await readFile(absolutePath);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Cache-Control": "no-cache",
          "Content-Security-Policy":
            "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });

  bb.background.service("workspace-watcher", {
    async start(signal) {
      let watcher: ReturnType<typeof watch> | null = null;
      let watchedDir: string | null = null;
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;

      const closeWatcher = () => {
        if (watcher !== null) {
          watcher.close();
          watcher = null;
        }
        watchedDir = null;
      };

      const scheduleCheck = () => {
        if (signal.aborted || debounceTimer !== null) return;
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          void emitIfChanged().catch(() => {});
        }, WATCH_DEBOUNCE_MS);
      };

      const syncWatcher = async (next: DuetAvailability) => {
        if (next.state !== "ready") {
          closeWatcher();
          return;
        }
        if (watchedDir === next.intentsDir && watcher !== null) return;
        closeWatcher();
        try {
          await mkdir(next.intentsDir, { recursive: true });
          const nextWatcher = watch(
            next.intentsDir,
            { recursive: true },
            (_eventType, filename) => {
              if (typeof filename === "string" && isIgnoredWatchPath(filename)) {
                return;
              }
              scheduleCheck();
            },
          );
          nextWatcher.on("error", () => {
            // Polling fallback keeps running if FSEvents reports an error.
          });
          watcher = nextWatcher;
          watchedDir = next.intentsDir;
        } catch {
          closeWatcher();
        }
      };

      const fillTickets = () =>
        void tickets.fill(signal).then(
          (count) => { if (count) bb.log.info(`Recorded the ticket on ${count} threads`); },
          (error) => { if (!signal.aborted) warnTicket(error); },
        );

      // The SDK can make loopback calls only after BB starts listening.
      await refreshIntents();
      if (signal.aborted) return;
      await syncWatcher(availability);
      fillTickets();
      // Wake already-mounted frontends after initial configuration or a backend reload.
      bb.realtime.publish(WORKSPACE_CHANGED_CHANNEL, { ts: Date.now() });

      let lastIntentsDigest =
        availability.state === "ready"
          ? await computeWorkspaceDigest(availability.intentsDir)
          : "";

      const computeDigest = async () => {
        const wasReady = availability.state === "ready";
        const next = await probeDuetAvailability({ intentsDirOverride });
        availability = next;
        await syncWatcher(next);
        if (next.state !== "ready") {
          selection.refresh([]);
          return JSON.stringify([next.state, next.message]);
        }
        const intentsDigest = await computeWorkspaceDigest(next.intentsDir);
        if (!wasReady || intentsDigest !== lastIntentsDigest) {
          lastIntentsDigest = intentsDigest;
          await refreshIntents();
          fillTickets();
        }
        const watchedRoots = new Set<string>();
        for (const tab of selection.watchedTabs()) {
          if (!tab.path) continue;
          try {
            watchedRoots.add(await resolveIntentRoot(tab.path));
          } catch {
            // Ignore unresolvable watched roots during digest polling.
          }
        }
        const sortedRoots = [...watchedRoots].sort((a, b) => a.localeCompare(b));
        const projectDigests = await Promise.all(
          sortedRoots.map(
            async (root) => [root, await computeWorkspaceDigest(root)] as const,
          ),
        );
        const now = Date.now();
        for (const [filePath, seenAt] of recentOpenFiles) {
          if (now - seenAt > OPEN_FILE_WATCH_TTL_MS) recentOpenFiles.delete(filePath);
        }
        const openFilesSorted = [...recentOpenFiles.keys()].sort((a, b) =>
          a.localeCompare(b),
        );
        const openFileDigests = await Promise.all(
          openFilesSorted.map(async (filePath) => {
            try {
              const info = await stat(filePath);
              return `${filePath}:${info.size}:${Math.trunc(info.mtimeMs)}`;
            } catch {
              return `${filePath}:gone`;
            }
          }),
        );
        return JSON.stringify([
          next.state,
          next.intentsDir,
          intentsDigest,
          projectDigests,
          openFileDigests,
        ]);
      };

      let lastDigest = await computeDigest();
      let checking = false;
      const emitIfChanged = async () => {
        if (signal.aborted || checking) return;
        checking = true;
        try {
          const nextDigest = await computeDigest();
          if (!signal.aborted && nextDigest !== lastDigest) {
            lastDigest = nextDigest;
            bb.realtime.publish(WORKSPACE_CHANGED_CHANNEL, { ts: Date.now() });
          }
        } finally {
          checking = false;
        }
      };

      onSettingChanged = () => {
        void emitIfChanged().catch(() => {});
      };

      const pollTimer = setInterval(() => {
        void emitIfChanged().catch(() => {});
      }, WATCH_POLL_INTERVAL_MS);

      await new Promise<void>((resolvePromise) => {
        if (signal.aborted) {
          resolvePromise();
          return;
        }
        signal.addEventListener("abort", () => resolvePromise(), {
          once: true,
        });
      });

      onSettingChanged = null;
      clearInterval(pollTimer);
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      closeWatcher();
    },
  });
}
