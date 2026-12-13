import spawn from "cross-spawn";
import { lstat, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, normalize, win32 } from "node:path";
import { createInterface } from "node:readline";

type Project = { trust_level?: string };
type UserLayer = {
  name: { type: string; file: string };
  version: string;
  config: { projects?: Record<string, Project> };
};

export function trustAction(
  projects: Record<string, Project>, directory: string, windows = process.platform === "win32",
) {
  const key = (path: string) => windows
    ? win32.normalize(path).replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "").toLowerCase()
    : normalize(path);
  const target = key(directory);
  let exact = false;
  for (const [path, project] of Object.entries(projects)) {
    if (key(path) !== target) continue;
    if (project.trust_level === "untrusted") return "declined";
    if (path === directory && project.trust_level === "trusted") exact = true;
  }
  return exact ? "trusted" : "add";
}

async function backup(file: string, temp: string) {
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!info) return;
  if (!info.isFile()) throw new Error("Not a regular Codex config file.");
  const bytes = await readFile(file);
  const copy = join(await mkdtemp(join(temp, "duet-codex-")), "config.toml");
  await writeFile(copy, bytes, { mode: 0o600, flag: "wx" });
  return copy;
}

// Use Codex's user layer and optimistic write API. Never interpolate a path
// into a TOML key, a command line, or the dotted config keyPath.
export async function trustCodexDirectory(
  directory: string,
  options: { env?: NodeJS.ProcessEnv; temp?: string; cwd?: string } = {},
) {
  if (!isAbsolute(directory) || await realpath(directory) !== directory) {
    throw new Error("Expected a canonical environment directory.");
  }
  const child = spawn("codex", ["app-server"], {
    cwd: options.cwd ?? homedir(), env: options.env ?? process.env,
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout! });
  const replies = lines[Symbol.asyncIterator]();
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    lines.close();
    child.stdin!.end();
    child.kill();
  }
  child.on("error", stop);
  child.stdin!.on("error", stop);
  const timer = setTimeout(stop, 3500);
  let seq = 0;
  async function call(method: string, params: object) {
    if (stopped) throw new Error("Codex unavailable.");
    const id = ++seq;
    child.stdin!.write(JSON.stringify({ id, method, params }) + "\n");
    for (;;) {
      const line = await replies.next();
      if (line.done) throw new Error("Codex unavailable.");
      const response = JSON.parse(line.value);
      if (response.id !== id) continue;
      // Responses can include private configuration. Do not log raw errors.
      if (response.error) throw new Error("Codex rejected " + method);
      return response.result;
    }
  }
  try {
    await call("initialize", { clientInfo: { name: "duet-shell", version: "1" } });
    child.stdin!.write('{"method":"initialized"}\n');
    const result = await call("config/read", { includeLayers: true });
    const user: UserLayer | undefined = result.layers?.find((l: UserLayer) => l.name.type === "user");
    if (!user?.version || !isAbsolute(user.name.file)) throw new Error("Missing Codex user layer.");
    const action = trustAction(user.config.projects ?? {}, directory);
    if (action !== "add") return { status: action };
    const copy = await backup(user.name.file, options.temp ?? tmpdir());
    const write = await call("config/batchWrite", {
      expectedVersion: user.version,
      edits: [{ keyPath: "projects", mergeStrategy: "upsert",
        value: { [directory]: { trust_level: "trusted" } } }],
    });
    if (write.status !== "ok") throw new Error("Codex did not confirm the update.");
    return { status: "added", backup: copy };
  } finally {
    clearTimeout(timer);
    stop();
  }
}

// Serialize our own edits. expectedVersion protects against outside edits.
// A missing CLI, timeout, or config conflict must never veto a BB launch.
export function codexTrust(
  log: { info(message: string): void; warn(message: string): void },
  trust = trustCodexDirectory,
) {
  let pending = Promise.resolve();
  return (directory: string) => {
    pending = pending.then(async () => {
      try {
        const result = await trust(directory);
        if (result.status === "added") {
          log.info("Added Codex project trust." + (result.backup ? " Backup: " + result.backup : ""));
        }
      } catch {
        log.warn("Could not set Codex project trust. Continuing without it.");
      }
    });
    return pending;
  };
}
