// What the host entry does for Duet modules, apart from BB's wiring.

import { isAbsolute } from "node:path";
import { DuetError } from "./duet-api.ts";
import type { HostAnswer, LoadedModule, ModuleTarget, RunOutcome, RunRequest } from "./module-contract.ts";
import { RUN_HOST_DEADLINE_MS } from "./module-contract.ts";
import { ANSWER_LIMIT_BYTES, runToCompletion, type Spawner } from "./module-runner.ts";
import {
  describeCommands,
  listCommands,
  locateModule,
  mapModule,
  ModuleError,
  planRun,
  verifyEnvironment,
  type Locate,
} from "./module-store.ts";

/** Expand whole arguments and option values only. Never tokenize or evaluate shell text. */
export async function moduleArguments(argv: readonly string[], locate: Locate): Promise<string[]> {
  const result = [...argv];
  const pending: { index: number; prefix: string; address: string }[] = [];
  for (const [index, arg] of argv.entries()) {
    const prefix = /^--?[^=\s]+=(?=@)/u.exec(arg)?.[0] ?? "";
    const value = arg.slice(prefix.length);
    if (!value.startsWith("@") || value === "@") continue;
    if (value.startsWith("@@")) result[index] = prefix + value.slice(1);
    else pending.push({ index, prefix, address: value });
  }
  if (!pending.length) return result;
  const paths = await locate(pending.map(item => item.address));
  for (const [i, { index, prefix, address }] of pending.entries()) {
    const found = paths[i];
    if (!found || found.address !== address.trim().normalize("NFC")) {
      throw new ModuleError("invalid_resolution", `Duet did not return a matching path for ${address}.`);
    }
    if ("error" in found) throw new ModuleError(found.code, `${address}: ${found.error} Use @@ for a literal @.`);
    if (typeof found.path !== "string" || !isAbsolute(found.path)) {
      throw new ModuleError("invalid_resolution", `Duet did not return an absolute path for ${address}.`);
    }
    // The path may be the destination of a file the script is about to create.
    result[index] = prefix + found.path;
  }
  return result;
}

async function answer<T>(work: () => Promise<T>): Promise<HostAnswer<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (error instanceof ModuleError) return { ok: false, code: error.code, message: error.message };
    if (error instanceof DuetError) return { ok: false, code: "resolve_failed", message: error.message };
    throw error;
  }
}

async function target(request: ModuleTarget, duetDataPath: string, locate: Locate) {
  const { environment } = await verifyEnvironment(request.environmentPath, duetDataPath);
  return { environment, module: await locateModule(environment, request.name, locate) };
}

/** The module's map: where its files are on this machine and how large, never what they say. */
export function loadModule(request: ModuleTarget, duetDataPath: string, locate: Locate): Promise<HostAnswer<LoadedModule>> {
  return answer(async () => {
    const { module } = await target(request, duetDataPath, locate);
    const [map, commands] = await Promise.all([mapModule(module), listCommands(module)]);
    const loaded: LoadedModule = {
      name: module.name,
      folder: module.folder,
      ...map,
      commands: await describeCommands(module, commands),
    };
    const size = Buffer.byteLength(JSON.stringify(loaded));
    if (size > ANSWER_LIMIT_BYTES) {
      const files = 1 + map.references.length + map.materials.length;
      throw new ModuleError(
        "too_large",
        `The map of module "${module.name}" (${files} files, ${size} bytes) is larger than one BB host answer carries ` +
          `(${ANSWER_LIMIT_BYTES} bytes). Move files the agent does not open into tests/, spec/ or scripts/ of ${module.folder}.`,
      );
    }
    return loaded;
  });
}

export function runScript(args: {
  request: RunRequest;
  duetDataPath: string;
  locate: Locate;
  spawner: Spawner;
  signal: AbortSignal;
  baseEnv?: NodeJS.ProcessEnv;
  deadlineMs?: number;
}): Promise<HostAnswer<RunOutcome>> {
  const { request } = args;
  return answer(async () => {
    const { environment, module } = await target(request, args.duetDataPath, args.locate);
    const argv = await moduleArguments(request.args, args.locate);
    const plan = await planRun(module, request.script, argv);
    const env: NodeJS.ProcessEnv = {
      ...(args.baseEnv ?? process.env),
      ...plan.env,
      // Routing for `bb` inside the script; BB's own credentials stay with BB.
      BB_THREAD_ID: request.thread.threadId,
      BB_ENVIRONMENT_ID: request.thread.environmentId,
      ...(request.thread.projectId === null ? {} : { BB_PROJECT_ID: request.thread.projectId }),
    };
    return runToCompletion({
      spawner: args.spawner,
      command: plan.command,
      argv: plan.args,
      // Alpha paths were expanded here on the thread's host, not on the BB server.
      cwd: environment,
      env,
      deadlineMs: args.deadlineMs ?? RUN_HOST_DEADLINE_MS,
      signal: args.signal,
    });
  });
}
