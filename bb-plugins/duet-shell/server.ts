import { agentProjects, agentWorkspace, deployAgent, listAgents } from "./agent-target";
import { agentEnvironments, type AgentTarget } from "./agent-environment";
import { codexTrust } from "./codex-trust";
import { createDuetCli, spawnThread } from "./duet-spawn";
import { locate, parseAlphaAddress, type Location } from "./alpha-links";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, sep } from "node:path";
import {
  defineRpcContract,
  PluginCliError,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type StandardSchemaV1,
} from "@get-bb/plugin-sdk";
import { callDuet } from "./duet-api";
import { probeDuetAvailability } from "./duet-connection";
import { modelCatalog } from "./model-catalog";
import { firstMessage, MANAGER, openTicket, type OpenRequest, type OpenResult } from "./open-ticket";
import { tabSections } from "./tab-sections";
import { createTabSelection } from "./tab-selection";
import { tabForTicket, threadDestination, type DuetTab, type SavedPage, type TabPlace } from "./tabs";
import { createTabsState, type TabsSnapshot } from "./tabs-state";
import { threadTickets } from "./thread-ticket";
import { resolveProjectEntry } from "./project-entry";
import type { NavigatorBoard, NavigatorWorkspace } from "./navigator-api";

export const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const IGNORED_NAMES = new Set([".DS_Store"]);
// Duet writes the last page of a tab here. It must not wake the file tree.
const PAGES_FILE = "bb-open-pages.yaml";
const WATCH_POLL_INTERVAL_MS = 2_000;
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
      providerId?: string;
    }>(
      (v) =>
        isObjectRecord(v) &&
        typeof v.name === "string" &&
        typeof v.tab === "string" &&
        (v.providerId === undefined || typeof v.providerId === "string"),
      "Expected agent and ticket",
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
    /** `root` is the alpha address the document was opened from. */
    input: schema<ProjectFileRequest & { root?: string }>(
      (value) => isProjectFileRequest(value) && value.path.length > 0 &&
        (!("root" in value) || typeof value.root === "string"),
      "Expected { path: non-empty string, intentId: non-empty string, root?: string }",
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
    output: schema<TabsSnapshot>(
      (value) => isObjectRecord(value) && Array.isArray(value.intents) &&
        isObjectRecord(value.duetStatus) && Array.isArray(value.errors),
      "Expected tabs and the state of Duet",
    ),
  },
  placeTab: {
    input: schema<{ tab: string; to: TabPlace; before?: string | null }>(
      (value) => isObjectRecord(value) && typeof value.tab === "string" && typeof value.to === "string",
      "Expected a tab and its place",
    ),
    output: schema<TabsSnapshot>(isObjectRecord, "Expected tabs"),
  },
  /** Adds a New intent tab at the end of the row. */
  newIntent: {
    input: schema<null>((value) => value === null, "Expected null"),
    output: schema<{ id: string; snapshot: TabsSnapshot }>(
      (value) => isObjectRecord(value) && typeof value.id === "string" && isObjectRecord(value.snapshot), "Expected a tab"),
  },
  savePage: {
    input: schema<{ ticket: string; page: SavedPage }>(
      (value) => isObjectRecord(value) && typeof value.ticket === "string" && isObjectRecord(value.page),
      "Expected a ticket and a page",
    ),
    output: schema<null>((value) => value === null, "Expected null"),
  },
  openTicket: {
    input: schema<OpenRequest>(
      (value) => isObjectRecord(value) && (typeof value.existing === "string" || typeof value.workspace === "string"),
      "Expected a ticket or a workspace",
    ),
    output: schema<OpenResult & { snapshot: TabsSnapshot }>(
      (value) => isObjectRecord(value) && isObjectRecord(value.ticket) && isObjectRecord(value.snapshot), "Expected a ticket and its tab"),
  },
  /** Waits for the manager that `openTicket` started in a new tab. */
  managerThread: {
    input: schema<{ ticket: string }>(
      (value) => isObjectRecord(value) && typeof value.ticket === "string", "Expected a ticket"),
    output: schema<{ threadId: string | null }>(isObjectRecord, "Expected a thread"),
  },
  navigatorWorkspaces: {
    input: schema<null>((value) => value === null, "Expected null"),
    output: schema<{ workspaces: NavigatorWorkspace[] }>(
      (value) => isObjectRecord(value) && Array.isArray(value.workspaces), "Expected workspaces"),
  },
  navigatorBoard: {
    input: schema<{ workspace: string }>(
      (value) => isObjectRecord(value) && typeof value.workspace === "string", "Expected a workspace"),
    output: schema<NavigatorBoard>(isObjectRecord, "Expected a board"),
  },
  assignCode: {
    input: schema<{ workspace: string; own: string } | { workspace: string; inherit: string }>(
      (value) => isObjectRecord(value) && typeof value.workspace === "string", "Expected a workspace and a code"),
    output: schema<NavigatorBoard>(isObjectRecord, "Expected a board"),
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
  return parts.at(-1) === PAGES_FILE || parts.at(-1) === `.${PAGES_FILE}.tmp` ||
    parts.some((part) => IGNORED_NAMES.has(part));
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

  const wakeWindows = () => bb.realtime.publish(WORKSPACE_CHANGED_CHANNEL, { ts: Date.now() });
  const selection = createTabSelection();
  const tickets = threadTickets(bb.sdk.threads, () => selection.list());
  const warnTicket = (error: unknown) =>
    bb.log.warn(`Could not record a thread's ticket: ${error instanceof Error ? error.message : String(error)}`);
  const sections = tabSections(bb.sdk.threadSections, (message) => bb.log.warn(message));
  const state = createTabsState({
    probe: () => probeDuetAvailability(),
    sections,
    changed({ intents, errors }) {
      selection.refresh(intents);
      for (const error of errors) bb.log.warn(error);
      wakeWindows();
    },
  });

  const refuse = (message: string, code: "conflict" | "not_found" = "conflict"): never => {
    throw new experimental_PluginRpcRefusal({ code, message });
  };
  const backendUrl = (): string => {
    const { availability } = state;
    return availability.state === "ready" ? availability.backendUrl : refuse(availability.message);
  };
  /** Show the person the reason itself, not BB's wrapper around a failed call. */
  const explained = <T>(work: Promise<T>): Promise<T> =>
    work.catch((error: unknown) => refuse(error instanceof Error ? error.message : String(error)));
  const projectRoot = (intentId: string | undefined): string | null => {
    backendUrl();
    const tab = selection.get(intentId);
    return tab ? tab.root : refuse("This tab does not exist.", "not_found");
  };

  const projectFor = agentProjects(bb.sdk);
  const environment = agentEnvironments(bb.sdk, projectFor, (agent, tab) => deployAgent(backendUrl(), agent, tab));
  const trust = codexTrust(bb.log);
  const catalog = modelCatalog(bb.sdk);

  /**
   * Make an agent ready to start in a tab: its instructions, its BB environment,
   * and, for Codex, trust in its folder. Without a provider the person is still
   * choosing one, so missing trust is not an error yet.
   */
  async function prepareAgent(
    name: string, tab: string, providerId: string | undefined, expectedProjectId?: string,
  ): Promise<AgentTarget> {
    const agent = await agentWorkspace(backendUrl(), name);
    const { directory, projectId, environmentId } = await environment(tab, agent, expectedProjectId);
    if (providerId === "codex") {
      await trust(directory, "required").catch((error: Error) => {
        throw new PluginCliError(error.message, {
          code: "codex_trust_required",
          hint: "No thread was started. Report the problem to the user. Do not edit Codex configuration manually.",
        });
      });
    } else if (providerId === undefined) {
      await trust(directory, "best-effort");
    }
    return { projectId, environmentId };
  }

  // One launch per created tab. The window asks for the result separately, so a
  // saved page can be on screen meanwhile.
  const managers = new Map<string, Promise<string>>();
  async function startManager(ticket: string, prompt?: string): Promise<string> {
    const execution = await catalog.resolve(MANAGER.model, MANAGER.effort);
    const { projectId, environmentId } = await prepareAgent(MANAGER.agent, ticket, execution.providerId);
    const thread = await spawnThread(bb.sdk, {
      ...threadDestination(state.snapshot.intents, ticket),
      ...execution,
      projectId,
      environment: { type: "reuse", environmentId },
      input: [{ type: "text", text: firstMessage(prompt), mentions: [] }],
      title: MANAGER.title,
    });
    return thread.id;
  }

  bb.cli.register(
    createDuetCli(bb.sdk, async () => {
      const { intents, duetStatus } = await state.refresh();
      if (duetStatus.state !== "ready")
        throw new PluginCliError(duetStatus.message, { code: "duet_unavailable" });
      return { intents, prepareAgent };
    }, catalog),
  );

  bb.events.on("thread.created", ({ thread }) => {
    void tickets.record(thread).catch(warnTicket);
  });

  bb.rpc.register(rpcContract, {
    async listAgents() {
      return explained(listAgents(backendUrl()));
    },
    async prepareAgent({ name, tab, providerId }) {
      const { intents } = await state.refresh();
      return explained((async () => {
        tabForTicket(intents, tab);
        return prepareAgent(name, tab, providerId);
      })());
    },
    async alphaTarget({ intentId, address }) {
      const root = projectRoot(intentId);
      const tab = selection.get(intentId);
      const link = parseAlphaAddress(address);
      if (!link || !root || link.root !== tab?.path)
        throw new Error("The address is outside the Project Files of this tab.");
      await refreshPrimaryHostId();
      if (!primaryHostId) throw new Error("BB's local machine is unavailable.");
      const { absolutePath, info } = await resolveProjectEntry(root, link.path);
      if (!info.isFile())
        throw new Error("The address does not point to a file.");
      if (link.selector && info.size > MAX_TEXT_FILE_BYTES)
        throw new Error("The file is too large to jump to a location in it.");
      return {
        target: { kind: "host" as const, hostId: primaryHostId, path: absolutePath },
        location: link.selector
          ? locate(link.selector, await readFile(absolutePath, "utf8"))
          : null,
      };
    },
    async listDirectory({ path, intentId }) {
      if (state.availability.state !== "ready") return { entries: [] };
      const root = projectRoot(intentId);
      return { entries: root === null ? [] : await listDirectory(root, path) };
    },
    async readWorkspaceFile({ path, intentId, root: opened }) {
      const root = projectRoot(intentId) ?? refuse("This tab has no Project Files folder.", "not_found");
      // The window may not know yet that the ticket has another folder now. The same name there is another document.
      if (opened !== undefined && opened !== selection.get(intentId)?.path) refuse(`This tab no longer shows ${opened}.`);
      const { absolutePath } = await resolveProjectEntry(root, path).catch((error: NodeJS.ErrnoException) =>
        error.code === "ENOENT" ? refuse(`${path} is no longer there.`, "not_found") : Promise.reject(error));
      trackOpenFile(absolutePath);
      return readWorkspaceFile(root, path);
    },
    async listIntents() {
      return state.refresh();
    },
    async placeTab({ tab, to, before }) {
      const places = await explained(callDuet<{ pinned: string[]; active: string[] }>(
        backendUrl(), "/tabs/place", { body: { tab, to, ...(before === undefined ? {} : { before }) }, timeoutMs: 10_000 }));
      const snapshot = state.moved(places);
      // The color and the time of the pause come with the next full answer.
      void state.refresh().catch(() => {});
      return snapshot;
    },
    async newIntent() {
      const { tab } = await explained(callDuet<{ tab: DuetTab }>(backendUrl(), "/tabs/new-intent", { body: {}, timeoutMs: 10_000 }));
      const { id } = await state.known(tab);
      return { id, snapshot: state.snapshot };
    },
    async savePage({ ticket, page }) {
      await explained(callDuet(backendUrl(), "/tabs/save-page", { body: { ticket, page }, timeoutMs: 10_000 }));
      return null;
    },
    async openTicket(request) {
      const result = await explained(openTicket(request, {
        backendUrl: backendUrl(), createSection: sections.create, known: state.known,
      }));
      if (result.created) {
        const { number } = result.ticket;
        const launch = startManager(number, "prompt" in request ? request.prompt : undefined);
        managers.set(number, launch);
        launch.catch((error: unknown) =>
          bb.log.warn(`The manager of ${number} didn't start: ${error instanceof Error ? error.message : error}`));
      }
      return { ...result, snapshot: state.snapshot };
    },
    async managerThread({ ticket }) {
      const launch = managers.get(ticket);
      if (!launch) return { threadId: null };
      return { threadId: await explained(launch.finally(() => managers.delete(ticket))) };
    },
    async navigatorWorkspaces() {
      return explained(callDuet<{ workspaces: NavigatorWorkspace[] }>(backendUrl(), "/workspaces"));
    },
    async navigatorBoard(request) {
      return explained(callDuet<NavigatorBoard>(backendUrl(), "/navigator/board", { body: request }));
    },
    async assignCode(request) {
      return explained(callDuet<NavigatorBoard>(backendUrl(), "/navigator/assign-code", { body: request, timeoutMs: 120_000 }));
    },
    watchIntent({ clientId, intentId }) {
      selection.watch(clientId, intentId);
      return null;
    },
  });

  bb.http.route("GET", "/asset", async (context) => {
    if (state.availability.state !== "ready") {
      return new Response("Duet unavailable", { status: 503 });
    }
    const params = new URL(context.req.url).searchParams;
    const rawPath = params.get("path") ?? "";
    if (!rawPath.trim()) {
      return new Response("Missing path", { status: 400 });
    }
    try {
      const root = projectRoot(params.get("intentId") ?? undefined);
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

  /** What the files on screen look like now: the trees of watched tabs and recently opened documents. */
  async function filesDigest(): Promise<string> {
    const roots = [...new Set(selection.watchedTabs().flatMap(({ root }) => root ?? []))].sort();
    const trees = await Promise.all(roots.map(async (root) => [root, await computeWorkspaceDigest(root)] as const));
    const now = Date.now();
    for (const [filePath, seenAt] of recentOpenFiles) {
      if (now - seenAt > OPEN_FILE_WATCH_TTL_MS) recentOpenFiles.delete(filePath);
    }
    const files = await Promise.all([...recentOpenFiles.keys()].sort().map(async (filePath) => {
      try {
        const info = await stat(filePath);
        return `${filePath}:${info.size}:${Math.trunc(info.mtimeMs)}`;
      } catch {
        return `${filePath}:gone`;
      }
    }));
    return JSON.stringify([trees, files]);
  }

  bb.background.service("workspace-watcher", {
    async start(signal) {
      /** Run again after each run ends, so a stalled drive never piles up calls. */
      const repeat = (work: () => Promise<void>) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const next = () => {
          timer = setTimeout(() => void work().catch(() => {}).finally(() => { if (!signal.aborted) next(); }), WATCH_POLL_INTERVAL_MS);
        };
        next();
        signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      };

      // The SDK can make loopback calls only after BB starts listening.
      await state.refresh();
      if (signal.aborted) return;
      // Wake already-mounted frontends after a backend reload.
      wakeWindows();

      let filled = "";
      const fillTickets = async () => {
        const known = JSON.stringify(state.snapshot.intents.map(({ id, sectionId }) => [id, sectionId]));
        if (known === filled) return;
        filled = known;
        const count = await tickets.fill(signal);
        if (count) bb.log.info(`Recorded the ticket on ${count} threads`);
      };
      const fill = () => fillTickets().catch((error) => { if (!signal.aborted) warnTicket(error); });
      void fill();
      let files = await filesDigest();
      // Tabs and files are asked about separately: either can be on a drive that stalls.
      repeat(async () => {
        await state.refresh();
        await fill();
      });
      repeat(async () => {
        const next = await filesDigest();
        if (signal.aborted || next === files) return;
        files = next;
        wakeWindows();
      });

      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  });
}
