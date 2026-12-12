// Turns bb's provider usage response into fuel gauges: how much of each
// provider's quota is left, per window kind.

/** The providers shown in the sidebar footer, in display order. */
export const TRACKED_PROVIDERS = [
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "duet-antigravity", label: "Antigravity" },
] as const;

/** Window kinds that get a gauge, in display order. */
export const GAUGE_KINDS = ["five-hour", "weekly"] as const;
export type GaugeKind = (typeof GAUGE_KINDS)[number];

export interface UsageWindow {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  kind?: string;
}

/** One provider's entry in `system.usageLimits()`; extra fields are ignored. */
export type ProviderUsage =
  | { status: "ok"; planLabel: string | null; windows: readonly UsageWindow[] }
  | { status: "error"; message: string; planLabel?: string | null }
  | { status: "not_installed" | "unauthenticated" | "expired" };

export type UsageResponse = Readonly<Record<string, ProviderUsage>>;

export type Level = "ok" | "low" | "critical";

export interface Gauge {
  kind: GaugeKind;
  /** Percent of the window still available, 0 to 100. */
  remaining: number;
  level: Level;
}

export const LOW_BELOW = 25;
export const CRITICAL_BELOW = 10;

export function remainingPercent(usedPercent: number): number {
  if (!Number.isFinite(usedPercent)) return 0;
  return Math.min(100, Math.max(0, 100 - usedPercent));
}

export function levelOf(remaining: number): Level {
  if (remaining < CRITICAL_BELOW) return "critical";
  if (remaining < LOW_BELOW) return "low";
  return "ok";
}

/**
 * One gauge per window kind the provider reports, showing its scarcest window
 * of that kind. Null when the provider has no usable data.
 */
export function gaugesFor(usage: ProviderUsage | undefined): Gauge[] | null {
  if (usage?.status !== "ok") return null;
  const gauges: Gauge[] = [];
  for (const kind of GAUGE_KINDS) {
    const windows = usage.windows.filter((window) => window.kind === kind);
    if (windows.length === 0) continue;
    const remaining = Math.min(
      ...windows.map((window) => remainingPercent(window.usedPercent)),
    );
    gauges.push({ kind, remaining, level: levelOf(remaining) });
  }
  return gauges;
}

/** Why a provider shows no gauges, in words for the details card. */
export function unavailableReason(usage: ProviderUsage | undefined): string {
  switch (usage?.status) {
    case undefined:
      return "No data";
    case "not_installed":
      return "Not installed";
    case "unauthenticated":
      return "Signed out";
    case "expired":
      return "Sign-in expired";
    case "error":
      return usage.message;
    case "ok":
      return "No usage limits reported";
  }
}

/** The earliest reset of a tracked provider's window after `now`, in ms. */
export function nextResetAt(
  response: UsageResponse | null,
  now: number,
): number | null {
  if (response === null) return null;
  let next: number | null = null;
  for (const { id } of TRACKED_PROVIDERS) {
    const usage = response[id];
    if (usage?.status !== "ok") continue;
    for (const window of usage.windows) {
      if (window.resetsAt === null) continue;
      const at = Date.parse(window.resetsAt);
      if (Number.isFinite(at) && at > now && (next === null || at < next)) {
        next = at;
      }
    }
  }
  return next;
}

/** "45m", "3h 4m", "5d 17h": time left until `at`. */
export function formatTimeLeft(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** "just now", "2 min ago", "1 h ago". */
export function formatAge(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ago`;
}
