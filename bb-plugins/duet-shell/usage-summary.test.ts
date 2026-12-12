import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import {
  formatAge,
  formatTimeLeft,
  gaugesFor,
  levelOf,
  nextResetAt,
  remainingPercent,
  unavailableReason,
  type ProviderUsage,
  type UsageWindow,
} from "./usage-summary.ts";

const NOW = Date.parse("2026-12-11T23:43:00.000Z");

function ok(windows: UsageWindow[]): ProviderUsage {
  return { status: "ok", planLabel: null, windows };
}

test("Claude: session gauge, and the scarcer of the two weekly windows", () => {
  const usage = ok([
    { label: "Current session", usedPercent: 20, resetsAt: null, kind: "five-hour" },
    { label: "Weekly limit", usedPercent: 7, resetsAt: null, kind: "weekly" },
    { label: "Fable", usedPercent: 5, resetsAt: null, kind: "weekly" },
  ]);
  deepStrictEqual(gaugesFor(usage), [
    { kind: "five-hour", remaining: 80, level: "ok" },
    { kind: "weekly", remaining: 93, level: "ok" },
  ]);
});

test("Codex: a provider without a five-hour window gets one gauge", () => {
  const usage = ok([
    { label: "Weekly limit", usedPercent: 68, resetsAt: null, kind: "weekly" },
  ]);
  deepStrictEqual(gaugesFor(usage), [
    { kind: "weekly", remaining: 32, level: "ok" },
  ]);
});

test("Antigravity: unused Claude and GPT windows leave the Gemini numbers", () => {
  const usage = ok([
    { label: "Gemini Models · weekly", usedPercent: 22.68, resetsAt: null, kind: "weekly" },
    { label: "Gemini Models · 5h", usedPercent: 59.8, resetsAt: null, kind: "five-hour" },
    { label: "Claude and GPT models · weekly", usedPercent: 0, resetsAt: null, kind: "weekly" },
    { label: "Claude and GPT models · 5h", usedPercent: 0, resetsAt: null, kind: "five-hour" },
  ]);
  const gauges = gaugesFor(usage);
  equal(gauges?.[0]?.remaining.toFixed(1), "40.2");
  equal(gauges?.[1]?.remaining.toFixed(2), "77.32");
});

test("windows of unknown kind get no gauge", () => {
  deepStrictEqual(
    gaugesFor(ok([{ label: "Monthly", usedPercent: 50, resetsAt: null, kind: "monthly" }])),
    [],
  );
  deepStrictEqual(
    gaugesFor(ok([{ label: "Untyped", usedPercent: 50, resetsAt: null }])),
    [],
  );
});

test("missing usage is never shown as a gauge", () => {
  equal(gaugesFor(undefined), null);
  equal(gaugesFor({ status: "unauthenticated" }), null);
  equal(gaugesFor({ status: "error", message: "boom" }), null);
  equal(unavailableReason(undefined), "No data");
  equal(unavailableReason({ status: "unauthenticated" }), "Signed out");
  equal(unavailableReason({ status: "error", message: "boom" }), "boom");
});

test("remaining is clamped and levels follow the 25 % and 10 % thresholds", () => {
  equal(remainingPercent(120), 0);
  equal(remainingPercent(-5), 100);
  equal(remainingPercent(Number.NaN), 0);
  equal(levelOf(25), "ok");
  equal(levelOf(24.9), "low");
  equal(levelOf(10), "low");
  equal(levelOf(9.9), "critical");
});

test("next reset is the earliest future reset of a tracked provider", () => {
  const response = {
    "claude-code": ok([
      { label: "Session", usedPercent: 20, resetsAt: "2026-12-12T01:00:00.000Z", kind: "five-hour" },
      { label: "Past", usedPercent: 0, resetsAt: "2026-12-11T00:00:00.000Z", kind: "weekly" },
    ]),
    codex: ok([
      { label: "Weekly", usedPercent: 68, resetsAt: "2026-12-14T00:51:21.000Z", kind: "weekly" },
    ]),
    "acp-grok": ok([
      { label: "Untracked", usedPercent: 1, resetsAt: "2026-12-11T23:50:00.000Z", kind: "weekly" },
    ]),
  };
  equal(nextResetAt(response, NOW), Date.parse("2026-12-12T01:00:00.000Z"));
  equal(nextResetAt(null, NOW), null);
  equal(nextResetAt({}, NOW), null);
});

test("time formatting", () => {
  equal(formatTimeLeft(NOW + 45 * 60_000, NOW), "45m");
  equal(formatTimeLeft(NOW + (3 * 60 + 4) * 60_000, NOW), "3h 4m");
  equal(formatTimeLeft(NOW + (5 * 24 + 17) * 3_600_000, NOW), "5d 17h");
  equal(formatAge(NOW - 30_000, NOW), "just now");
  equal(formatAge(NOW - 2 * 60_000, NOW), "2 min ago");
  equal(formatAge(NOW - 90 * 60_000, NOW), "1 h ago");
});
