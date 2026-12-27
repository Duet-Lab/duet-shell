// Run one module script to completion and collect what it printed.

import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import type { RunOutcome } from "./module-contract.ts";

/** Each stream keeps its last bytes; the host answer as a whole is fitted by `fitOutcome`. */
export const STREAM_LIMIT_BYTES = 3 * 1024 * 1024;
/** BB carries at most 8 MiB of JSON in one host answer; keep a margin for the envelope. */
export const ANSWER_LIMIT_BYTES = 7 * 1024 * 1024;

/** Drop the oldest output until the answer, as JSON, fits what BB carries. */
export function fitOutcome(outcome: RunOutcome, limit = ANSWER_LIMIT_BYTES): RunOutcome {
  if (outcome.kind === "not-started") return outcome;
  let fitted = outcome;
  while (Buffer.byteLength(JSON.stringify(fitted)) > limit) {
    const key = fitted.stdout.length >= fitted.stderr.length ? "stdout" : "stderr";
    const text = fitted[key];
    fitted = { ...fitted, [key]: text.slice(Math.ceil(text.length / 2)), truncated: true };
  }
  return fitted;
}
const KILL_GRACE_MS = 3_000;

export type Spawner = (request: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  detached: boolean;
}) => ChildProcess;

class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;
  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  push(chunk: Buffer) {
    this.chunks.push(chunk);
    this.size += chunk.byteLength;
    while (this.size > this.limit && this.chunks.length > 0) {
      const first = this.chunks[0];
      const excess = this.size - this.limit;
      this.truncated = true;
      if (first.byteLength <= excess) {
        this.chunks.shift();
        this.size -= first.byteLength;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.size -= excess;
      }
    }
  }
  text() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

/** Stop the process and everything it started. */
export function killTree(child: ChildProcess, platform = process.platform) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {});
    return;
  }
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, name);
    } catch {
      try {
        child.kill(name);
      } catch {
        // Already gone.
      }
    }
  };
  signal("SIGTERM");
  const timer = setTimeout(() => signal("SIGKILL"), KILL_GRACE_MS);
  timer.unref();
  child.once("close", () => clearTimeout(timer));
}

export function runToCompletion(args: {
  spawner: Spawner;
  command: string;
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  deadlineMs: number;
  signal: AbortSignal;
  limit?: number;
}): Promise<RunOutcome> {
  return new Promise((resolve) => {
    if (args.signal.aborted) {
      resolve({ kind: "not-started", message: "The run was cancelled before it started." });
      return;
    }
    let child: ChildProcess;
    try {
      child = args.spawner({
        command: args.command,
        args: args.argv,
        cwd: args.cwd,
        env: args.env,
        // A process group of its own, so cancellation reaches what the script starts.
        detached: process.platform !== "win32",
      });
    } catch (error) {
      resolve({ kind: "not-started", message: startFailure(args.command, error) });
      return;
    }
    const stdout = new Tail(args.limit ?? STREAM_LIMIT_BYTES);
    const stderr = new Tail(args.limit ?? STREAM_LIMIT_BYTES);
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const stop = () => {
      cancelled = !timedOut;
      killTree(child);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, args.deadlineMs);
    args.signal.addEventListener("abort", stop, { once: true });
    const finish = (outcome: RunOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      args.signal.removeEventListener("abort", stop);
      resolve(fitOutcome(outcome));
    };
    child.once("error", (error) => {
      if (child.pid === undefined) finish({ kind: "not-started", message: startFailure(args.command, error) });
    });
    child.once("close", (code, signalName) => {
      const output = { stdout: stdout.text(), stderr: stderr.text(), truncated: stdout.truncated || stderr.truncated };
      // A runner that forwards the stop signal exits with a code of its own; what stopped it decides.
      if (timedOut) finish({ kind: "timed-out", ...output });
      else if (cancelled) finish({ kind: "cancelled", ...output });
      else if (code === null) finish({ kind: "signaled", signal: signalName ?? "unknown", ...output });
      else finish({ kind: "exited", exitCode: code, ...output });
    });
  });
}

const INSTALL: Readonly<Record<string, string>> = {
  uv: "Install uv: https://docs.astral.sh/uv/getting-started/installation/",
  deno: "Install Deno: https://docs.deno.com/runtime/getting_started/installation/",
  godot: "Install Godot and put `godot` on PATH: https://godotengine.org/download",
};

function startFailure(command: string, error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT") {
    return `\`${command}\` is not installed or not on PATH on this machine. ${INSTALL[command] ?? ""}`.trim();
  }
  return `Could not start \`${command}\`: ${error instanceof Error ? error.message : String(error)}`;
}
