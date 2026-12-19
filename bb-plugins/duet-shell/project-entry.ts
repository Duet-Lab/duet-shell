import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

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
