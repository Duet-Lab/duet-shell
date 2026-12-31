// Where a ticket stands in the Basket. The place comes from the project tree alone, never from
// time, so putting one ticket away or bringing it back leaves the others where they were.

import type { NavigatorWorkspace, TreeNode } from "./navigator-api.ts";
import type { IntentTab } from "./tabs.ts";

/** The tickets of one business. `isRoot` marks those of the enterprise itself: its name is above them already. */
export interface BasketBusiness { project: NavigatorWorkspace; isRoot: boolean; tabs: IntentTab[] }
export interface BasketGroup {
  /** Null for tickets whose project isn't in the tree. They come last and are never left out. */
  root: NavigatorWorkspace | null;
  /** Two columns of whole businesses across the menu, or one business in the first. */
  columns: [BasketBusiness[], BasketBusiness[]];
  /** Shares its row with a neighbor. */
  half: boolean;
  /** The tickets without a known project. */
  loose: IntentTab[];
}

/** Curations and initiatives, `ABCA01` and `ABCX01`, hold the rest together and stand before it. */
const isTask = ({ id }: IntentTab) => /^[A-Z]{3}\d/.test(id);
const byNumber = (a: IntentTab, b: IntentTab) =>
  Number(isTask(a)) - Number(isTask(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Every business stays whole. The largest go first, each to the shorter column; inside a column the tree decides. */
function inColumns(businesses: readonly BasketBusiness[]): BasketGroup["columns"] {
  const columns: BasketGroup["columns"] = [[], []];
  const height = [0, 0];
  for (const business of [...businesses].sort((a, b) => b.tabs.length - a.tabs.length)) {
    const at = height[0] <= height[1] ? 0 : 1;
    columns[at].push(business);
    height[at] += business.tabs.length;
  }
  const place = (business: BasketBusiness) => businesses.indexOf(business);
  for (const column of columns) column.sort((a, b) => place(a) - place(b));
  // Reading starts at the top left, and so does the tree.
  return place(columns[0][0]) === 0 ? columns : [columns[1], columns[0]];
}

/** Neighbors with one business each stand in pairs. One without such a neighbor keeps the row. */
function inPairs(groups: readonly BasketGroup[]): BasketGroup[] {
  const small = (group: BasketGroup | undefined) => group !== undefined && group.columns[1].length === 0;
  const paired = groups.map((group) => ({ ...group }));
  for (let at = 0; at < paired.length; at += 1) {
    if (!small(paired[at]) || !small(paired[at + 1])) continue;
    paired[at].half = paired[at + 1].half = true;
    at += 1;
  }
  return paired;
}

/** The Basket by enterprises, in the order of the tree. The owner of a ticket is the last of its projects. */
export function basketGroups(tabs: readonly IntentTab[], tree: readonly TreeNode[]): BasketGroup[] {
  const left = new Map<string, IntentTab[]>();
  const loose: IntentTab[] = [];
  for (const tab of [...tabs].sort(byNumber)) {
    const owner = tab.projects?.at(-1);
    if (owner === undefined) loose.push(tab);
    else left.set(owner, [...(left.get(owner) ?? []), tab]);
  }
  const groups: BasketGroup[] = [];
  for (const root of tree) {
    const businesses: BasketBusiness[] = [];
    const visit = (node: TreeNode) => {
      const own = left.get(node.workspace.name);
      if (own) businesses.push({ project: node.workspace, isRoot: node === root, tabs: own });
      left.delete(node.workspace.name);
      node.children.forEach(visit);
    };
    visit(root);
    if (businesses.length) groups.push({ root: root.workspace, columns: inColumns(businesses), half: false, loose: [] });
  }
  const unknown = [...loose, ...[...left.values()].flat()].sort(byNumber);
  return [...inPairs(groups), ...(unknown.length ? [{ root: null, columns: [[], []], half: false, loose: unknown } satisfies BasketGroup] : [])];
}
