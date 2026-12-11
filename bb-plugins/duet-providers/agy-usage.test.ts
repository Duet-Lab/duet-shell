import assert from "node:assert/strict";
import test from "node:test";
import { parseAgyUsage, readAgyUsage } from "./agy-usage.ts";

const report = (...groups: unknown[]) => ({
  status: "SUCCESS",
  command: { name: "usage", data: { groups } },
});
const bucket = (window: string, remaining_fraction: unknown, reset_time?: string) => ({
  id: window,
  window,
  remaining_fraction,
  reset_time,
});
const group = (name: string, ...buckets: unknown[]) => ({ name, buckets });

test("shared quota groups remain distinct; BB reports consumed, not remaining", () => {
  const result = parseAgyUsage(
    report(
      group("Gemini", bucket("5h", 0.893, "2026-12-11T03:21:56Z"), bucket("weekly", 0)),
      group("Other models", bucket("weekly", 1, "1970-01-01T00:00:00Z")),
    ),
  );
  assert.deepEqual(
    result.windows.map((w) => [w.label, w.kind, w.usedPercent, w.resetsAt]),
    [
      ["Gemini · 5h", "five-hour", 10.7, "2026-12-11T03:21:56.000Z"],
      ["Gemini · weekly", "weekly", 100, null],
      ["Other models · weekly", "weekly", 0, null],
    ],
  );
});

test("bad or missing data is not zero consumption", () => {
  for (const value of [undefined, null, -1, 1.01, "0.3"]) {
    assert.throws(() => parseAgyUsage(report(group("Gemini", bucket("weekly", value)))));
  }
  assert.throws(() => parseAgyUsage({ status: "ERROR" }));
});

test("missing executable is reported without starting a model", async () => {
  const probe = await readAgyUsage(new URL("./absent-agy-for-test", import.meta.url).pathname);
  assert.deepEqual(probe, { supported: true, usage: { status: "not_installed" } });
});
