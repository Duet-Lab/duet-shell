import { agentByName, agentProjects, deployAgent, listAgents, portraitCandidates, type AgentSource } from "./agent-target";
import { agentEnvironments, type AgentTarget } from "./agent-environment";
import { codexTrust } from "./codex-trust";
import { composeBbDuetInstructions, isDuetAgentProjectPath, loadDuetDataPath } from "./duet-intro";
import { createDuetCli, resolveCallerTab, spawnThread } from "./duet-spawn";
import { pageCliCommands } from "./page-cli";
import { searchCliCommands } from "./search-cli";
import { randomBytes } from "node:crypto";
import { moduleHostContract } from "./module-contract";
import { moduleCliCommands } from "./module-tools";
import { locate as locate_, parseAlphaLink, type Location } from "./alpha-links";
import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { extname, relative, sep } from "node:path";
import { addressName, childAddress, compareEntries, isAddress, isHiddenName } from "./addresses";
import {
  defineRpcContract,
  PluginCliError,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type StandardSchemaV1,
} from "@get-bb/plugin-sdk";
import { callDuet, locatePaths, type PathResult } from "./duet-api";
import { saveDocument } from "./document-save";
import type { SaveAnswer } from "./document-session";
import { byteRange, mediaOf, pageRoot, readFileView, type FileView, type Part } from "./file-reader";
import { MAX_EDITABLE_BYTES } from "./file-types";
import { probeDuetAvailability } from "./duet-connection";
import { modelCatalog } from "./model-catalog";
import { MANAGER, openTicket, type OpenRequest, type OpenResult } from "./open-ticket";
import { threadStarter, type StartRequest } from "./first-thread";
import { tabSections } from "./tab-sections";
import { createTabSelection } from "./tab-selection";
import {
  threadDestination, type DuetTab, type OpenPage, type SavedPage, type SearchPage, type TabPlace,
} from "./tabs";
import { createSearchRuns, type RunPortion } from "./search-runs";
import type { SearchRoot, Skipped } from "./search-engine";
import { createSearchControl, SearchError, type RunOutcome, type SearchPatch } from "./search-control";
import { parseReport, reportAddress, ReportError, type SearchReport } from "./search-report";
import { createTabsState, type TabsSnapshot } from "./tabs-state";
import { hasThreads, threadTickets } from "./thread-ticket";
import { resolveProjectEntry } from "./project-entry";
import type { NavigatorBoard, NavigatorWorkspace } from "./navigator-api";

export const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const NOTEPAD_FILE = "Notepad.md";
const WATCH_POLL_INTERVAL_MS = 2_000;
const OPEN_FILE_WATCH_TTL_MS = 10 * 60_000;
const MAX_OPEN_WATCHED_FILES = 32;

/** What Duet keeps of a search's results at most. */
const MAX_REPORT_BYTES = 16 * 1024 * 1024;
/** Tells windows that the results of a search changed: `{ticket, id}`. */
export const SEARCH_RESULTS_CHANNEL = "search-results";
/** A page may load a picture long after it has opened. */
const PAGE_PREVIEW_MS = 60 * 60_000;
const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};

/** A row of a folder: where a click goes, and the one address of the same thing for copying and keeping open. */
export interface AddressEntry {
  name: string;
  kind: "directory" | "file";
  /** The alpha path the person reaches it with, through the folder on screen. */
  address: string;
  /** Its one address, whichever way it was reached. */
  canonical: string;
}

/** What an alpha path opens: a folder with its rows, or a file. */
export type AddressResult =
  | { kind: "directory"; path: string; canonical: string; entries: AddressEntry[] }
  /** The text is still the version the window named. */
  | { kind: "same"; path: string; canonical: string }
  | (FileView & { canonical: string });

/** A folder of a workspace ticket, for the map of the explorer. */
export interface FocusFolder {
  address: string;
  path: string;
  kind: "ticket" | "worktree" | "project" | "workspace" | "product" | "reference" | "duet-data" | "user-data";
  exists: boolean;
}

/** A row of the sidebar as the disk has it now. */
export interface OpenRow {
  address: string;
  kind: "file" | "directory" | "missing";
  /** Why a missing row is missing. */
  reason?: string;
}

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

function isSearchRecord(value: unknown): value is SearchPage {
  const texts = (list: unknown) => Array.isArray(list) && list.every((item) => typeof item === "string");
  return isObjectRecord(value) && typeof value.search === "string" && texts(value.in) && typeof value.query === "string" &&
    typeof value.regex === "boolean" && typeof value.case === "boolean" && typeof value.word === "boolean" &&
    texts(value.include) && texts(value.exclude);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type AddressRequest = { intentId: string; address: string };
/** `known` is the version of a text the window already has, `part` the end of a long text to show. */
type OpenAddressRequest = AddressRequest & { known?: string; part?: Part };
type SaveRequest = AddressRequest & { content: string; expectedSha256: string };

function isAddressRequest(value: unknown): value is AddressRequest {
  return (
    isObjectRecord(value) &&
    typeof value.address === "string" &&
    typeof value.intentId === "string" &&
    value.intentId.length > 0
  );
}

const isIntentRequest = (value: unknown): value is { intentId: string } =>
  isObjectRecord(value) && typeof value.intentId === "string" && value.intentId.length > 0;

export const rpcContract = defineRpcContract({
  listAgents: {
    input: schema<AgentSource | null>(
      (v) => v === null || (isObjectRecord(v) && (typeof v.tab === "string" || typeof v.project === "string")),
      "Expected a tab, a project or null",
    ),
    output: schema<{ name: string; icon: string; group?: string }[]>(
      (v) =>
        Array.isArray(v) &&
        v.every(
          (a) =>
            isObjectRecord(a) &&
            typeof a.name === "string" &&
            typeof a.icon === "string" &&
            (a.group === undefined || typeof a.group === "string"),
        ),
      "Expected Duet agents",
    ),
  },
  agentPortraits: {
    input: schema<AgentSource | null>(
      (v) => v === null || (isObjectRecord(v) && (typeof v.tab === "string" || typeof v.project === "string")),
      "Expected a tab, a project or null",
    ),
    output: schema<Record<string, string>>(
      (v) => isObjectRecord(v) && Object.values(v).every(a => typeof a === "string"),
      "Expected agent portraits",
    ),
  },
  /**
   * Start a thread of an agent in a tab. `unconfirmed` says that BB may have started
   * it all the same: sending again could make a second one.
   */
  startThread: {
    input: schema<StartRequest>(
      (v) => isObjectRecord(v) && typeof v.tab === "string" && typeof v.agent === "string" && isObjectRecord(v.request) &&
        typeof v.request.providerId === "string" && Array.isArray(v.request.input),
      "Expected a tab, an agent and a request",
    ),
    output: schema<{ threadId: string } | { error: string; unconfirmed: boolean }>(
      (v) => isObjectRecord(v) && (typeof v.threadId === "string" || typeof v.error === "string"),
      "Expected a thread or the reason there is none",
    ),
  },
  /** A link in a document: a file to show beside it, or a folder to open in the main area. */
  alphaTarget: {
    input: schema<AddressRequest>(isAddressRequest, "Expected intent and address"),
    output: schema<{
      target: { kind: "host"; hostId: string; path: string };
      location: Location | null;
    } | { folder: string }>(
      (v) => isObjectRecord(v) && (typeof v.folder === "string" || isObjectRecord(v.target)),
      "Expected a file target or a folder",
    ),
  },
  /** Which of the addresses found in a document lead somewhere. */
  knownAddresses: {
    input: schema<{ addresses: string[] }>(
      (v) => isObjectRecord(v) && Array.isArray(v.addresses) && v.addresses.every((a) => typeof a === "string"),
      "Expected addresses",
    ),
    output: schema<{ known: string[] }>((v) => isObjectRecord(v) && Array.isArray(v.known), "Expected addresses"),
  },
  /** A folder with its rows, or a file, by its alpha path. */
  openAddress: {
    input: schema<OpenAddressRequest>(
      (v) => isAddressRequest(v) && ["undefined", "string"].includes(typeof (v as OpenAddressRequest).known) &&
        [undefined, "start", "end"].includes((v as OpenAddressRequest).part),
      "Expected { intentId: non-empty string, address: string }"),
    output: schema<AddressResult>(
      (value) => isObjectRecord(value) && typeof value.kind === "string" && typeof value.path === "string",
      "Expected a folder or a file",
    ),
  },
  /** Replace the text of a file, if it is still the version the editor has seen. */
  saveDocument: {
    input: schema<SaveRequest>(
      (v) => isAddressRequest(v) && typeof (v as SaveRequest).content === "string" &&
        /^[0-9a-f]{64}$/.test(String((v as SaveRequest).expectedSha256)),
      "Expected an address, a text and the version it replaces"),
    output: schema<SaveAnswer>((v) => isObjectRecord(v) && typeof v.outcome === "string", "Expected the outcome of a save"),
  },
  /** Where to show an HTML page from, with the scripts and pictures of its folder, apart from BB itself. */
  pagePreview: {
    input: schema<AddressRequest>(isAddressRequest, "Expected an address"),
    output: schema<{ url: string; folder: string }>((v) => isObjectRecord(v) && typeof v.url === "string", "Expected an address of a page"),
  },
  /** The folders of the tab's ticket, for the map of the explorer. */
  focusFolders: {
    input: schema<{ intentId: string }>(isIntentRequest, "Expected an intent"),
    output: schema<{ folders: FocusFolder[]; errors: string[] }>(
      (value) => isObjectRecord(value) && Array.isArray(value.folders), "Expected folders"),
  },
  /** Keep a page open in the sidebar of a tab, or close it. Answers once Duet has it on disk. */
  setPageOpen: {
    // A search is opened with its whole definition and closed by its ID alone.
    input: schema<{ ticket: string; page: OpenPage | { search: string }; open: boolean }>(
      (value) => isObjectRecord(value) && typeof value.ticket === "string" && isObjectRecord(value.page) &&
        typeof value.open === "boolean",
      "Expected a ticket, a page, and whether it is open",
    ),
    output: schema<{ open: OpenPage[]; deleted?: string[]; deleteError?: string }>(
      (value) => isObjectRecord(value) && Array.isArray(value.open), "Expected open pages"),
  },
  /** Change some fields of an open search; the rest stay as they are now. A search closed meanwhile stays closed. */
  patchSearchPage: {
    input: schema<{ ticket: string; id: string; patch: SearchPatch }>(
      (value) => isObjectRecord(value) && typeof value.ticket === "string" && typeof value.id === "string" &&
        isObjectRecord(value.patch),
      "Expected a ticket, a search, and the fields to change",
    ),
    output: schema<{ page: SearchPage } | { error: string; code: string }>(
      (value) => isObjectRecord(value) && (isObjectRecord(value.page) || typeof value.error === "string"),
      "Expected the search or the reason it isn't changed",
    ),
  },
  /** Start a run of the search as it is saved. One run at a time per search. */
  searchStart: {
    input: schema<{ ticket: string; id: string }>(
      (value) => isObjectRecord(value) && typeof value.ticket === "string" && typeof value.id === "string",
      "Expected a ticket and a search",
    ),
    output: schema<{ runId: string } | { error: string; code: string }>(
      (value) => isObjectRecord(value) && (typeof value.runId === "string" || typeof value.error === "string"),
      "Expected a run or the reason there is none",
    ),
  },
  /** What a run found since `cursor`, and once it is over where its results are kept. Null for a run that is gone. */
  searchPoll: {
    input: schema<{ runId: string; cursor: number }>(
      (value) => isObjectRecord(value) && typeof value.runId === "string" && typeof value.cursor === "number",
      "Expected a run and a cursor",
    ),
    output: schema<(RunPortion & { saved: RunOutcome["saved"] | null }) | null>(
      (value) => value === null || isObjectRecord(value), "Expected a portion"),
  },
  /** The results of the search's last run as its ticket keeps them. */
  searchReport: {
    input: schema<{ ticket: string; id: string }>(
      (value) => isObjectRecord(value) && typeof value.ticket === "string" && typeof value.id === "string",
      "Expected a ticket and a search",
    ),
    output: schema<{ report: SearchReport; address: string } | { missing: true } | { error: string; address: string }>(
      (value) => isObjectRecord(value), "Expected a report",
    ),
  },
  searchStop: {
    input: schema<{ runId: string }>((value) => isObjectRecord(value) && typeof value.runId === "string", "Expected a run"),
    output: schema<null>((value) => value === null, "Expected nothing"),
  },
  /** The notepad and the open documents of a tab as the disk has them now. */
  openRows: {
    input: schema<{ intentId: string }>(isIntentRequest, "Expected an intent"),
    output: schema<{ rows: OpenRow[] }>((value) => isObjectRecord(value) && Array.isArray(value.rows), "Expected rows"),
  },
  /** Make the ticket's folder ready to work in: today, create its notepad if missing. */
  prepareTicket: {
    input: schema<{ intentId: string }>(isIntentRequest, "Expected an intent"),
    output: schema<null>((value) => value === null, "Expected null"),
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

export default async function plugin(bb: BbPluginApi) {
  const bbDuetInstructions = composeBbDuetInstructions();
  const duetDataPath = loadDuetDataPath();
  const duetProjectIds = new Set<string>();
  try {
    const existingProjects = await bb.sdk.projects.list();
    for (const proj of existingProjects) {
      if (proj.sources.some((s) => isDuetAgentProjectPath(s.path, duetDataPath))) {
        duetProjectIds.add(proj.id);
      }
    }
  } catch (error) {
    bb.log.warn(
      `Could not inspect BB projects for Duet agents at startup: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  bb.agents.contributeInstructions(({ projectId }) =>
    projectId && duetProjectIds.has(projectId) ? bbDuetInstructions : null,
  );

  let primaryHostId: string | undefined;
  const refreshPrimaryHostId = async (signal?: AbortSignal) => {
    try {
      const config = await bb.sdk.system.config({ signal });
      primaryHostId = config.primaryHostId ?? undefined;
    } catch {
      // Keep previous primaryHostId only on transient transport failure.
    }
  };

  // Documents and folders a window has shown lately: a change in one wakes the windows.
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

  const locate = async (addresses: readonly string[]) => addresses.length
    ? explained(locatePaths(backendUrl(), addresses)) : [];
  const gone = (address: string): never => refuse(`${address} is no longer there.`, "not_found");
  /** A file or a folder that is there, inside the folder its address starts from. */
  const entryAt = async (found: PathResult | undefined) => {
    if (!found || "error" in found) return refuse(found?.error ?? "The address doesn't resolve.", "not_found");
    const { absolutePath, info } = await resolveProjectEntry(found.root, relative(found.root, found.path))
      .catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? gone(found.address) : Promise.reject(error));
    return { ...found, absolutePath, info };
  };

  // The worker runs from its source in the plugin's folder: Node in BB strips the types itself. This
  // module is that folder's `server.ts`, or the bundle in its `dist/`.
  const workerFile = [new URL("./search-worker.ts", import.meta.url), new URL("../search-worker.ts", import.meta.url)]
    .find((url) => existsSync(url)) ?? new URL("./search-worker.ts", import.meta.url);
  const searches = createSearchRuns(workerFile);
  // Where each run's results went, for the window that started it.
  const outcomes = new Map<string, RunOutcome["saved"]>();
  /** The places of a search on this machine, each inside the folder its address starts from. */
  const resolveSearchRoots = async (addresses: readonly string[]) => {
    const found = await locate(addresses);
    const roots: SearchRoot[] = [];
    const unresolved: Skipped[] = [];
    await Promise.all(addresses.map(async (address, at) => {
      try {
        const entry = await entryAt(found[at]);
        roots[at] = { address: entry.canonical, path: entry.absolutePath };
      } catch (error) {
        unresolved.push({ address, reason: "unresolved", folder: true, detail: error instanceof Error ? error.message : String(error) });
      }
    }));
    return { roots: roots.filter(Boolean), unresolved };
  };

  const notepadOf = (ticket: string) => `@${ticket}/${NOTEPAD_FILE}`;
  // Why the notepad of a ticket couldn't be made, for the row that shows it.
  const notepadTrouble = new Map<string, string>();
  /** Have Duet make the ticket's folder ready to work in: today that means its notepad is there. */
  const prepare = async (ticket: string): Promise<void> => {
    try {
      // A ticket operation answers 200 for a refusal too.
      const answer = await callDuet<{ text: string; is_error: boolean }>(
        backendUrl(), "/tickets/prepare_ticket", { body: { ticket }, timeoutMs: 30_000 });
      if (answer.is_error) throw new Error(answer.text.replace(/^Error: /, ""));
      notepadTrouble.delete(ticket);
    } catch (error) {
      notepadTrouble.set(ticket, error instanceof Error ? error.message : String(error));
      throw error;
    }
  };
  // The tab each window is in, to tell entering a tab from a heartbeat.
  const entered = new Map<string, string | null>();
  // Where the rows of each tab's sidebar are on disk, for the watcher.
  const rowPaths = new Map<string, string[]>();

  const projectFor = agentProjects(bb.sdk, (projectId) => duetProjectIds.add(projectId));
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
    const agent = await agentByName(backendUrl(), name);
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

  // One launch per created tab of a ticket with a name. The window asks for the result separately, so a
  // saved page can be on screen meanwhile.
  const managers = new Map<string, Promise<string>>();
  async function startManager(ticket: string): Promise<string> {
    const execution = await catalog.resolve(MANAGER.model, MANAGER.effort);
    const { projectId, environmentId } = await prepareAgent(MANAGER.agent, ticket, execution.providerId);
    const thread = await spawnThread(bb.sdk, {
      ...threadDestination(state.snapshot.intents, ticket),
      ...execution,
      projectId,
      environment: { type: "reuse", environmentId },
      input: [{ type: "text", text: MANAGER.message, mentions: [] }],
      title: MANAGER.title,
    });
    return thread.id;
  }

  // Duet modules are read and run by the host entry on the calling thread's machine.
  const moduleHost = bb.hosts.experimental_client({ contract: moduleHostContract });

  const freshTabs = async () => {
    const { intents, duetStatus } = await state.refresh();
    if (duetStatus.state !== "ready")
      throw new PluginCliError(duetStatus.message, { code: "duet_unavailable" });
    return intents;
  };
  /** The sidebar keeps showing the last answer when Duet doesn't give one; nothing may act on it. */
  const confirmedTabs = async () => {
    const intents = await freshTabs();
    if (state.stale !== null) {
      throw new PluginCliError(`Duet didn't confirm the workspace tabs: ${state.stale}`, {
        code: "duet_unavailable", hint: "Try again in a moment. Report it to the user if it keeps failing.",
      });
    }
    return intents;
  };
  const startThread = threadStarter({
    freshTabs: confirmedTabs,
    hasThreads: (sectionId) => hasThreads(bb.sdk.threads, sectionId),
    prepareAgent,
    spawn: (request) => spawnThread(bb.sdk, request),
  });
  /** The agents of a tab or of a project. An older Duet would answer about a project with the agents of no ticket at all. */
  const offeredAgents = async (source: AgentSource | null) => {
    if (source && "project" in source) {
      // Right after a reload the plugin hasn't read the tabs yet.
      const { intents } = state.snapshot.intents.length ? state.snapshot : await state.refresh();
      if (intents.length && !intents.some(({ projects }) => projects)) refuse("This version of Duet can't tell which agents a new ticket has. Update Duet.");
    }
    return listAgents(backendUrl(), source ?? undefined);
  };
  const control = createSearchControl({
    freshTabs,
    async updatePage(ticket, page) {
      const answer = await callDuet<{ open: OpenPage[] }>(backendUrl(), "/tabs/update-page", { body: { ticket, page }, timeoutMs: 30_000 });
      state.opened(ticket, answer.open);
      return answer.open;
    },
    async folder(address) {
      const found = await entryAt((await locate([address]))[0]);
      if (!found.info.isDirectory()) throw new Error("It is not a folder: a search looks in folders.");
      return found.canonical;
    },
    resolve: resolveSearchRoots,
    async writeReport(ticket, id, text) {
      const answer = await callDuet<{ address: string }>(backendUrl(), "/tabs/search-results",
        { body: { ticket, search: id, text }, timeoutMs: 60_000 });
      return answer.address;
    },
    resultsChanged: (ticket, id) => bb.realtime.publish(SEARCH_RESULTS_CHANNEL, { ticket, id }),
    runs: searches,
  });
  // An agent opens and closes pages the way the person's sidebar does: through Duet, which writes the ticket's file.
  /** Close a search page; Duet deletes its report unless the report is pinned. */
  const closeSearch = async (ticket: string, id: string) => {
    const answer = await callDuet<{ open: OpenPage[]; deleted?: string[]; deleteError?: string }>(
      backendUrl(), "/tabs/close-page", { body: { ticket, page: { search: id } }, timeoutMs: 30_000 });
    state.opened(ticket, answer.open);
    return { open: answer.open, deleted: answer.deleted ?? [], ...(answer.deleteError ? { deleteError: answer.deleteError } : {}) };
  };
  const pageCommands = pageCliCommands({
    tabs: confirmedTabs,
    callerTab: async (threadId, intents, signal) =>
      (await resolveCallerTab(bb.sdk, intents, threadId, false, signal)).tab,
    async setOpen(ticket, page, open) {
      const answer = await callDuet<{ open: OpenPage[] }>(
        backendUrl(), open ? "/tabs/open-page" : "/tabs/close-page", { body: { ticket, page }, timeoutMs: 30_000 });
      state.opened(ticket, answer.open);
      return answer.open;
    },
    closeSearch,
    async existing(address) {
      const found = await entryAt((await locate([address]))[0]);
      if (!found.info.isDirectory() && !found.info.isFile()) throw new Error(`${address} is neither a file nor a folder.`);
      return found.canonical;
    },
  });
  // Search pages for agents, the way the person's search page works them: through the same control.
  const searchCommands = searchCliCommands({
    tabs: freshTabs,
    callerTab: async (threadId, intents, signal) =>
      (await resolveCallerTab(bb.sdk, intents, threadId, false, signal)).tab,
    async setOpen(ticket, page, open) {
      const answer = await callDuet<{ open: OpenPage[] }>(
        backendUrl(), open ? "/tabs/open-page" : "/tabs/close-page", { body: { ticket, page }, timeoutMs: 30_000 });
      state.opened(ticket, answer.open);
      return answer.open;
    },
    folder: async (address) => {
      const found = await entryAt((await locate([address]))[0]);
      if (!found.info.isDirectory()) throw new Error("It is not a folder: a search looks in folders.");
      return found.canonical;
    },
    control,
    stop: (runId) => searches.stop(runId),
    newId: () => {
      const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
      return `s_${[...randomBytes(12)].map((byte) => letters[byte % letters.length]).join("")}`;
    },
  });
  bb.cli.register(
    createDuetCli(bb.sdk, async () => ({ intents: await freshTabs(), prepareAgent }), catalog,
      { ...moduleCliCommands(bb.sdk, moduleHost), ...pageCommands, ...searchCommands }),
  );

  bb.events.on("thread.created", ({ thread }) => {
    void tickets.record(thread).catch(warnTicket);
  });

  bb.rpc.register(rpcContract, {
    async listAgents(input) {
      return explained((async () => {
        const agents = await offeredAgents(input);
        return agents.map(({ name, icon, group }) => ({ name, icon, ...(group ? { group } : {}) }));
      })());
    },
    // Asked after the list: an optional picture never holds up the choice of an agent.
    async agentPortraits(input) {
      return explained((async () => {
        const url = backendUrl();
        const agents = await offeredAgents(input);
        const candidates = agents.flatMap(({ name, source }) =>
          source ? portraitCandidates(source).map(address => ({ name, address })) : []);
        const found = await locatePaths(url, candidates.map(c => c.address));
        const portraits = new Map<string, string>();
        found.forEach((result, i) => {
          const { name, address } = candidates[i];
          if (!("error" in result) && result.exists && !portraits.has(name)) portraits.set(name, address);
        });
        return Object.fromEntries(portraits);
      })());
    },
    async startThread(request) {
      try {
        return { threadId: await startThread(request) };
      } catch (error) {
        return {
          error: error instanceof Error ? error.message : String(error),
          unconfirmed: error instanceof PluginCliError && error.code === "spawn_unconfirmed",
        };
      }
    },
    async alphaTarget({ address }) {
      const link = parseAlphaLink(address);
      if (!link) throw new Error("This isn't an alpha path to a file or a folder.");
      const target = link.address;
      const found = await entryAt((await locate([target]))[0]);
      if (found.info.isDirectory()) return { folder: target };
      if (!found.info.isFile()) throw new Error("The address does not point to a file.");
      await refreshPrimaryHostId();
      if (!primaryHostId) throw new Error("BB's local machine is unavailable.");
      if (link.selector && found.info.size > MAX_EDITABLE_BYTES)
        throw new Error("The file is too large to jump to a location in it.");
      return {
        target: { kind: "host" as const, hostId: primaryHostId, path: found.absolutePath },
        location: link.selector
          ? locate_(link.selector, await readFile(found.absolutePath, "utf8"))
          : null,
      };
    },
    async knownAddresses({ addresses }) {
      const targets = addresses.flatMap((address) => {
        const link = parseAlphaLink(address);
        return link ? [{ address, target: link.address }] : [];
      });
      const found = await locate(targets.map(({ target }) => target));
      return { known: targets.filter((_, at) => { const row = found[at]; return row && !("error" in row) && row.exists; })
        .map(({ address }) => address) };
    },
    async openAddress({ intentId, address, known, part }) {
      if (!isAddress(address)) throw new Error("Expected an alpha path.");
      let [found] = await locate([address]);
      // The notepad may be gone for any reason. It is made again on the way to it.
      if (found && !("error" in found) && !found.exists && found.canonical.toLowerCase() === notepadOf(intentId).toLowerCase()) {
        await explained(prepare(intentId));
        [found] = await locate([address]);
      }
      const entry = await entryAt(found);
      // A pipe or a device would keep the read waiting for a writer.
      if (!entry.info.isDirectory() && !entry.info.isFile()) throw new Error("The address does not point to a file or a folder.");
      trackOpenFile(entry.absolutePath);
      if (!entry.info.isDirectory()) {
        const file = await explained(readFileView(entry.absolutePath, entry.info, address, addressName(address), part));
        if (file.kind === "text" && file.sha256 === known) return { kind: "same" as const, path: address, canonical: entry.canonical };
        return { ...file, canonical: entry.canonical };
      }
      const listed = (await readdir(entry.absolutePath, { withFileTypes: true }))
        .filter((row) => !isHiddenName(row.name));
      const rows = await Promise.all(listed.map(async (row) => {
        // macOS hands out names in NFD; an address is compared in NFC.
        const name = row.name.normalize("NFC");
        const isFolder = row.isDirectory() || (row.isSymbolicLink() &&
          await stat(`${entry.absolutePath}/${row.name}`).then((info) => info.isDirectory(), () => false));
        return { name, kind: isFolder ? "directory" as const : "file" as const, address: childAddress(address, name) };
      }));
      const located = await locate(rows.map((row) => row.address));
      const entries = rows.map((row, at): AddressEntry => {
        const one = located[at];
        return { ...row, canonical: one && !("error" in one) ? one.canonical : row.address };
      }).sort(compareEntries);
      return { kind: "directory" as const, path: address, canonical: entry.canonical, entries };
    },
    async saveDocument({ address, content, expectedSha256 }) {
      if (!isAddress(address)) throw new Error("Expected an alpha path.");
      // Resolved again for every save: the ticket may have moved since the file was opened.
      const [found] = await locate([address]);
      if (found && !("error" in found) && !found.exists) return { outcome: "gone" as const };
      const entry = await entryAt(found);
      if (!entry.info.isFile()) return { outcome: "gone" as const };
      if (!primaryHostId) await refreshPrimaryHostId();
      const answer = await explained(saveDocument(entry.absolutePath, content, expectedSha256, (request) =>
        bb.sdk.files.write({ ...request, ...(primaryHostId ? { hostId: primaryHostId } : {}) })));
      trackOpenFile(entry.absolutePath);
      return answer;
    },
    async pagePreview({ address }) {
      if (!isAddress(address)) throw new Error("Expected an alpha path.");
      const { absolutePath, info, root } = await entryAt((await locate([address]))[0]);
      if (!info.isFile()) throw new Error("The address does not point to a file.");
      if (!primaryHostId) await refreshPrimaryHostId();
      const rootPath = await pageRoot(absolutePath, await realpath(root));
      // BB serves the page in a sandbox: its scripts run, but it is a stranger to BB and to every website.
      const { baseUrl } = await explained(bb.sdk.files.createPreview({
        rootPath, ttlMs: PAGE_PREVIEW_MS, ...(primaryHostId ? { hostId: primaryHostId } : {}),
      }));
      const path = relative(rootPath, absolutePath).split(sep).map(encodeURIComponent);
      return { url: [baseUrl, ...path].join("/"), folder: [baseUrl, ...path.slice(0, -1), ""].join("/") };
    },
    async focusFolders({ intentId }) {
      return explained(callDuet<{ folders: FocusFolder[]; errors: string[] }>(
        backendUrl(), "/focus/folders", { body: { ticket: intentId }, timeoutMs: 30_000 }));
    },
    async setPageOpen({ ticket, page, open }) {
      const answer = await explained(callDuet<{ open: OpenPage[]; deleted?: string[]; deleteError?: string }>(
        backendUrl(), open ? "/tabs/open-page" : "/tabs/close-page", { body: { ticket, page }, timeoutMs: 30_000 }));
      state.opened(ticket, answer.open);
      return answer;
    },
    async patchSearchPage({ ticket, id, patch }) {
      try {
        return { page: await control.patch(ticket, id, patch) };
      } catch (error) {
        if (error instanceof SearchError) return { error: error.message, code: error.code };
        throw error;
      }
    },
    async searchStart({ ticket, id }) {
      try {
        const { runId, finished } = await control.start(ticket, id);
        void finished.then((outcome) => outcomes.set(runId, outcome.saved), () => {});
        return { runId };
      } catch (error) {
        if (error instanceof SearchError) return { error: error.message, code: error.code };
        throw error;
      }
    },
    async searchPoll({ runId, cursor }) {
      const portion = searches.poll(runId, cursor);
      return portion ? { ...portion, saved: outcomes.get(runId) ?? null } : null;
    },
    async searchReport({ ticket, id }) {
      const address = reportAddress(ticket, id);
      const [found] = await locate([address]);
      if (!found || "error" in found) return { missing: true as const };
      let entry;
      try {
        entry = await entryAt(found);
      } catch {
        return { missing: true as const };
      }
      if (!entry.info.isFile()) return { error: "The results are not a file.", address };
      if (entry.info.size > MAX_REPORT_BYTES) return { error: "The results file is larger than 16 MB.", address };
      try {
        return { report: parseReport(await readFile(entry.absolutePath, "utf8")), address };
      } catch (error) {
        if (error instanceof ReportError) return { error: `The results file can't be read: ${error.message}`, address };
        throw error;
      }
    },
    async searchStop({ runId }) {
      searches.stop(runId);
      return null;
    },
    async openRows({ intentId }) {
      backendUrl();
      const tab = selection.get(intentId) ?? refuse("This tab does not exist.", "not_found");
      const addresses = [notepadOf(intentId), ...tab.open.flatMap((page) => "file" in page ? [page.file] : [])];
      const found = await locate(addresses);
      const paths: string[] = [];
      const rows = await Promise.all(addresses.map(async (address, at): Promise<OpenRow> => {
        const one = found[at];
        if (!one || "error" in one) return { address, kind: "missing", reason: one?.error ?? "The address doesn't resolve." };
        paths.push(one.path);
        const info = await stat(one.path).catch(() => null);
        if (info) return { address, kind: info.isDirectory() ? "directory" : "file" };
        const reason = at === 0 ? notepadTrouble.get(intentId) ?? "The notepad isn't there yet." : "It is no longer there.";
        return { address, kind: "missing", reason };
      }));
      rowPaths.set(intentId, paths);
      return { rows };
    },
    async prepareTicket({ intentId }) {
      await explained(prepare(intentId));
      wakeWindows();
      return null;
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
      if (result.created && result.named) {
        const { number } = result.ticket;
        const launch = startManager(number);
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
      return explained((async () => {
        const answer = await callDuet<{ projects?: NavigatorWorkspace[]; workspaces?: NavigatorWorkspace[] }>(
          backendUrl(), "/projects",
        );
        return { workspaces: answer.projects ?? answer.workspaces ?? [] };
      })());
    },
    async navigatorBoard(request) {
      return explained(callDuet<NavigatorBoard>(backendUrl(), "/navigator/board", { body: request }));
    },
    async assignCode(request) {
      return explained(callDuet<NavigatorBoard>(backendUrl(), "/navigator/assign-code", { body: request, timeoutMs: 120_000 }));
    },
    watchIntent({ clientId, intentId }) {
      selection.watch(clientId, intentId);
      // Entering a tab makes its ticket ready. A heartbeat of the same tab doesn't.
      if (intentId !== null && entered.get(clientId) !== intentId && selection.get(intentId)?.isNew !== true) {
        // Either way the row of the notepad has something new to show: the file, or why it isn't there.
        void prepare(intentId).catch((error: unknown) =>
          bb.log.warn(`The notepad of ${intentId} isn't ready: ${error instanceof Error ? error.message : error}`))
          .then(wakeWindows);
      }
      if (intentId === null) entered.delete(clientId);
      else entered.set(clientId, intentId);
      return null;
    },
  });

  bb.http.route("GET", "/asset", async (context) => {
    if (state.availability.state !== "ready") {
      return new Response("Duet unavailable", { status: 503 });
    }
    const address = new URL(context.req.url).searchParams.get("address") ?? "";
    if (!isAddress(address)) {
      return new Response("Missing address", { status: 400 });
    }
    try {
      const { absolutePath, info } = await entryAt((await locate([address]))[0]);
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

  // Video, sound and PDF for the browser's own players. Players ask for ranges, to start and to seek.
  bb.http.route("GET", "/media", async (context) => {
    const address = new URL(context.req.url).searchParams.get("address") ?? "";
    if (state.availability.state !== "ready") return new Response("Duet unavailable", { status: 503 });
    if (!isAddress(address)) return new Response("Missing address", { status: 400 });
    try {
      const { absolutePath, info } = await entryAt((await locate([address]))[0]);
      const media = info.isFile() ? await mediaOf(absolutePath, info.size, addressName(address)) : null;
      if (!media) return new Response("Not found", { status: 404 });
      const range = byteRange(context.req.header("range") ?? null, info.size);
      const headers: Record<string, string> = {
        "Content-Type": media.mime,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        // A sandbox would keep the browser's PDF viewer from starting. Only sound, pictures and PDF come from here.
        ...(media.media === "pdf" ? {} : { "Content-Security-Policy": "sandbox; default-src 'none'" }),
      };
      if (range === "none") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${info.size}` } });
      const { start, end } = range ?? { start: 0, end: info.size - 1 };
      if (range) headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
      headers["Content-Length"] = String(end - start + 1);
      const stream = createReadStream(absolutePath, { start, end });
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });

  /** What the files on screen look like now: the rows of watched tabs and the documents and folders shown lately. */
  async function filesDigest(): Promise<string> {
    const now = Date.now();
    for (const [filePath, seenAt] of recentOpenFiles) {
      if (now - seenAt > OPEN_FILE_WATCH_TTL_MS) recentOpenFiles.delete(filePath);
    }
    const watched = new Set(selection.watchedTabs().map(({ id }) => id));
    for (const ticket of rowPaths.keys()) if (!watched.has(ticket)) rowPaths.delete(ticket);
    const paths = [...new Set([...recentOpenFiles.keys(), ...[...rowPaths.values()].flat()])].sort();
    // A folder is what its rows are. Its own time also changes when Duet replaces the page file
    // of a ticket on every move between pages, which is nothing a window shows.
    return JSON.stringify(await Promise.all(paths.map(async (filePath) => {
      try {
        const info = await stat(filePath);
        if (!info.isDirectory()) return `${filePath}:${info.size}:${Math.trunc(info.mtimeMs)}`;
        const rows = (await readdir(filePath, { withFileTypes: true })).filter((row) => !isHiddenName(row.name));
        return `${filePath}:${rows.map((row) => `${row.name}${row.isDirectory() ? "/" : ""}`).sort().join("|")}`;
      } catch {
        return `${filePath}:gone`;
      }
    })));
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
