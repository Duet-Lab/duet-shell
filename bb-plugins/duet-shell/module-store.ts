// Duet skill-modules as the machine that runs a thread sees them.
//
// Every Duet environment folder in BB carries `.duet/modules.json`
// (`{"modules": {"<bundle>:<name>": "@<Project>/instructions/<bundle>/modules/<name>"}}`).
// A module is read and run in place, in its bundle's source folder, which the
// local Duet resolves from that alpha path. A module is reached only by its
// exact name in the index of the environment it is asked from: never by a path
// the agent gives, never by a name looked up elsewhere, and never through a
// symbolic link inside the project (the project folder itself may sit behind one).

import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { hostname } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PathResult } from "./duet-api.ts";
import type { FileFacts } from "./module-contract.ts";

export const MODULE_INDEX = join(".duet", "modules.json");
/** Exactly one entry, read as written. */
export const ENTRY_FILES = ["main.md", "SKILL.md"] as const;
export const SCRIPTS_DIR = "scripts";
export const REFERENCES_DIR = "references";

// Names as Duet writes them for agents and modules: Python's `\w[\w.-]*`, in NFC.
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u;
const MAX_INDEX_BYTES = 1024 * 1024;
const MAX_SNIFF_BYTES = 64 * 1024;
/** Folders the map leaves out: scripts are shown as commands; the rest is for the module's authors. */
const UNLISTED_TOP = new Set([SCRIPTS_DIR, "tests", "evals", "spec", "parts"]);
/** Tool caches anywhere in the module; dot-entries are left out as well. */
const UNLISTED_ANYWHERE = new Set(["__pycache__", "node_modules"]);

export type Locate = (addresses: readonly string[]) => Promise<PathResult[]>;

/** A refusal the agent can act on; the message is shown to it as is. */
export class ModuleError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function isModuleName(name: string): boolean {
  const parts = name.split(":");
  return parts.length === 2 && parts.every(part => NAME.test(part)) && name === name.normalize("NFC");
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

/** The source folder of `<bundle>:<name>`, as Duet's builder must write it. */
function sourceSegments(name: string): string[] {
  const [bundle, module] = name.split(":");
  return ["instructions", bundle, "modules", module];
}

/** `@<Project>/instructions/<bundle>/modules/<name>`, with nothing else in the address. */
export function isModuleAddress(name: string, address: string): boolean {
  if (address !== address.normalize("NFC") || !address.startsWith("@")) return false;
  const [head, ...rest] = address.slice(1).split("/");
  return (
    head !== "" && head !== "." && head !== ".." && !/[\\\p{Cc}]/u.test(head) &&
    rest.join("/") === sourceSegments(name).join("/")
  );
}

/** The environment's module index: full names to alpha paths of their source folders, as written. */
export async function readIndex(environment: string): Promise<Map<string, string>> {
  const indexPath = join(environment, MODULE_INDEX);
  let raw: Buffer;
  try {
    await entry(join(environment, ".duet"), "directory", "The environment's .duet folder");
    await entry(indexPath, "file", "The environment's module index");
    raw = await readFile(indexPath);
  } catch (error) {
    if (error instanceof ModuleError && error.code === "missing") {
      throw new ModuleError("missing", `No module index at ${indexPath}. Redeploy this agent's instructions.`);
    }
    throw error;
  }
  if (raw.byteLength > MAX_INDEX_BYTES) {
    throw new ModuleError("bad_index", `The module index is too large: ${indexPath}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new ModuleError("bad_index", `Invalid JSON in ${indexPath}. Redeploy this agent's instructions.`);
  }
  const modules = (data as { modules?: unknown } | null)?.modules;
  if (typeof modules !== "object" || modules === null || Array.isArray(modules)) {
    throw new ModuleError("bad_index", `Missing "modules" object in ${indexPath}. Redeploy this agent's instructions.`);
  }
  const index = new Map<string, string>();
  for (const [name, address] of Object.entries(modules)) {
    if (NAME.test(name) || (typeof address === "string" && /^[0-9a-f]{64}$/.test(address))) {
      throw new ModuleError(
        "bad_index",
        `Outdated module index at ${indexPath}: "${name}" is not mapped from <bundle>:<module> to its source folder. ` +
          "Redeploy this agent's instructions before retrying.",
      );
    }
    if (!isModuleName(name)) {
      throw new ModuleError("bad_index", `Invalid module name "${name}" in ${indexPath}. Redeploy this agent's instructions.`);
    }
    if (typeof address !== "string" || !isModuleAddress(name, address)) {
      throw new ModuleError(
        "bad_index",
        `Module "${name}" in ${indexPath} must point to @<Project>/${sourceSegments(name).join("/")}, ` +
          `not ${JSON.stringify(address)}. Redeploy this agent's instructions.`,
      );
    }
    index.set(name, address);
  }
  return index;
}

export interface ModuleLocation {
  name: string;
  /** The alpha path of the module's source folder, from the environment's index. */
  address: string;
  /** Absolute path of the source folder on this machine, the base for its relative resources. */
  folder: string;
  /** The module's entry file name in that folder. */
  entry: (typeof ENTRY_FILES)[number];
}

/** Find `name` in the environment's index, resolve its source folder here, and confirm it. */
export async function locateModule(environment: string, requested: string, locate: Locate): Promise<ModuleLocation> {
  const index = await readIndex(environment);
  return locateModuleInIndex(index, requested, locate);
}

/** Resolve `requested` from a preloaded `<bundle>:<module> -> @address` map and confirm its source folder. */
export async function locateModuleInIndex(
  index: ReadonlyMap<string, string>,
  requested: string,
  locate: Locate,
): Promise<ModuleLocation> {
  const name = requested.normalize("NFC");
  const address = index.get(name);
  if (address === undefined) {
    const known = [...index.keys()].sort();
    const leaf = name.split(":").at(-1);
    const matches = leaf ? known.filter(id => id.endsWith(":" + leaf)) : [];
    const hint = matches.length === 1 && NAME.test(name)
      ? `Use "${matches[0]}" instead.`
      : matches.length > 0
        ? `Check the intended bundle. Matching modules: ${matches.join(", ")}.`
        : known.length
          ? `Available: ${known.join(", ")}.`
          : "This environment has no modules.";
    if (!isModuleName(name)) {
      throw new ModuleError("bad_name", `Invalid module name ${JSON.stringify(name)}. Expected <bundle>:<module>, not a short name or path. ${hint}`);
    }
    throw new ModuleError("unknown_module", `This environment has no module "${name}". ${hint}`);
  }
  const where = `on this machine (${hostname()})`;
  const [found] = await locate([address]);
  if (!found || found.address.normalize("NFC") !== address) {
    throw new ModuleError("invalid_resolution", `Duet did not return a matching path for ${address} (module "${name}").`);
  }
  if ("error" in found) {
    throw new ModuleError(found.code, `Module "${name}": Duet cannot resolve ${address} ${where}: ${found.error}`);
  }
  if (typeof found.path !== "string" || !isAbsolute(found.path) || typeof found.root !== "string" || !isAbsolute(found.root)) {
    throw new ModuleError("invalid_resolution", `Duet did not return an absolute path for ${address} (module "${name}").`);
  }
  const below = segmentsBelow(found.root, found.path);
  const expected = sourceSegments(name);
  if (below === null || below.map(part => part.normalize("NFC")).join("/") !== expected.join("/")) {
    throw new ModuleError(
      "outside_project",
      `Duet resolved ${address} to ${found.path}, which is not ${expected.join("/")} inside its project folder ${found.root}.`,
    );
  }
  if (!found.exists) {
    throw new ModuleError(
      "missing",
      `The source folder of module "${name}" (${address}) does not exist ${where}: ${found.path}. ` +
        "Check that the project is synced to this machine, or redeploy this agent's instructions.",
    );
  }
  // The project folder may be reached through a link (a synced drive); nothing below it may be one.
  let folder = found.root;
  for (const part of below) {
    folder = join(folder, part);
    await entry(folder, "directory", `The source folder of module "${name}"`);
  }
  const present: (typeof ENTRY_FILES)[number][] = [];
  for (const file of ENTRY_FILES) {
    const stats = await lstat(join(folder, file)).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stats === null) continue;
    await entry(join(folder, file), "file", `The ${file} of module "${name}"`);
    present.push(file);
  }
  if (present.length !== 1) {
    throw new ModuleError(
      present.length ? "ambiguous_entry" : "missing",
      present.length
        ? `Module "${name}" has both main.md and SKILL.md in ${folder}; a module has exactly one entry file.`
        : `Module "${name}" has neither main.md nor SKILL.md in ${folder}.`,
    );
  }
  return { name, address, folder, entry: present[0] };
}

export interface ModuleMap {
  entry: FileFacts;
  references: FileFacts[];
  materials: { path: string; bytes: number }[];
}

/** Line feeds, plus one for a last line without one. */
export function countLines(raw: Uint8Array): number {
  let lines = 0;
  for (const byte of raw) if (byte === 0x0a) lines++;
  return raw.byteLength > 0 && raw[raw.byteLength - 1] !== 0x0a ? lines + 1 : lines;
}

async function facts(path: string): Promise<FileFacts> {
  const raw = await readFile(path);
  return { path, bytes: raw.byteLength, lines: countLines(raw) };
}

/**
 * What the agent can open in the module: its entry file, the references it
 * reads, and the other public files it uses (assets, templates, any other
 * folder), all as absolute paths. Scripts, tests, evals, spec, caches and
 * dot-entries are left out; a symbolic link is an error, never followed.
 */
export async function mapModule(module: ModuleLocation): Promise<ModuleMap> {
  const references: FileFacts[] = [];
  const materials: ModuleMap["materials"] = [];
  const walk = async (dir: string, top: string | null): Promise<void> => {
    const items = await readdir(dir, { withFileTypes: true });
    for (const item of items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = join(dir, item.name);
      if (item.name.startsWith(".") || UNLISTED_ANYWHERE.has(item.name)) continue;
      if (top === null && (UNLISTED_TOP.has(item.name) || (ENTRY_FILES as readonly string[]).includes(item.name))) continue;
      if (item.isSymbolicLink()) {
        throw new ModuleError("symlink", `Module "${module.name}" contains a symbolic link, which Duet does not follow: ${path}`);
      }
      if (item.isDirectory()) {
        await walk(path, top ?? item.name);
        continue;
      }
      if (!item.isFile()) {
        throw new ModuleError("not_file", `Module "${module.name}" contains something that is neither a file nor a folder: ${path}`);
      }
      if (top === REFERENCES_DIR) references.push(await facts(path));
      else materials.push({ path, bytes: (await lstat(path)).size });
    }
  };
  const entryFacts = await facts(join(module.folder, module.entry));
  await walk(module.folder, null);
  return { entry: entryFacts, references, materials };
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
    throw new ModuleError("bad_script", `Invalid script name ${JSON.stringify(script)}. See bb duet load-module ${module.name} for the script names.`);
  }
  const dir = join(module.folder, SCRIPTS_DIR);
  try {
    await entry(dir, "directory", `The scripts folder of module "${module.name}"`);
  } catch (error) {
    if (error instanceof ModuleError && error.code === "missing") {
      throw new ModuleError("unknown_script", `Module "${module.name}" has no scripts. Check the module name.`);
    }
    throw error;
  }
  const path = join(dir, script);
  const stats = await lstat(path).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stats === null) {
    const known = (await listCommands(module)).map((command) => command.script);
    throw new ModuleError(
      "unknown_script",
      `Module "${module.name}" has no script "${script}".` + (known.length > 0 ? ` Commands: ${known.join(", ")}.` : " This module has no runnable commands."),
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
