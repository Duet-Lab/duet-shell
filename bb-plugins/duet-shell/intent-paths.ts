import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const DEFAULT_MCP_URL = "http://127.0.0.1:19680/mcp";
const ALPHA_CACHE_MS = 10_000;

// Duet's resolve_paths returns Markdown, with the resolved path as the first
// paragraph under the requested address (including when the target is missing).
export function parseResolvedPath(address: string, markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const heading = lines.indexOf(`### ${address}`);
  const result = heading < 0 ? "" : lines.slice(heading + 1).find((line) => line.trim()) ?? "";
  const path = /^`(.+)`$/.exec(result)?.[1];
  if (path && isAbsolute(path)) return path;
  throw new Error(result.startsWith("Error:") ? result : `Could not resolve ${address} with Duet.`);
}

async function resolveAlphaPath(address: string, mcpUrl: string): Promise<string> {
  const headers = new Headers({
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  });
  const post = async (method: string, params?: object, id?: number) => {
    const response = await fetch(mcpUrl, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(3_000),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!response.ok) throw new Error(`Duet MCP returned HTTP ${response.status}.`);
    return response;
  };

  const init = await post("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "duet-shell", version: "0.1.0" },
  }, 1);
  const session = init.headers.get("Mcp-Session-Id");
  const { result: initialized } = await init.json();
  if (typeof initialized?.protocolVersion !== "string") {
    throw new Error("Duet MCP did not initialize.");
  }
  headers.set("MCP-Protocol-Version", initialized.protocolVersion);
  if (session) headers.set("Mcp-Session-Id", session);
  try {
    const ready = await post("notifications/initialized");
    await ready.body?.cancel();
    const response = await post("tools/call", {
      name: "resolve_paths",
      arguments: { paths: [address] },
    }, 2);
    const { result } = await response.json();
    const markdown = result?.content?.find((part: { type: string }) => part.type === "text")?.text;
    if (result?.isError === true || typeof markdown !== "string") {
      throw new Error(`Duet could not resolve ${address}.`);
    }
    return parseResolvedPath(address, markdown);
  } finally {
    if (session) {
      await fetch(mcpUrl, {
        method: "DELETE",
        headers,
        signal: AbortSignal.timeout(1_000),
      }).then((response) => response.body?.cancel()).catch(() => {});
    }
  }
}

export function createIntentRootResolver(
  relativeBase: string | (() => string),
  getMcpUrl: () => string = () => process.env.DUET_MCP_URL ?? DEFAULT_MCP_URL,
) {
  const cache = new Map<string, { expires: number; mcpUrl: string; root: Promise<string> }>();
  return async (path: string): Promise<string> => {
    const base = typeof relativeBase === "function" ? relativeBase() : relativeBase;
    if (!path.startsWith("@")) return resolve(base, path);
    const mcpUrl = getMcpUrl();
    const now = Date.now();
    for (const [key, value] of cache) {
      if (value.expires <= now || value.mcpUrl !== mcpUrl) cache.delete(key);
    }
    let entry = cache.get(path);
    if (entry === undefined) {
      entry = {
        expires: now + ALPHA_CACHE_MS,
        mcpUrl,
        root: resolveAlphaPath(path, mcpUrl).catch((cause: unknown) => {
          cache.delete(path);
          const message = cause instanceof Error ? cause.message : String(cause);
          throw new Error(`Project Files could not open ${path}: ${message}`);
        }),
      };
      cache.set(path, entry);
    }
    return entry.root;
  };
}

function escapesRoot(relativePath: string): boolean {
  return relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath);
}

export async function resolveProjectEntry(projectRoot: string, requestPath: string) {
  const root = await realpath(projectRoot);
  if (requestPath.includes("\0") || isAbsolute(requestPath)) {
    throw new Error("Expected a project-relative path.");
  }
  const candidate = resolve(root, requestPath);
  const localPath = relative(root, candidate);
  if (escapesRoot(localPath)) throw new Error("Path escapes the Project Files root.");
  const absolutePath = await realpath(candidate);
  if (escapesRoot(relative(root, absolutePath))) {
    throw new Error("Path escapes the Project Files root.");
  }
  return {
    absolutePath,
    normalizedRelPath: localPath.split(sep).join("/"),
    info: await stat(absolutePath),
  };
}
