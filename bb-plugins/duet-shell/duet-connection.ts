import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize } from "node:path";

export const DEFAULT_DUET_PORT = 19680;

export interface DuetPointer {
  machine: string;
  duetDataPath: string;
  duetConfigPath: string;
}

export type DuetStatusWire =
  | { state: "ready" }
  | { state: "not-installed" | "backend-offline"; message: string };

export type DuetAvailability =
  | {
      state: "ready";
      intentsDir: string;
      deployRoot: string;
      backendUrl: string;
      mcpUrl: string;
    }
  | {
      state: "not-installed";
      message: string;
    }
  | {
      state: "backend-offline";
      intentsDir: string;
      deployRoot: string;
      backendUrl: string;
      message: string;
    };

function expandTilde(inputPath: string, home: string): string {
  if (
    inputPath === "~" ||
    inputPath.startsWith("~/") ||
    inputPath.startsWith("~\\")
  ) {
    return join(home, inputPath.slice(1));
  }
  return normalize(inputPath);
}

export function getPointerPath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return env.DUET_POINTER_FILE || join(home, ".org.ve68.duet");
}

export function readDuetPointer(
  pointerPath: string = getPointerPath(),
  home: string = homedir(),
): DuetPointer | null {
  try {
    const raw = JSON.parse(readFileSync(pointerPath, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return null;
    }
    const data = raw as Record<string, unknown>;
    if (
      typeof data.machine === "string" &&
      data.machine.length > 0 &&
      typeof data.duetDataPath === "string" &&
      data.duetDataPath.length > 0 &&
      typeof data.duetConfigPath === "string" &&
      data.duetConfigPath.length > 0
    ) {
      return {
        machine: data.machine,
        duetDataPath: expandTilde(data.duetDataPath, home),
        duetConfigPath: expandTilde(data.duetConfigPath, home),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function readDuetPort(pointer: DuetPointer): number {
  const configPath = join(pointer.duetConfigPath, `${pointer.machine}.json`);
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return DEFAULT_DUET_PORT;
    }
    const port = (raw as Record<string, unknown>).port;
    return typeof port === "number" && Number.isInteger(port) && port > 0
      ? port
      : DEFAULT_DUET_PORT;
  } catch {
    return DEFAULT_DUET_PORT;
  }
}

export interface ProbeDuetOptions {
  intentsDirOverride?: string;
  pointerPath?: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export async function probeDuetAvailability(
  options: ProbeDuetOptions = {},
): Promise<DuetAvailability> {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const override = options.intentsDirOverride?.trim() ?? "";
  if (override !== "" && !isAbsolute(override)) {
    return {
      state: "not-installed",
      message:
        "The intentsDir setting in duet-shell must be an absolute path (or left empty to use DuetData/intents/bb).",
    };
  }

  const pointerPath = options.pointerPath ?? getPointerPath(env, home);
  const pointer = readDuetPointer(pointerPath, home);
  if (pointer === null) {
    return {
      state: "not-installed",
      message:
        "Duet is not configured (~/.org.ve68.duet not found) — install and start Duet Host.",
    };
  }

  const port = readDuetPort(pointer);
  const backendUrl = `http://127.0.0.1:${port}`;
  const mcpUrl = env.DUET_MCP_URL || `${backendUrl}/mcp`;
  const deployRoot = join(pointer.duetDataPath, "intents", "bb");
  const intentsDir = override !== "" ? override : deployRoot;

  const fetchFn = options.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(`${backendUrl}/health`, {
      signal: AbortSignal.timeout(options.timeoutMs ?? 1_500),
    });
    if (!response.ok) {
      return {
        state: "backend-offline",
        intentsDir,
        deployRoot,
        backendUrl,
        message: `Duet Host returned HTTP ${response.status} (${backendUrl}) — start Duet Host.`,
      };
    }
    const body = (await response.json()) as unknown;
    const status =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>).status
        : null;
    if (status !== "ok") {
      return {
        state: "backend-offline",
        intentsDir,
        deployRoot,
        backendUrl,
        message: `Duet Host is not ready (${backendUrl}) — start Duet Host.`,
      };
    }
  } catch {
    return {
      state: "backend-offline",
      intentsDir,
      deployRoot,
      backendUrl,
      message: `Duet Host is offline (${backendUrl}) — start Duet Host.`,
    };
  }

  return { state: "ready", intentsDir, deployRoot, backendUrl, mcpUrl };
}

export function toDuetStatusWire(availability: DuetAvailability): DuetStatusWire {
  return availability.state === "ready"
    ? { state: "ready" }
    : { state: availability.state, message: availability.message };
}
