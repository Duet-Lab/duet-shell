// The contract between the server entry and the host entry for Duet modules.
// The server resolves the calling thread's environment through BB and passes
// its folder; the host confirms it on the machine that runs the thread.

import { defineRpcContract, type StandardSchemaV1 } from "@get-bb/plugin-sdk";

/** The longest a script may run: BB caps one host call at 30 minutes. */
export const RUN_LIMIT_MS = 30 * 60_000;
/** The host stops the script first, so the call ends with its own answer. */
export const RUN_HOST_DEADLINE_MS = RUN_LIMIT_MS - 30_000;

export interface ModuleTarget {
  environmentPath: string;
  name: string;
}

export interface FileFacts {
  path: string;
  bytes: number;
  /** Lines, counting a last line without a line feed. */
  lines: number;
}

/** A map of a module read in place: absolute paths and sizes, never the files' contents. */
export interface LoadedModule {
  name: string;
  /** The module's source folder, the base for relative paths in its text. */
  folder: string;
  entry: FileFacts;
  references: FileFacts[];
  /** Other public files: assets, templates, any other folder. Sizes only. */
  materials: { path: string; bytes: number }[];
  commands: string;
}

export interface RunRequest extends ModuleTarget {
  script: string;
  args: string[];
  /** BB's routing ids for `bb` called inside the script. */
  thread: { threadId: string; projectId: string | null; environmentId: string };
}

export type RunOutcome =
  | { kind: "exited"; exitCode: number; stdout: string; stderr: string; truncated: boolean }
  | { kind: "signaled"; signal: string; stdout: string; stderr: string; truncated: boolean }
  | { kind: "timed-out"; stdout: string; stderr: string; truncated: boolean }
  | { kind: "cancelled"; stdout: string; stderr: string; truncated: boolean }
  | { kind: "not-started"; message: string };

export type HostAnswer<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (value: unknown): value is string => typeof value === "string";

function check<T>(accepts: (value: unknown) => boolean, message: string): StandardSchemaV1<T, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "duet-shell",
      validate: (value) => (accepts(value) ? { value: value as T } : { issues: [{ message }] }),
    },
  };
}

function isTarget(value: unknown): value is ModuleTarget {
  return record(value) && text(value.environmentPath) && text(value.name);
}

function isRunRequest(value: unknown): value is RunRequest {
  if (!isTarget(value)) return false;
  const v = value as unknown as Record<string, unknown>;
  const thread = v.thread;
  return (
    text(v.script) &&
    Array.isArray(v.args) &&
    v.args.every(text) &&
    record(thread) &&
    text(thread.threadId) &&
    (thread.projectId === null || text(thread.projectId)) &&
    text(thread.environmentId)
  );
}

const isAnswer = (value: unknown) => record(value) && typeof value.ok === "boolean";

export const moduleHostContract = defineRpcContract({
  loadModule: {
    input: check<ModuleTarget>(isTarget, "expected { environmentPath, name }"),
    output: check<HostAnswer<LoadedModule>>(isAnswer, "expected a host answer"),
    experimental_retryable: true,
  },
  runScript: {
    input: check<RunRequest>(isRunRequest, "expected a run request"),
    output: check<HostAnswer<RunOutcome>>(isAnswer, "expected a host answer"),
  },
});
