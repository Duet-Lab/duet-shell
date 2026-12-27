// Duet skill-modules as the machine that runs a thread sees them.
//
// Every Duet environment folder in BB carries `.duet/modules.json`
// (`{"modules": {"<name>": "<key>"}}`), and the modules themselves live in
// `<duetDataPath>/modules/<key>/<name>/`. A module is reached only by its exact
// name in the index of the environment it is asked from: never by a path, never
// by a name looked up across the whole store, and never through a symbolic link.

import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const MODULE_INDEX = join(".duet", "modules.json");
export const MODULE_ENTRY = "SKILL.md";
export const SCRIPTS_DIR = "scripts";

const KEY = /^[0-9a-f]{64}$/;
// Names as Duet writes them for agents and modules: Python's `\w[\w.-]*`, in NFC.
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u;
const MAX_ENTRY_BYTES = 1024 * 1024;
const MAX_INDEX_BYTES = 1024 * 1024;
const MAX_SNIFF_BYTES = 64 * 1024;

/** A refusal the agent can act on; the message is shown to it as is. */
export class ModuleError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function isModuleName(name: string): boolean {
  return NAME.test(name) && name === name.normalize("NFC");
}

/** A script name: a file name with an extension, or a folder name, never a path. */
export function isScriptName(name: string): boolean {
  return NAME.test(name) && name === name.normalize("NFC");
}

type Kind = "file" | "directory";

/** The entry itself, never what a link points to. */
async function entry(path: string, kind: Kind, what: string): Promise<void> {
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ModuleError("missing", `${what} does not exist: ${path}`);
    }
    throw error;
  }
  if (stats.isSymbolicLink()) {
    throw new ModuleError("symlink", `${what} is a symbolic link, which Duet does not follow: ${path}`);
  }
  if (kind === "file" ? !stats.isFile() : !stats.isDirectory()) {
    throw new ModuleError("not_" + kind, `${what} is not a ${kind}: ${path}`);
  }
}

/** The relative path segments from `from` down to `to`, or null if `to` is not below it. */
export function segmentsBelow(from: string, to: string): string[] | null {
  if (!isAbsolute(from) || !isAbsolute(to)) return null;
  const rel = relative(from, to);
  if (rel === "" || isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) return null;
  return rel.split(sep);
}

/** Where a Duet environment folder sits below Duet's data folder. */
export function isEnvironmentShape(parts: readonly string[]): boolean {
  return (
    parts.every((part) => part !== "" && part !== "." && part !== "..") &&
    ((parts.length === 2 && parts[0] === "agents") ||
      (parts.length === 5 && parts[0] === "workspaces" && parts[1] === "bb"))
  );
}

/**
 * Confirm that `environmentPath` is a Duet environment folder on this machine:
 * `<duetDataPath>/agents/<name>` or `<duetDataPath>/workspaces/bb/<code>/<ticket>/<name>`,
 * with no symbolic link below Duet's data folder. Returns the environment
 * folder and the real path of Duet's data folder.
 */
export async function verifyEnvironment(
  environmentPath: string,
  duetDataPath: string,
): Promise<{ environment: string; duetData: string }> {
  let duetData: string;
  try {
    duetData = await realpath(duetDataPath);
  } catch {
    throw new ModuleError("no_duet_data", `Duet's data folder does not exist on this machine: ${duetDataPath}`);
  }
  // BB may record the folder through the data folder as configured or as resolved.
  const parts =
    segmentsBelow(resolve(duetDataPath), resolve(environmentPath)) ?? segmentsBelow(duetData, resolve(environmentPath));
  if (parts === null || !isEnvironmentShape(parts)) {
    throw new ModuleError(
      "not_duet_environment",
      `The thread's environment is not a Duet agent folder (${environmentPath}). ` +
        "Duet modules are available only in threads started in a Duet agent's environment.",
    );
  }
  let current = duetData;
  for (const part of parts) {
    current = join(current, part);
    await entry(current, "directory", "The environment folder");
  }
  return { environment: current, duetData };
}

/** The environment's module index: names to keys, as written. */
export async function readIndex(environment: string): Promise<Map<string, string>> {
  await entry(join(environment, ".duet"), "directory", "The environment's .duet folder");
  const indexPath = join(environment, MODULE_INDEX);
  await entry(indexPath, "file", "The environment's module index");
  const raw = await readFile(indexPath);
  if (raw.byteLength > MAX_INDEX_BYTES) {
    throw new ModuleError("bad_index", `The module index is too large: ${indexPath}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new ModuleError("bad_index", `The module index is not valid JSON: ${indexPath}`);
  }
  const modules = (data as { modules?: unknown } | null)?.modules;
  if (typeof modules !== "object" || modules === null || Array.isArray(modules)) {
    throw new ModuleError("bad_index", `The module index has no "modules" object: ${indexPath}`);
  }
  const index = new Map<string, string>();
  for (const [name, key] of Object.entries(modules)) {
    if (!isModuleName(name) || typeof key !== "string" || !KEY.test(key)) {
      throw new ModuleError("bad_index", `The module index has an invalid entry "${name}": ${indexPath}`);
    }
    index.set(name, key);
  }
  return index;
}

export interface ModuleLocation {
  name: string;
  key: string;
  /** Real path of the module's folder, the base for its relative resources. */
  folder: string;
}

/** Find `name` in the environment's index and confirm its folder in the store. */
export async function locateModule(
  environment: string,
  duetData: string,
  requested: string,
): Promise<ModuleLocation> {
  const name = requested.normalize("NFC");
  if (!isModuleName(name)) {
    throw new ModuleError("bad_name", `"${name}" is not a module name. Pass the name exactly as the module catalog gives it, not a path.`);
  }
  const index = await readIndex(environment);
  const key = index.get(name);
  if (key === undefined) {
    const known = [...index.keys()].sort();
    throw new ModuleError(
      "unknown_module",
      `This environment has no module "${name}".` +
        (known.length > 0 ? ` Available: ${known.join(", ")}.` : " Its module index is empty."),
    );
  }
  let current = duetData;
  for (const part of ["modules", key, name]) {
    current = join(current, part);
    await entry(current, "directory", `The folder of module "${name}"`);
  }
  await entry(join(current, MODULE_ENTRY), "file", `The ${MODULE_ENTRY} of module "${name}"`);
  return { name, key, folder: current };
}

export async function readModuleEntry(module: ModuleLocation): Promise<string> {
  const path = join(module.folder, MODULE_ENTRY);
  const raw = await readFile(path);
  if (raw.byteLength > MAX_ENTRY_BYTES) {
    throw new ModuleError("too_large", `${MODULE_ENTRY} of module "${module.name}" is larger than 1 MiB.`);
  }
  return raw.toString("utf8");
}

async function head(path: string): Promise<string> {
  const raw = await readFile(path);
  return raw.subarray(0, MAX_SNIFF_BYTES).toString("utf8");
}

export type Runner = "python" | "deno" | "godot";

export interface ScriptCommand {
  script: string;
  runner: Runner;
  /** The first line of what the script says about itself, if anything. */
  summary: string | null;
}

const PEP723 = /^# \/\/\/ script\s*$/m;
const PY_MAIN = /^if\s+__name__\s*==\s*["']__main__["']\s*:/m;
const DENO_LINE = /^\/\/ deno run (.*)$/;

function pythonSummary(text: string): string | null {
  const body = text.replace(/^#![^\n]*\n/, "").replace(/^(#[^\n]*\n|\s*\n)*/, "");
  const doc = /^(?:[rRuU]?)("""|''')([\s\S]*?)(?:\1|$)/.exec(body);
  const first = doc?.[2].split("\n").map((line) => line.trim()).find(Boolean);
  return first ?? null;
}

function denoSummary(text: string): string | null {
  const lines = text.split("\n");
  for (const line of lines.slice(1)) {
    const match = /^\/\/\s?(.*)$/.exec(line);
    if (match === null) break;
    if (match[1].trim()) return match[1].trim();
  }
  return null;
}

function godotSummary(text: string): string | null {
  const match = /^config\/description\s*=\s*"((?:[^"\\]|\\.)*)"/m.exec(text);
  return match ? match[1].replace(/\\(.)/g, "$1").split("\n")[0] : null;
}

/** A Deno script's own first line: `// deno run <permissions> <script> [usage]`. */
export function denoPermissions(firstLine: string, script: string): string[] {
  const match = DENO_LINE.exec(firstLine.replace(/\r$/, ""));
  if (match === null) {
    throw new ModuleError(
      "no_permissions",
      `${script} does not declare its permissions: its first line must be "// deno run --allow-... ${script} ...".`,
    );
  }
  const tokens = match[1].trim().split(/\s+/);
  const at = tokens.indexOf(script);
  if (at === -1) {
    throw new ModuleError("no_permissions", `The first line of ${script} does not name ${script} after its permissions.`);
  }
  const flags = tokens.slice(0, at);
  for (const flag of flags) {
    if (!/^--(allow|deny)-[a-z-]+(=\S+)?$/.test(flag)) {
      throw new ModuleError(
        "bad_permissions",
        `The first line of ${script} has "${flag}"; only --allow-* and --deny-* permissions are accepted.`,
      );
    }
  }
  return flags;
}

/**
 * The module's commands: Python scripts that declare themselves runnable (a
 * PEP 723 header or a `__main__` guard), Deno scripts whose first line is their
 * run command, and Godot projects. Helpers they import are not commands.
 */
export async function listCommands(module: ModuleLocation): Promise<ScriptCommand[]> {
  const dir = join(module.folder, SCRIPTS_DIR);
  try {
    await entry(dir, "directory", "The scripts folder");
  } catch (error) {
    if (error instanceof ModuleError && error.code === "missing") return [];
    throw error;
  }
  const commands: ScriptCommand[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const item of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!isScriptName(item.name) || item.isSymbolicLink()) continue;
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      const project = join(path, "project.godot");
      const stats = await lstat(project).catch(() => null);
      if (stats?.isFile()) {
        commands.push({ script: item.name, runner: "godot", summary: godotSummary(await head(project)) });
      }
      continue;
    }
    if (!item.isFile()) continue;
    if (item.name.endsWith(".py")) {
      const text = await head(path);
      if (PEP723.test(text) || PY_MAIN.test(text)) {
        commands.push({ script: item.name, runner: "python", summary: pythonSummary(text) });
      }
    } else if (item.name.endsWith(".ts")) {
      const text = await head(path);
      if (DENO_LINE.test(text.split("\n")[0].replace(/\r$/, ""))) {
        commands.push({ script: item.name, runner: "deno", summary: denoSummary(text) });
      }
    }
  }
  return commands;
}

function denoUsage(text: string, script: string): string {
  const tokens = (DENO_LINE.exec(text.split("\n")[0].replace(/\r$/, ""))?.[1] ?? "").trim().split(/\s+/);
  const at = tokens.indexOf(script);
  return at === -1 ? "" : tokens.slice(at + 1).join(" ");
}

/** A short help text for the agent: how to run each command of the module. */
export async function describeCommands(module: ModuleLocation, commands: ScriptCommand[]): Promise<string> {
  if (commands.length === 0) return "";
  const lines = ["Commands (run with `bb duet run`):"];
  for (const command of commands) {
    let usage = "[args...]";
    if (command.runner === "deno") {
      const declared = denoUsage(await head(join(module.folder, SCRIPTS_DIR, command.script)), command.script);
      if (declared) usage = declared;
    }
    const call = `bb duet run ${module.name} ${command.script} -- ${usage}`;
    const kind = command.runner === "godot" ? " (opens a Godot window; returns when it closes)" : "";
    lines.push(`- \`${call}\`${kind}${command.summary ? ` — ${command.summary}` : ""}`);
  }
  return lines.join("\n");
}

export interface RunPlan {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * How to run `script` of `module` with the agent's `args`. The runner and its
 * flags come from the file alone; the agent's arguments go to the script only.
 */
export async function planRun(module: ModuleLocation, requested: string, args: readonly string[]): Promise<RunPlan> {
  const script = requested.normalize("NFC");
  if (!isScriptName(script)) {
    throw new ModuleError("bad_script", `"${script}" is not a script name. Pass a file name from the module's scripts folder, without folders.`);
  }
  const dir = join(module.folder, SCRIPTS_DIR);
  await entry(dir, "directory", `The scripts folder of module "${module.name}"`);
  const path = join(dir, script);
  const stats = await lstat(path).catch(() => null);
  if (stats === null) {
    const known = (await listCommands(module)).map((command) => command.script);
    throw new ModuleError(
      "unknown_script",
      `Module "${module.name}" has no script "${script}".` + (known.length > 0 ? ` Commands: ${known.join(", ")}.` : ""),
    );
  }
  if (stats.isSymbolicLink()) {
    throw new ModuleError("symlink", `Script "${script}" is a symbolic link, which Duet does not follow.`);
  }
  if (stats.isDirectory()) {
    await entry(join(path, "project.godot"), "file", `The project.godot of "${script}"`);
    return { command: "godot", args: ["--path", path, "--", ...args], env: {} };
  }
  if (!stats.isFile()) throw new ModuleError("bad_script", `"${script}" is not a file.`);
  if (script.endsWith(".py")) {
    return {
      command: "uv",
      args: ["run", "--no-project", "--script", path, ...args],
      env: { PYTHONDONTWRITEBYTECODE: "1", PYTHONPATH: module.folder },
    };
  }
  if (script.endsWith(".ts")) {
    const permissions = denoPermissions((await head(path)).split("\n")[0], script);
    return {
      command: "deno",
      args: ["run", "--no-prompt", "--no-config", ...permissions, path, ...args],
      env: {},
    };
  }
  throw new ModuleError("bad_script", `Duet runs only .py and .ts scripts and Godot project folders; "${script}" is neither.`);
}
