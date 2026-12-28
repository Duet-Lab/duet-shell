import spawn from "cross-spawn";
import { lstat, mkdtemp, readFile, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, win32 } from "node:path";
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

// Only these diagnostics may reach a caller or the log. Raw RPC replies and
// parser errors can include the contents of the user's configuration.
class TrustFailure extends Error {}
class VersionConflict extends TrustFailure {}

async function backup(file: string, temp: string) {
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!info) return;
  if (!info.isFile()) throw new TrustFailure("The Codex user configuration is not a regular file; refusing to write through a link.");
  const bytes = await readFile(file);
  const copy = join(await mkdtemp(join(temp, "duet-codex-")), "config.toml");
  await writeFile(copy, bytes, { mode: 0o600, flag: "wx" });
  return copy;
}

type CodexOptions = { env?: NodeJS.ProcessEnv; temp?: string; cwd?: string };

// Use Codex's user layer and optimistic write API. Never interpolate a path
// into a TOML key, a command line, or the dotted config keyPath.
export async function trustCodexDirectory(directory: string, options: CodexOptions = {}) {
  if (!isAbsolute(directory) || await realpath(directory) !== directory) {
    throw new TrustFailure("Expected a canonical environment directory.");
  }
  const child = spawn("codex", ["app-server"], {
    cwd: options.cwd ?? homedir(), env: options.env ?? process.env,
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout! });
  const replies = lines[Symbol.asyncIterator]();
  let stopped = false;
  let failure: TrustFailure | undefined;
  function stop(reason?: string) {
    if (stopped) return;
    stopped = true;
    if (reason) failure = new TrustFailure(reason);
    lines.close();
    child.stdin!.end();
    child.kill();
  }
  child.on("error", (error: NodeJS.ErrnoException) => {
    const reason = error.code === "ENOENT" ? "Codex CLI not found on PATH." : "Cannot start codex app-server.";
    // On Windows a missing executable is reported only when its shell exits, after the
    // pipes have closed and another reason may have been recorded. It is the real one.
    if (stopped) failure = new TrustFailure(reason);
    else stop(reason);
  });
  // The process has ended and has reported a failure to start, if it had one,
  // or the deadline has passed: a process that won't end doesn't hold the caller.
  let finish = () => {};
  const ended = new Promise<void>(resolve => {
    finish = resolve;
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
  child.stdin!.on("error", () => stop("Codex closed the input stream."));
  const timer = setTimeout(() => {
    stop("Codex did not respond within 3.5 seconds.");
    finish();
  }, 3500);
  let seq = 0;
  async function call(method: string, params: object) {
    if (stopped) throw failure ?? new TrustFailure("Codex stopped unexpectedly.");
    const id = ++seq;
    child.stdin!.write(JSON.stringify({ id, method, params }) + "\n");
    for (;;) {
      const line = await replies.next();
      if (line.done) {
        await ended;
        throw failure ?? new TrustFailure(`Codex exited before answering ${method}.`);
      }
      const response = JSON.parse(line.value);
      if (response.id !== id) continue;
      // Responses can include private configuration. Do not log raw errors.
      if (method === "config/batchWrite" &&
          response.error?.data?.config_write_error_code === "configVersionConflict")
        throw new VersionConflict("The Codex user configuration changed during the update.");
      if (response.error) throw new TrustFailure(`Codex rejected ${method}.`);
      return response.result;
    }
  }
  try {
    await call("initialize", { clientInfo: { name: "duet-shell", version: "1" } });
    child.stdin!.write('{"method":"initialized"}\n');
    const readUser = async () => {
      const result = await call("config/read", { includeLayers: true });
      const layer: UserLayer | undefined = result.layers?.find((l: UserLayer) => l.name.type === "user");
      if (!layer?.version || !isAbsolute(layer.name.file)) throw new TrustFailure("Missing Codex user layer.");
      return layer;
    };
    async function update() {
      const user = await readUser();
      const action = trustAction(user.config.projects ?? {}, directory);
      if (action !== "add") return { status: action };
      const copy = await backup(user.name.file, options.temp ?? tmpdir()).catch((error) => {
        if (error instanceof TrustFailure) throw error;
        throw new TrustFailure("Could not back up the Codex user configuration.");
      });
      const write = await call("config/batchWrite", {
        expectedVersion: user.version,
        edits: [{ keyPath: "projects", mergeStrategy: "upsert",
          value: { [directory]: { trust_level: "trusted" } } }],
      }).catch(async (error: unknown) => {
        // A version conflict guarantees that this attempt did not write.
        // Keep the recovery copy for ambiguous failures such as a lost reply.
        if (error instanceof VersionConflict && copy) {
          await unlink(copy);
          await rmdir(dirname(copy));
        }
        throw error;
      });
      if (write.status !== "ok") throw new TrustFailure("Codex did not confirm the update.");
      const updated = await readUser();
      if (updated.name.file !== user.name.file || trustAction(updated.config.projects ?? {}, directory) !== "trusted")
        throw new TrustFailure("Codex did not return the expected trust entry.");
      return { status: "added" as const, backup: copy };
    }
    try {
      return await update();
    } catch (error) {
      if (!(error instanceof VersionConflict)) throw error;
      // Re-evaluate a concurrent denial before writing against the new version.
      return await update();
    }
  } finally {
    clearTimeout(timer);
    stop();
  }
}

// Both entry points share the queue. Never let a failed CLI request poison
// the next one. The composer doesn't yet know which provider will be used.
export function codexTrust(
  log: { info(message: string): void; warn(message: string): void },
  trust = trustCodexDirectory,
) {
  let pending = Promise.resolve();
  return (directory: string, policy: "required" | "best-effort") => {
    const request = pending.then(async () => {
      const result = await trust(directory).catch((error: unknown) => {
        const reason = error instanceof TrustFailure ? error.message : "Could not read a valid Codex response.";
        throw new Error(`Cannot confirm Codex trust for ${directory}. ${reason}`);
      });
      if (result.status === "declined")
        throw new Error(`Codex explicitly distrusts ${directory}. The denial was preserved.`);
      if (result.status === "added")
        log.info("Added Codex project trust." + (result.backup ? " Backup: " + result.backup : ""));
    });
    pending = request.catch((error: Error) => {
      log.warn(error.message);
    });
    return policy === "required" ? request : pending;
  };
}
