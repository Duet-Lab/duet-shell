import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { basketGroups, type BasketBusiness } from "./basket-groups.ts";
import { homeScene } from "./navigator-home.fixtures.ts";
import type { IntentTab } from "./tabs.ts";

const { tree } = homeScene(`
💠 Hub [HUB] (hub)
🧬 Workshop [WRK]
  🎮 Arcade [ARC]
    🗼 Towers [↳]
  🚀 Rocket [RKT]
    🐚 Shell [↳]
  ☕ Lab
    ⛏️ Quarry [QRY]
🍀 Commons [COM]
📈 Market [MKT]
🏡 Household [HOU]
`);

const tab = (id: string, ...projects: string[]): IntentTab => ({
  id, ...(projects.length ? { projects } : {}), place: "basket", sectionId: `sec_${id}`, name: id, emoji: "", color: null,
  open: [], archived: false, paused: null, page: null, errors: [],
});
const column = (businesses: readonly BasketBusiness[]) =>
  businesses.map(({ project, isRoot, tabs }) => `${isRoot ? "" : `${project.name}: `}${tabs.map(({ id }) => id).join(" ")}`);
const drawn = (tabs: readonly IntentTab[], projects = tree) => basketGroups(tabs, projects).map(({ root, columns, loose }) =>
  root ? [root.name, column(columns[0]), column(columns[1])] : ["?", loose.map(({ id }) => id)]);

const month = [
  tab("RKT003", "Shell", "Rocket"), tab("COM001", "Commons"), tab("RKT001", "Rocket"), tab("ARC001", "Towers", "Arcade"),
  tab("QRY001", "Quarry"), tab("RKT002", "Rocket"), tab("WRKA01", "Workshop"), tab("RKT004", "Rocket"), tab("ARC002", "Arcade"),
];

test("enterprises stand as in the tree, and their businesses fill two even columns", () => {
  deepStrictEqual(drawn(month), [
    ["Workshop", ["WRKA01", "Arcade: ARC001 ARC002", "Quarry: QRY001"], ["Rocket: RKT001 RKT002 RKT003 RKT004"]],
    ["Commons", ["COM001"], []],
  ]);
});

test("neither the time nor the order of the answer moves a ticket", () => {
  const later = month.map((row, index) => ({ ...row, paused: new Date(index * 1e9).toISOString() })).reverse();
  deepStrictEqual(drawn(later), drawn(month));
});

const halves = (...ids: string[]) => {
  const owners: Record<string, string> = { HUB: "Hub", WRK: "Workshop", RKT: "Rocket", COM: "Commons", MKT: "Market", HOU: "Household" };
  return basketGroups(ids.map((id) => tab(id, owners[id.slice(0, 3)])), tree).map(({ root, half }) => `${root?.name}${half ? " ½" : ""}`);
};

test("neighbors with one business each share a row; one left over keeps it", () => {
  deepStrictEqual(halves("HUB001", "WRK001", "RKT001", "COM001", "MKT001", "HOU001"),
    ["Hub", "Workshop", "Commons ½", "Market ½", "Household"]);
  deepStrictEqual(halves("HUB001", "RKT001", "COM001", "MKT001"), ["Hub ½", "Workshop ½", "Commons ½", "Market ½"]);
});

test("curations and initiatives stand before the tasks of their business", () => {
  deepStrictEqual(drawn(["RKT002", "RKTX01", "RKT001", "RKTA01"].map((id) => tab(id, "Rocket"))),
    [["Workshop", ["Rocket: RKTA01 RKTX01 RKT001 RKT002"], []]]);
});

test("a ticket whose project isn't known is shown last, not lost", () => {
  deepStrictEqual(drawn([tab("XYZ001", "Gone"), tab("ABC001"), tab("COM001", "Commons")]),
    [["Commons", ["COM001"], []], ["?", ["ABC001", "XYZ001"]]]);
  // Before the tree has come, and when it can't.
  equal(basketGroups(month, [])[0].loose.length, month.length);
  deepStrictEqual(basketGroups([], tree), []);
});
