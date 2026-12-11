import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The daemon's PATH may not include ~/.local/bin, where the CLI is usually installed.
const USER_LOCAL_AGY = join(homedir(), ".local", "bin", "agy");

export const AGY_COMMAND = existsSync(USER_LOCAL_AGY) ? USER_LOCAL_AGY : "agy";
export const AGY_PROVIDER = "duet-antigravity";
