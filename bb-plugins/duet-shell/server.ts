import { locate, parseAlphaAddress, type Location } from "./alpha-links";
import { watch } from "node:fs";
import { readdir, readFile, stat, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, join, sep } from "node:path";
import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type StandardSchemaV1,
} from "@get-bb/plugin-sdk";
import {
  bindIntentSections,
  createIntentSelection,
  type IntentDefinition,
  type IntentTab,
} from "./intent-sections";
import { createIntentRootResolver, resolveProjectEntry } from "./intent-paths";

export const WORKSPACE_CHANGED_CHANNEL = "workspace-changed";

const IGNORED_NAMES = new Set([".DS_Store"]);
const WATCH_POLL_INTERVAL_MS = 2_000;
const WATCH_DEBOUNCE_MS = 150;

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

const SAFE_CSS_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl|oklch)a?\([0-9a-zA-Z.,%\s/-]+\)|[a-zA-Z]+)$/;

export interface ProjectFile {
  name: string;
  kind: "directory" | "file";
}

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

type ProjectFileRequest = { path: string; intentId?: string };

function isProjectFileRequest(value: unknown): value is ProjectFileRequest {
  return isObjectRecord(value) && typeof value.path === "string" &&
    (value.intentId === undefined ||
      (typeof value.intentId === "string" && value.intentId.length > 0));
}

export const rpcContract = defineRpcContract({
  alphaTarget: {
    input: schema<{ intentId: string; address: string }>(v => isObjectRecord(v) &&
      typeof v.intentId === "string" && !!v.intentId && typeof v.address === "string", "Expected intent and address"),
    output: schema<{ target: { kind: "host"; hostId: string; path: string }; location: Location | null }>(
      v => isObjectRecord(v) && isObjectRecord(v.target) && v.target.kind === "host" && typeof v.target.hostId === "string" && typeof v.target.path === "string", "Expected file target"),
  },
  listRootFiles: {
    input: schema<null>((value) => value === null, "Expected null"),
    output: schema<{ files: ProjectFile[] }>(
      (value) => isObjectRecord(value) && Array.isArray(value.files),
      "Expected a list of files",
    ),
  },
  listDirectory: {
    input: schema<ProjectFileRequest>(
      isProjectFileRequest,
      "Expected { path: string, intentId?: string }",
    ),
    output: schema<{ entries: WorkspaceEntry[] }>(
      (value) => isObjectRecord(value) && Array.isArray(value.entries),
      "Expected a list of directory entries",
    ),
  },
  readWorkspaceFile: {
    input: schema<ProjectFileRequest>(
      (value) => isProjectFileRequest(value) && value.path.length > 0,
      "Expected { path: non-empty string, intentId?: string }",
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
    output: schema<{ intents: IntentTab[] }>(
      (value) => isObjectRecord(value) && Array.isArray(value.intents),
      "Expected a list of intents",
    ),
  },
  selectIntent: {
    input: schema<{ intentId: string | null }>(
      (value) =>
        isObjectRecord(value) &&
        (value.intentId === null ||
          (typeof value.intentId === "string" && value.intentId.length > 0)),
      "Expected { intentId: non-empty string or null }",
    ),
    output: schema<null>((value) => value === null, "Expected null"),
  },
});

function parseYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  const commentIndex = trimmed.indexOf(" #");
  return (commentIndex === -1 ? trimmed : trimmed.slice(0, commentIndex)).trim();
}

function parseSimpleYaml(source: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const value = parseYamlScalar(trimmed.slice(colon + 1));
    if (key.length > 0) result[key] = value;
  }
  return result;
}

async function readIntents(intentsDir: string): Promise<IntentDefinition[]> {
  let entries;
  try {
    entries = await readdir(intentsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const yamlFiles = entries
    .filter((entry) => entry.isFile() && /\.(?:ya?ml)$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const intents = await Promise.all(
    yamlFiles.map(async (fileName): Promise<IntentDefinition> => {
      const content = await readFile(join(intentsDir, fileName), "utf8");
      const fields = parseSimpleYaml(content);
      const rawColor = fields.color ?? "";
      return {
        id: fileName,
        fileName,
        bbProjectId: fields.bbProjectId,
        emoji: fields.emoji ?? "",
        name:
          fields.name?.trim() ||
          fileName.replace(/\.(?:ya?ml)$/i, "") ||
          fileName,
        color: SAFE_CSS_COLOR_RE.test(rawColor) ? rawColor : null,
        path: fields.path || null,
      };
    }),
  );

  return intents;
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
      label: "Intents folder (absolute path to the intent YAML files)",
      default: "",
    },
  });
  // The folder is read once per load; a changed value takes effect on reload.
  const { intentsDir } = await settings.get();
  settings.onChange((next, previous) => {
    if (next.intentsDir !== previous.intentsDir) {
      bb.log.warn("intentsDir changed; run `bb plugin reload duet-shell` to apply it.");
    }
  });
  if (!isAbsolute(intentsDir)) {
    bb.status.needsConfiguration(
      "Set the intents folder: `bb plugin config duet-shell set intentsDir <absolute path>`.",
    );
    return;
  }

  const selection = createIntentSelection();
  const resolveIntentRoot = createIntentRootResolver(intentsDir);
  const getProjectRoot = async (intentId?: string) => {
    const intent = selection.get(intentId);
    if (intentId !== undefined && !intent) {
      throw new experimental_PluginRpcRefusal({
        code: "not_found",
        message: "Intent does not exist",
      });
    }
    return intent?.path ? resolveIntentRoot(intent.path) : null;
  };
  let refresh: Promise<IntentTab[]> | undefined;
  const refreshIntents = () =>
    (refresh ??= (async () => {
      const intents = await readIntents(intentsDir);
      const tabs = await bindIntentSections(intents, bb.sdk.threadSections);
      return selection.refresh(tabs);
    })().finally(() => {
      refresh = undefined;
    }));

  bb.events.on("thread.created", async ({ thread }) => {
    const sectionId = selection.sectionForNewThread(thread);
    if (sectionId !== null) {
      await bb.sdk.threads.update({ threadId: thread.id, sectionId });
    }
  });

  bb.rpc.register(rpcContract, {
    async alphaTarget({ intentId, address }) {
      const tab = selection.get(intentId);
      const link = parseAlphaAddress(address);
      if (!link || !tab?.path || link.root !== tab.path || !tab.bbProjectId)
        throw new Error("The address is outside this intent's Project Files root.");
      const root = await resolveIntentRoot(tab.path);
      const { absolutePath, info } = await resolveProjectEntry(root, link.path);
      if (!info.isFile()) throw new Error("The address does not point to a file.");
      const project = await bb.sdk.projects.get({ projectId: tab.bbProjectId });
      const checkout = project.sources.find(s => s.isDefault);
      if (!checkout || await realpath(checkout.path) !== await realpath(root))
        throw new Error("The BB project root does not match Project Files.");
      if (link.selector && info.size > MAX_TEXT_FILE_BYTES) throw new Error("The file is too large to jump to a location in it.");
      return { target: { kind: "host" as const, hostId: checkout.hostId, path: absolutePath },
        location: link.selector ? locate(link.selector, await readFile(absolutePath,"utf8")) : null };
    },
    async listRootFiles() {
      const root = await getProjectRoot();
      const entries = root === null ? [] : await listDirectory(root, "");
      return { files: entries.map(({ name, kind }) => ({ name, kind })) };
    },
    async listDirectory({ path, intentId }) {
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
      return readWorkspaceFile(root, path);
    },
    async listIntents() {
      return { intents: await refreshIntents() };
    },
    selectIntent({ intentId }) {
      if (!selection.select(intentId)) {
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: "Intent does not exist",
        });
      }
      return null;
    },
  });

  bb.http.route("GET", "/asset", async (context) => {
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
          "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });

  bb.background.service("workspace-watcher", {
    async start(signal) {
      // The SDK can make loopback calls only after BB starts listening.
      await refreshIntents();
      if (signal.aborted) return;
      // Wake already-mounted frontends after initial configuration or a backend reload.
      bb.realtime.publish(WORKSPACE_CHANGED_CHANNEL, { ts: Date.now() });
      const computeDigest = async () => {
        const [intents, project] = await Promise.all([
          computeWorkspaceDigest(intentsDir),
          (async () => {
            try {
              const root = await getProjectRoot();
              return root === null ? null : [root, await computeWorkspaceDigest(root)];
            } catch {
              return null;
            }
          })(),
        ]);
        return JSON.stringify([intents, project]);
      };
      let lastDigest = await computeDigest();
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;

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

      const scheduleCheck = () => {
        if (signal.aborted || debounceTimer !== null) return;
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          void emitIfChanged().catch(() => {});
        }, WATCH_DEBOUNCE_MS);
      };

      let watcher: ReturnType<typeof watch> | null = null;
      try {
        watcher = watch(
          intentsDir,
          { recursive: true },
          (_eventType, filename) => {
            if (typeof filename === "string" && isIgnoredWatchPath(filename)) {
              return;
            }
            scheduleCheck();
          },
        );
        watcher.on("error", () => {
          // Polling fallback keeps running if FSEvents reports an error.
        });
      } catch {
        watcher = null;
      }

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

      clearInterval(pollTimer);
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      watcher?.close();
    },
  });
}
