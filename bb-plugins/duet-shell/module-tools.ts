// `bb duet load-module` and `bb duet run`.
//
// The CLI supplies the calling thread, the thread's
// environment names the folder and the machine, and the host entry on that
// machine confirms the folder is a Duet environment before it reads the
// environment's module index. The index maps each name to the alpha path of the
// module's source folder, which the Duet on that machine resolves; modules are
// read and run there in place. The agent supplies names only.
//
// Limits, all from BB's plugin API (0.52):
// - `bb duet` commands learn the calling thread from the CLI request, which BB
//   does not verify; that thread routes the call and is not an isolation
//   boundary.
// - A run is one host call: at most 30 minutes, output returned when the script
//   ends (the last part only, if it is longer than one host answer carries), no
//   stdin. Cancelling or timing out stops the script's whole process tree.
// - The agent's own shell tool also bounds a run; long scripts go to background.
// - The script runs in the thread's environment folder; paths come as arguments.
// - `bb` inside a script gets BB_THREAD_ID, BB_PROJECT_ID and BB_ENVIRONMENT_ID
//   for routing, without a thread token: BB sees an unverified CLI caller.
// - A Godot window keeps the call open until it is closed.
// - A load is one host call too: the map, not the module's text, must fit in one answer.

import {
  cliCommand,
  PluginCliError,
  type BbPluginApi,
  type ExperimentalHostClient,
} from "@get-bb/plugin-sdk";
import {
  moduleHostContract,
  RUN_LIMIT_MS,
  type HostAnswer,
  type LoadedModule,
  type RunOutcome,
} from "./module-contract.ts";

type Sdk = Pick<BbPluginApi["sdk"], "threads" | "environments">;
type HostClient = ExperimentalHostClient<typeof moduleHostContract>;

interface ThreadEnvironment {
  threadId: string;
  projectId: string | null;
  environmentId: string;
  path: string;
  hostId: string;
}

export class ModuleToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** The environment BB runs the thread in: its folder and its machine. */
export async function threadEnvironment(sdk: Sdk, threadId: string, signal?: AbortSignal): Promise<ThreadEnvironment> {
  const thread = await sdk.threads.get({ threadId, signal });
  const environmentId = thread.environmentId;
  if (!environmentId) throw new ModuleToolError("no_environment", "This thread has no environment, so it has no Duet modules.");
  const environment = await sdk.environments.get({ environmentId, signal });
  if (!environment.path || !environment.hostId) {
    throw new ModuleToolError("no_environment", "This thread's environment has no folder on a machine, so it has no Duet modules.");
  }
  return {
    threadId,
    projectId: thread.projectId ?? null,
    environmentId,
    path: environment.path,
    hostId: environment.hostId,
  };
}

function unwrap<T>(answer: HostAnswer<T>): T {
  if (!answer.ok) throw new ModuleToolError(answer.code, answer.message);
  return answer.value;
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The module's map as the agent reads it: paths and sizes, never the files' contents. */
export function formatModule(module: LoadedModule): string {
  const { entry } = module;
  const parts = [
    `Module: ${module.name}`,
    `Folder: ${module.folder}`,
    `Entry: ${entry.path} (${plural(entry.bytes, "byte")}, ${plural(entry.lines, "line")})`,
    `Read the whole entry file in order, from its first line to line ${entry.lines}, before acting on it; ` +
      "if your reader truncates, continue in chunks. Relative paths in it start in the Folder printed above.",
  ];
  if (module.references.length) {
    parts.push("", "References (read when the entry file says so):");
    for (const file of module.references) {
      parts.push(`- ${file.path} (${plural(file.bytes, "byte")}, ${plural(file.lines, "line")})`);
    }
  }
  if (module.materials.length) {
    parts.push("", "Files (assets, templates and other materials the entry file names):");
    for (const file of module.materials) parts.push(`- ${file.path} (${plural(file.bytes, "byte")})`);
  }
  if (module.commands) parts.push("", module.commands);
  return parts.join("\n") + "\n";
}

async function loadFor(
  sdk: Sdk,
  host: Pick<HostClient, "call">,
  threadId: string,
  name: string,
  signal?: AbortSignal,
): Promise<LoadedModule> {
  const environment = await threadEnvironment(sdk, threadId, signal);
  return unwrap(
    await host.call("loadModule", { environmentPath: environment.path, name }, { hostId: environment.hostId, signal }),
  );
}

function cliFailure(error: unknown): never {
  if (error instanceof PluginCliError) throw error;
  if (error instanceof ModuleToolError) throw new PluginCliError(error.message, { code: "invalid_value" });
  throw error;
}

function callingThread(threadId: string | undefined): string {
  if (!threadId) {
    throw new PluginCliError("Run this from a BB thread: Duet modules belong to the thread's environment.", {
      code: "invalid_value",
    });
  }
  return threadId;
}

/** How a finished run reads on the command line. */
export function runResult(outcome: RunOutcome, script: string): { exitCode: number; stdout?: string; stderr?: string } {
  if (outcome.kind === "not-started") return { exitCode: 127, stderr: outcome.message + "\n" };
  const note = (line: string) => (outcome.stderr && !outcome.stderr.endsWith("\n") ? "\n" : "") + line + "\n";
  let stderr = outcome.stderr;
  if (outcome.truncated) stderr += note("bb duet run: output was longer than the limit; only its end is shown.");
  if (outcome.kind === "timed-out") {
    stderr += note(`bb duet run: ${script} ran past the ${RUN_LIMIT_MS / 60_000}-minute limit and was stopped.`);
    return { exitCode: 124, stdout: outcome.stdout, stderr };
  }
  if (outcome.kind === "cancelled") {
    stderr += note(`bb duet run: ${script} was cancelled and stopped.`);
    return { exitCode: 130, stdout: outcome.stdout, stderr };
  }
  if (outcome.kind === "signaled") {
    stderr += note(`bb duet run: ${script} was stopped by ${outcome.signal}.`);
    return { exitCode: 128, stdout: outcome.stdout, stderr };
  }
  return { exitCode: outcome.exitCode, stdout: outcome.stdout, stderr };
}

export function moduleCliCommands(sdk: Sdk, host: Pick<HostClient, "call">) {
  return {
    "load-module": cliCommand({
      summary: "Print where one of this thread's Duet modules lies: its entry file, references, files and commands.",
      description:
        "Use <bundle>:<module> from this thread's catalog. Prints absolute paths with sizes on the thread's machine, " +
        "not the module's text: read the entry file whole. Relative paths start in the printed folder. " +
        "Example: bb duet load-module writing:notes",
      positionals: [{ name: "module", description: "Full name from the catalog: <bundle>:<module>.", required: true }],
      async run({ positionals }, { threadId, signal }) {
        try {
          const loaded = await loadFor(sdk, host, callingThread(threadId), positionals.module, signal);
          return { exitCode: 0, stdout: formatModule(loaded) };
        } catch (error) {
          cliFailure(error);
        }
      },
    }),
    run: cliCommand({
      summary: "Run a script of one of this thread's Duet modules on the thread's machine.",
      description:
        "The script is a file name from the module's scripts folder (.py with uv, .ts with Deno and the permissions " +
        "its first line declares) or a Godot project folder there. Arguments after -- go to the script, which runs in " +
        "the thread's environment folder. Pass absolute paths or Duet alpha paths. The thread's machine " +
        "resolves @Project/file and --path=@Project/file before launch. Use @@ for a literal leading @. There is no stdin. " +
        `Output is shown when the script ends; a run is stopped after ${RUN_LIMIT_MS / 60_000} minutes, ` +
        "and a Godot window keeps it open until closed. Give your shell command a long enough timeout or run it in the background. " +
        "Example: bb duet run writing:notes build.py -- --root @ABC007",
      positionals: [
        { name: "module", description: "Full name from the catalog: <bundle>:<module>.", required: true },
        { name: "script", description: "A file name in the module's scripts folder, or a Godot project folder there.", required: true },
      ],
      passthrough: true,
      async run({ positionals, passthrough }, { threadId, signal }) {
        try {
          const environment = await threadEnvironment(sdk, callingThread(threadId), signal);
          const outcome = unwrap(
            await host.call(
              "runScript",
              {
                environmentPath: environment.path,
                name: positionals.module,
                script: positionals.script,
                args: [...passthrough],
                thread: {
                  threadId: environment.threadId,
                  projectId: environment.projectId,
                  environmentId: environment.environmentId,
                },
              },
              { hostId: environment.hostId, signal, timeoutMs: RUN_LIMIT_MS },
            ),
          );
          return runResult(outcome, positionals.script);
        } catch (error) {
          if (signal?.aborted) {
            throw new PluginCliError("bb duet run was cancelled; the script was stopped.", { code: "invalid_value" });
          }
          cliFailure(error);
        }
      },
    }),
  };
}
