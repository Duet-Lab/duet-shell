import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resetTime(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error("Invalid quota reset time.");
  }
  // agy also uses the Unix epoch for a bucket with no scheduled reset.
  return Date.parse(value) === 0 ? null : new Date(value).toISOString();
}

export function parseAgyUsage(report: unknown) {
  if (!record(report) || report.status !== "SUCCESS" || !record(report.command) ||
      report.command.name !== "usage" || !record(report.command.data) ||
      !Array.isArray(report.command.data.groups)) throw new Error("Missing Antigravity quota report.");

  const windows = report.command.data.groups.flatMap((group: unknown) => {
    if (!record(group) || typeof group.name !== "string" || !group.name ||
        !Array.isArray(group.buckets)) throw new Error("Invalid quota group.");
    return group.buckets.map((bucket: unknown) => {
      if (!record(bucket) || typeof bucket.id !== "string" || !bucket.id ||
          typeof bucket.window !== "string" || !bucket.window ||
          typeof bucket.remaining_fraction !== "number" || !Number.isFinite(bucket.remaining_fraction) ||
          bucket.remaining_fraction < 0 || bucket.remaining_fraction > 1) {
        throw new Error("Invalid quota bucket.");
      }
      const kind = bucket.window === "5h" ? "five-hour" :
        bucket.window === "weekly" || bucket.window === "daily" ? bucket.window : "custom";
      return {
        id: bucket.id, kind, label: `${group.name} · ${bucket.window}`,
        usedPercent: Math.round((1 - bucket.remaining_fraction) * 10000) / 100,
        resetsAt: resetTime(bucket.reset_time),
      };
    });
  });
  return { status: "ok" as const, accountEmail: null, planLabel: null, windows };
}

export async function readAgyUsage(command: string) {
  try {
    const { stdout } = await exec(command, ["usage", "--json"], {
      encoding: "utf8", timeout: 8000, maxBuffer: 1024 * 1024,
    });
    return { supported: true as const, usage: parseAgyUsage(JSON.parse(stdout)) };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { killed?: boolean };
    if (e.code === "ENOENT") return { supported: true as const, usage: { status: "not_installed" as const } };
    const message = e.killed ? "Antigravity quota request timed out." :
      "Could not read Antigravity quota. Check agy usage --json on this machine.";
    return { supported: true as const, usage: { status: "error" as const, message, planLabel: null, accountEmail: null } };
  }
}
