import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { getPointerPath, readDuetPointer } from "./duet-connection.ts";

/**
 * Bundled fallback matching `duet guide intro` word-for-word, used when `duet`
 * is not on the plugin host's PATH at startup.
 */
export const BUNDLED_DUET_INTRO = `Duet organizes work into registered projects and numbered tickets.

- **Projects and tickets.** Standing context and agreements live in project \`INDEX.md\` files; units of work live in ticket folders (\`work/\`, \`backlog/\`, \`archive/\`), starting at \`<Ticket>/INDEX.md\`.
- **Permanent \`@addresses\`.** A ticket's folder moves when renamed, shelved, or archived, while its number never changes. Use \`@addresses\` in chat, notes, and links (\`@ART042/Plan.md\`, \`@Studio\`, \`@Palette.git\`, \`@Palette.wt-ART042\`), and local paths only to read or edit files on this machine.
- **Workspace vs assignment.** A workspace gives context, not orders. Do what the person asks, even when it concerns another ticket or no ticket at all.
- **Orientation.** At session start and after context compaction, run \`duet orient\` (passing any known \`@ticket\`, \`@project\`, or workspace directories, or no arguments for the current directory) and read the listed \`INDEX.md\` files in order, following their required reading.

Run \`duet --help\` for commands, \`duet guide\` for chapters, and \`duet <group> <command> --help\` before unfamiliar writes.`;

export const BB_DUET_SHELL_NOTE =
  "In BB, run `bb duet --help` for BB workspace commands (`spawn`, `models`, `page`, `search`).";

/** Candidate `duet` executables on the host machine. */
export function duetExecutableCandidates(home = homedir()): string[] {
  const localBin = join(home, ".local", "bin", process.platform === "win32" ? "duet.exe" : "duet");
  return ["duet", localBin];
}

/**
 * Read `duet guide intro` synchronously once at plugin load so the very first
 * BB thread receives `$DuetIntro` with zero async race and zero per-turn cost.
 */
export function loadDuetIntro(candidates: readonly string[] = duetExecutableCandidates()): string {
  for (const bin of candidates) {
    try {
      const res = spawnSync(bin, ["guide", "intro"], {
        encoding: "utf-8",
        timeout: 2_000,
        windowsHide: true,
      });
      if (res.status === 0 && typeof res.stdout === "string" && res.stdout.trim()) {
        return res.stdout.trim();
      }
    } catch {
      // Try next candidate or fall back to bundled text.
    }
  }
  return BUNDLED_DUET_INTRO;
}

export function composeBbDuetInstructions(intro: string = loadDuetIntro()): string {
  return `${intro.trim()}\n\n${BB_DUET_SHELL_NOTE}`;
}

function normalizeRealPath(raw: string): string {
  const resolved = resolve(raw);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Locate `<DuetData>` synchronously once at plugin startup so `contributeInstructions`
 * only injects `$DuetIntro` into Duet agent BB projects (`<DuetData>/agents/*` or `<DuetData>/workspaces/bb/*`).
 */
export function loadDuetDataPath(
  candidates: readonly string[] = duetExecutableCandidates(),
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  for (const bin of candidates) {
    try {
      const res = spawnSync(bin, ["shell", "data-path"], {
        encoding: "utf-8",
        timeout: 2_000,
        windowsHide: true,
        env,
      });
      if (res.status === 0 && typeof res.stdout === "string" && res.stdout.trim()) {
        return normalizeRealPath(res.stdout.trim());
      }
    } catch {
      // Fall back to local pointer / environment inspection below.
    }
  }
  const envData = env.DUET_DATA_PATH?.trim();
  if (envData) return normalizeRealPath(envData);
  const pointer = readDuetPointer(getPointerPath(env, home), home);
  if (pointer?.duetDataPath) {
    return normalizeRealPath(pointer.duetDataPath);
  }
  const fallback = join(home, "DuetData");
  return existsSync(fallback) ? normalizeRealPath(fallback) : null;
}

function isInsideDir(candidate: string, parent: string): boolean {
  const rel = relative(parent, candidate);
  return Boolean(rel) && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

/** True when a BB project source path lives under `<DuetData>/agents/` or `<DuetData>/workspaces/bb/`. */
export function isDuetAgentProjectPath(sourcePath: string, duetDataPath: string | null): boolean {
  if (!duetDataPath || !sourcePath || !isAbsolute(sourcePath)) return false;
  const target = normalizeRealPath(sourcePath);
  const base = normalizeRealPath(duetDataPath);
  return isInsideDir(target, join(base, "agents")) || isInsideDir(target, join(base, "workspaces", "bb"));
}
