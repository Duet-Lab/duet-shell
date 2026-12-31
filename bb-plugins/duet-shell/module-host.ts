// What the host entry does for Duet modules, apart from BB's wiring.

import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { DuetError } from "./duet-api.ts";
import { duetExecutableCandidates } from "./duet-intro.ts";
import type { HostAnswer, LoadedModule, ModuleTarget, RunOutcome, RunRequest } from "./module-contract.ts";
import { RUN_HOST_DEADLINE_MS } from "./module-contract.ts";
import { ANSWER_LIMIT_BYTES, runToCompletion, type Spawner } from "./module-runner.ts";
import {
  describeCommands,
  isModuleAddress,
  isModuleName,
  listCommands,
  locateModuleInIndex,
  mapModule,
  ModuleError,
  planRun,
  readIndex,
  verifyEnvironment,
  type Locate,
} from "./module-store.ts";

const execFileAsync = promisify(execFile);

const LEGACY_DUET_CORE_COMMON: Readonly<Record<string, string>> = {
  "duet-core:planning": "common:planning",
  "duet-core:save": "common:save",
  "duet-core:check": "common:check",
};

export type LiveIndex = () => Promise<ReadonlyMap<string, string> | null>;

/** Query installed `<bundle>:<module> -> @address` map from `duet module list --json` when `.duet/modules.json` is absent. */
export async function queryLiveModuleIndex(
  candidates: readonly string[] = duetExecutableCandidates(),
): Promise<Map<string, string> | null> {
  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ["module", "list", "--json"], {
        encoding: "utf-8",
        timeout: 10_000,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout) as { modules?: { name?: unknown; address?: unknown }[] };
      if (!Array.isArray(parsed?.modules)) continue;
      const map = new Map<string, string>();
      for (const row of parsed.modules) {
        if (typeof row?.name === "string" && typeof row?.address === "string" && isModuleName(row.name) && isModuleAddress(row.name, row.address)) {
          map.set(row.name, row.address);
        }
      }
      return map;
    } catch {
      // Try next binary candidate.
    }
  }
  return null;
}

function resolveLegacyModuleName(requested: string, index: ReadonlyMap<string, string>): string {
  const normalized = requested.normalize("NFC");
  if (index.has(normalized)) return normalized;
  const replacement = LEGACY_DUET_CORE_COMMON[normalized];
  return replacement && index.has(replacement) ? replacement : normalized;
}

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

async function target(
  request: ModuleTarget,
  duetDataPath: string,
  locate: Locate,
  liveIndex: LiveIndex = queryLiveModuleIndex,
) {
  const { environment } = await verifyEnvironment(request.environmentPath, duetDataPath);
  let index: Map<string, string> | null = null;
  try {
    index = await readIndex(environment);
  } catch (error) {
    if (!(error instanceof ModuleError && error.code === "missing")) {
      throw error;
    }
  }

  if (index !== null) {
    try {
      return { environment, module: await locateModuleInIndex(index, request.name, locate) };
    } catch (error) {
      const normalized = request.name.normalize("NFC");
      if (!(error instanceof ModuleError && (error.code === "missing" || error.code === "unknown_module") && normalized in LEGACY_DUET_CORE_COMMON)) {
        throw error;
      }
    }
  }

  const live = await liveIndex();
  if (!live) {
    throw new ModuleError(
      "missing",
      `No module index in ${environment} and \`duet module list\` could not be queried. Run \`duet module load ${request.name}\` directly.`,
    );
  }
  const effectiveName = resolveLegacyModuleName(request.name, live);
  return { environment, module: await locateModuleInIndex(live, effectiveName, locate) };
}

/** The module's map: where its files are on this machine and how large, never what they say. */
export function loadModule(
  request: ModuleTarget,
  duetDataPath: string,
  locate: Locate,
  liveIndex?: LiveIndex,
): Promise<HostAnswer<LoadedModule>> {
  return answer(async () => {
    const { module } = await target(request, duetDataPath, locate, liveIndex);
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
  liveIndex?: LiveIndex;
}): Promise<HostAnswer<RunOutcome>> {
  const { request } = args;
  return answer(async () => {
    const { environment, module } = await target(request, args.duetDataPath, args.locate, args.liveIndex);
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
