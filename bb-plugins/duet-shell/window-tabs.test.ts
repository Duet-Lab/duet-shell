import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { applyPlaces, movedPlaces, type OpenableTab } from "./tabs.ts";
import {
  CLASSIC, dropIndex, initialSelection, makeRoom, neighborAfter, pausedAgo, successor, thirdPlace, visiblePins,
} from "./window-tabs.ts";

const tab = (id: string, change: Partial<OpenableTab> = {}): OpenableTab => ({
  id, place: "active", sectionId: `sec_${id}`, name: id, emoji: "", color: null, path: "@Studio", root: "/studio",
  archived: false, paused: null, page: null, errors: [], ...change,
});

const newTab = (id: string) => ({ ...tab(id), sectionId: null as never, isNew: true as const });
const pins = ["A", "B", "C", "D"].map((id) => tab(id, { place: "pinned" }));

const icons = (tabs: OpenableTab[], third: string | null) =>
  visiblePins(tabs, third).map(({ id }) => id).join("") + (third === CLASSIC ? "⌂" : "");

test("the first two pins stay, and the third place keeps the last other choice from the menu", () => {
  let third: string | null = null;
  const seen = ["A", "D", "B", "row", "D", "C", "new-1", CLASSIC, "A", "new-1", "D"].map((selected) => {
    third = thirdPlace(pins, selected, third);
    return icons(pins, third);
  });
  deepStrictEqual(seen, ["AB", "ABD", "ABD", "ABD", "ABD", "ABC", "ABC", "AB⌂", "AB⌂", "AB⌂", "ABD"]);
});

test("the third place holds only a tab that is still pinned, and never one twice", () => {
  const without = (gone: string) => pins.map((pin) => pin.id === gone ? { ...pin, place: "active" as const } : pin);
  equal(icons(without("D"), "D"), "AB");
  equal(icons(without("A"), "D"), "BCD");
  equal(icons(without("A"), "C"), "BC");
  equal(icons(pins.slice(0, 2), thirdPlace(pins.slice(0, 2), "A", CLASSIC)), "AB⌂");
  // Duet is away for a moment: the place is remembered.
  equal(thirdPlace([], null, "D"), "D");
});

test("a window starts on its last tab, or on the first that opens", () => {
  const tabs = [tab("P", { place: "pinned" }), tab("X", { sectionId: null as never }), tab("Y"), tab("Z", { place: "basket" })];
  equal(initialSelection(tabs, "P"), "P");
  for (const stored of ["X", "Z", "gone", null]) equal(initialSelection(tabs, stored), "Y");
  equal(initialSelection(tabs, CLASSIC), CLASSIC);
  equal(initialSelection([tab("P", { place: "pinned" })], null), "P");
  equal(initialSelection([tab("X", { sectionId: null as never }), newTab("new-1")], "new-1"), "new-1");
  equal(initialSelection([], null), CLASSIC);
});

test("after a pause the window goes to the right neighbor, then left, then a pin, then Classic BB", () => {
  const row = [tab("P", { place: "pinned" }), tab("1"), tab("2"), tab("3")];
  const without = (...ids: string[]) => row.map((item) => ids.includes(item.id) ? { ...item, place: "basket" as const } : item);
  equal(successor(row, without("2"), "2"), "3");
  equal(successor(row, without("3"), "3"), "2");
  equal(successor(row, without("2", "3"), "2"), "1");
  equal(successor(row, without("1", "2", "3"), "2"), "P");
  equal(successor(row.slice(1), without("1", "2", "3").slice(1), "2"), CLASSIC);
});

test("a dragged tab takes the place of the neighbors it has passed by half", () => {
  const boxes = [{ left: 0, width: 100 }, { left: 100, width: 60 }, { left: 160, width: 100 }];
  equal(dropIndex(boxes, 0, 20), 0);
  equal(dropIndex(boxes, 0, 35), 1);
  equal(dropIndex(boxes, 0, 160), 2);
  equal(dropIndex(boxes, 2, -35), 1);
  equal(dropIndex(boxes, 2, -160), 0);
  deepStrictEqual([0, 1, 2].map((i) => makeRoom(boxes, 0, 1, i)), [0, -100, 0]);
  deepStrictEqual([0, 1, 2].map((i) => makeRoom(boxes, 2, 0, i)), [100, 100, 0]);
  const ids = ["a", "b", "c"];
  equal(neighborAfter(ids, 0, 1), "c");
  equal(neighborAfter(ids, 0, 2), null);
  equal(neighborAfter(ids, 2, 0), "a");
});

test("a move shows at once what Duet will answer", () => {
  const tabs = [tab("P", { place: "pinned" }), tab("1"), tab("2"), tab("Z", { place: "basket" })];
  const after = (...move: [string, "active" | "pinned" | "basket", (string | null)?]) => movedPlaces(tabs, ...move);
  deepStrictEqual(after("2", "active", "1"), { pinned: ["P"], active: ["2", "1"] });
  deepStrictEqual(after("1", "active", null), { pinned: ["P"], active: ["2", "1"] });
  deepStrictEqual(after("1", "active"), { pinned: ["P"], active: ["1", "2"] });
  deepStrictEqual(after("1", "pinned"), { pinned: ["P", "1"], active: ["2"] });
  deepStrictEqual(after("P", "active"), { pinned: [], active: ["1", "2", "P"] });
  for (const unchanged of [after("P", "basket"), after("Z", "active", "1")]) deepStrictEqual(unchanged, { pinned: ["P"], active: ["1", "2"] });
  const paused = applyPlaces(tabs, after("1", "basket"));
  deepStrictEqual(paused.map(({ id, place }) => [id, place]), [["P", "pinned"], ["2", "active"], ["1", "basket"], ["Z", "basket"]]);
});

test("a New intent tab moves like the others, isn't pinned, and is gone once off the bar", () => {
  const tabs = [tab("P", { place: "pinned" }), tab("1"), newTab("new-1"), tab("Z", { place: "basket" })];
  deepStrictEqual(movedPlaces(tabs, "new-1", "active", "1"), { pinned: ["P"], active: ["new-1", "1"] });
  deepStrictEqual(movedPlaces(tabs, "new-1", "pinned"), { pinned: ["P"], active: ["1", "new-1"] });
  const closed = applyPlaces(tabs, movedPlaces(tabs, "new-1", "basket"));
  deepStrictEqual(closed.map(({ id }) => id), ["P", "1", "Z"]);
  equal(successor(tabs, closed, "new-1"), "1");
});

test("how long ago a tab was paused", () => {
  const now = Date.parse("2026-12-18T12:00:00Z");
  deepStrictEqual(["2026-12-18T11:59:40Z", "2026-12-18T11:20:00Z", "2026-12-18T05:00:00Z", "2026-12-17T08:00:00Z", "2026-12-10T12:00:00Z", "junk"]
    .map((time) => pausedAgo(time, now)), ["just now", "40 min ago", "7 h ago", "yesterday", "8 days ago", ""]);
  equal(pausedAgo(null, now), "");
});
