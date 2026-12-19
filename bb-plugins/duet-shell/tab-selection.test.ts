import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { createTabSelection } from "./tab-selection.ts";
import type { OpenableTab } from "./tabs.ts";

const tab = (id: string, change: Partial<OpenableTab> = {}): OpenableTab => ({
  id, place: "active", sectionId: `sec_${id}`, name: id, emoji: "", color: null, path: "@Studio", root: "/studio",
  archived: false, paused: null, page: null, errors: [], ...change,
});

test("several windows watch their own tabs, and closed windows expire", () => {
  let clock = 10_000;
  const selection = createTabSelection({ now: () => clock, clientTtlMs: 60_000 });
  const watched = () => selection.watchedTabs().map(({ id }) => id);
  selection.refresh([tab("LABX01"), tab("LABX02")]);
  equal(selection.get(undefined), undefined);
  equal(selection.watch("win-a", "LABX01"), true);
  equal(selection.watch("win-b", "LABX02"), true);
  equal(selection.watch("win-c", "missing"), false);
  deepStrictEqual(watched(), ["LABX01", "LABX02"]);
  clock += 40_000;
  selection.watch("win-b", "LABX02");
  clock += 25_000;
  deepStrictEqual(watched(), ["LABX02"]);
  selection.watch("win-b", null);
  deepStrictEqual(watched(), []);
});
