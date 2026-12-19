import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { callDuetMcpTool } from "./duet-mcp.ts";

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
  const { markdown, isError } = await callDuetMcpTool(mcpUrl, "resolve_paths", {
    paths: [address],
  });
  if (isError || !markdown) {
    throw new Error(`Duet could not resolve ${address}.`);
  }
  return parseResolvedPath(address, markdown);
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
