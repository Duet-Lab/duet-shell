import { deepStrictEqual, equal, match } from "node:assert/strict";
import test from "node:test";
import {
  branchesOf, buildTree, codeProblem, filterTree, homePage, navigatorPage, navigatorSubPath, pathTo,
  revealProject, setBranch, shelfRows, type BoardTicket, type HomeCard, type HomeTile, type NavigatorWorkspace, type TreeNode,
} from "./navigator-api.ts";
import { homeFixtures, homeScene, homeStory } from "./navigator-home.fixtures.ts";
import type { IntentTab, TabPlace } from "./tabs.ts";

const ws = (id: string, parent: string | null, code: string | null = null, broken = false): NavigatorWorkspace => ({
  id, name: id, parent_id: parent, ticket_code: code, icon: null, description: null, manifest_error: broken ? "broken" : null,
});
const workspaces = [
  ws("Root", null), ws("Lab", "Root", "LAB"), ws("Desk", "Lab", "inherit"),
  ws("Under", "Desk", "inherit"), ws("Plain", "Lab"), ws("Broken", "Root", null, true), ws("Lost", "Root", "inherit"),
];
const outline = (nodes: readonly TreeNode[]): unknown[] => nodes.map(({ workspace, children }) =>
  children.length ? [workspace.name, outline(children)] : workspace.name);

test("projects form a hierarchy in Duet's order and orphan parents promote to roots", () => {
  deepStrictEqual(outline(buildTree(workspaces)), [["Root", [["Lab", [["Desk", ["Under"]], "Plain"]], "Broken", "Lost"]]]);
  deepStrictEqual(outline(buildTree([ws("Orphan", "Missing")])), ["Orphan"]);
});

test("a desk shows the nearest code above, and a project without the field shows none", () => {
  const [{ children }] = buildTree(workspaces);
  const codes = Object.fromEntries(
    [...children[0].children[0].children, ...children[0].children, ...children].map(({ workspace, code }) => [workspace.name, code]),
  );
  deepStrictEqual(codes, {
    Desk: { value: "LAB", inherited: true }, Under: { value: "LAB", inherited: true }, Plain: null,
    Lab: { value: "LAB", inherited: false }, Broken: null, Lost: null,
  });
});

test("a search keeps the way to a match, and a loop of parents ends", () => {
  const tree = buildTree(workspaces);
  deepStrictEqual(outline(filterTree(tree, "des")), [["Root", [["Lab", [["Desk", ["Under"]]]]]]]);
  deepStrictEqual(pathTo(tree, "Desk"), ["Root", "Lab", "Desk"]);
  deepStrictEqual(pathTo(tree, "Unknown"), []);
  equal(buildTree([ws("A", "B"), ws("B", "A")]).length, 0);
});

test("tickets stand under their initiative, on its shelf", () => {
  const ticket = (number: string, shelf: BoardTicket["shelf"], parent: string | null = null): BoardTicket =>
    ({ number, shelf, parent, name: number === "LAB002" ? "Roses" : "Other", ticket_type: "task", icon: null, description: null, error: null });
  const tickets = [ticket("LAB001", "work"), ticket("LAB002", "work", "LABX01"), ticket("LAB003", "work", "LABX02"), ticket("LABX01", "work"), ticket("LAB004", "backlog", "LABX01")];
  const rows = (shelf: "work" | "backlog", query = "") => shelfRows(tickets, shelf, query).map(({ ticket, child }) => (child ? "> " : "") + ticket.number);
  deepStrictEqual(rows("work"), ["LABX01", "> LAB002", "LAB001", "LAB003"]);
  deepStrictEqual(rows("backlog"), ["LAB004"]);
  deepStrictEqual(rows("work", "rose"), ["LABX01", "> LAB002"]);
});

test("a code is checked while it is typed", () => {
  match(codeProblem("LAB", workspaces)!, /taken by Lab/);
  match(codeProblem("CON", workspaces)!, /Windows/);
  for (const bad of ["", "AB", "Ab1"]) equal(codeProblem(bad, workspaces), "Three Latin letters");
  equal(codeProblem("NEW", workspaces), null);
});

test("the page names its New intent tab and the workspace in it", () => {
  for (const [tab, workspace] of [["new-1", "Garden"], ["new-12", ""], ["", "Garden"], ["", ""], ["", "new-ideas"], ["new-1", "new-2"]]) {
    deepStrictEqual(navigatorPage(navigatorSubPath(tab, workspace)), { tab, workspace });
  }
});

const forest = buildTree([...workspaces, ws("Home", null), ws("School", "Home"), ws("Alone", null)]);

const tabOf = (id: string, place: TabPlace, projects?: string[], paused: string | null = null): IntentTab => ({
  id, place, sectionId: "s", name: id, emoji: "", color: null, archived: false, paused, page: null, open: [], errors: [],
  ...(projects ? { projects } : {}),
});

test("one enterprise is open at a time, and closed it forgets what was open in it", () => {
  let open = setBranch(forest, [], "Root", true);
  open = setBranch(forest, open, "Lab", true);
  open = setBranch(forest, open, "Desk", true);
  deepStrictEqual(open, ["Root", "Lab", "Desk"]);
  deepStrictEqual(setBranch(forest, open, "Lab", false), ["Root", "Desk"]);
  deepStrictEqual(setBranch(forest, open, "Root", true), open);
  // Closing an enterprise that isn't open leaves the open one alone.
  deepStrictEqual(setBranch(forest, open, "Home", false), open);
  deepStrictEqual(setBranch(forest, open, "Home", true), ["Home"]);
  deepStrictEqual(setBranch(forest, setBranch(forest, open, "Root", false), "Root", true), ["Root"]);
});

test("what is open stays open when a scan gives every project a new ID", () => {
  const scanned = (scan: number) => buildTree(workspaces.map((workspace) =>
    ({ ...workspace, id: `${scan}/${workspace.id}`, parent_id: workspace.parent_id && `${scan}/${workspace.parent_id}` })));
  const open = revealProject(scanned(1), [], "Desk");
  deepStrictEqual(open, ["Root", "Lab", "Desk"]);
  deepStrictEqual(setBranch(scanned(2), open, "Desk", false), ["Root", "Lab"]);
  deepStrictEqual(setBranch(scanned(2), open, "Root", true), open);
});

test("a project is revealed with the way to it and its own branch", () => {
  deepStrictEqual(revealProject(forest, ["Root", "Other"], "Lab"), ["Root", "Other", "Lab"]);
  deepStrictEqual(revealProject(forest, ["Root", "Lab"], "School"), ["Home", "School"]);
  deepStrictEqual(revealProject(forest, ["Root"], "Unknown"), ["Root"]);
  deepStrictEqual(branchesOf(forest[0]), ["Root", "Lab", "Desk"]);
});

const NOW = Date.parse("2026-03-31T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
/** As text: a business with its desks is `Name (Desk, Desk)`, a group is `Holder/Holder: Name, Name`. */
const tiled = ({ node, desks }: HomeTile) => node.workspace.name + (desks.length ? ` (${desks.map(({ workspace }) => workspace.name).join(", ")})` : "");
const drawn = ({ runs, ...root }: HomeCard): string => tiled(root) + (runs.length ? ` {${runs.map(({ path, tiles }) =>
  (path.length ? `${path.map(({ workspace }) => workspace.name).join("/")}: ` : "") + tiles.map(tiled).join(", ")).join("; ")}}` : "");
const home = (tabs: readonly IntentTab[], tree: readonly TreeNode[], limit?: number) => homePage(tabs, tree, NOW, limit).cards.map(drawn);
const homeOf = (outline: string) => {
  const { tree, tabs } = homeScene(outline);
  return home(tabs, tree);
};

test("home shows the enterprises of the last month; over the limit the bar goes before the Basket, and that before the pins", () => {
  const tree = buildTree(["A", "B", "C", "D", "E"].flatMap((name) => [ws(name, null), ws(`${name}1`, name)]));
  const tabs = [
    tabOf("PIN", "pinned", ["A1"]), tabOf("new-1", "active", []), tabOf("X", "active", ["C1"]),
    tabOf("Y", "basket", ["B1", "Gone"], daysAgo(29)), tabOf("Z", "basket", ["D1"], daysAgo(31)), tabOf("W", "basket", ["E1"]),
  ];
  deepStrictEqual(home(tabs, tree), ["A {A1}", "B {B1}", "C {C1}"]);
  deepStrictEqual(home(tabs, tree, 1), ["C {C1}"]);
  deepStrictEqual(home(tabs, tree, 2), ["B {B1}", "C {C1}"]);
  deepStrictEqual(home([], tree), []);
});

test("on home a business is a tile and a desk is a line under it, wherever they stand", () => {
  deepStrictEqual(homeOf("Top *\n  Shop [SHP] *\n    Desk [↳] *\n    Notes *\n  Plain *"), ["Top {Shop (Desk), Notes; Plain}"]);
  // An enterprise can have desks of its own.
  deepStrictEqual(homeOf("Top [TOP] *\n  Desk [↳] *"), ["Top (Desk)"]);
  deepStrictEqual(homeOf("Top [TOP] *\n  Desk [↳] *\n  Plain *"), ["Top (Desk) {Plain}"]);
  // A business in a business.
  deepStrictEqual(homeOf("Top\n  Shop [SHP] *\n    Desk [↳] *\n    Lab [LAB] *\n      Bench [↳] *"), ["Top {Shop (Desk), Lab (Bench)}"]);
  // The business of a desk is there even when only the desk is named, and however far above it is.
  deepStrictEqual(homeOf("Top\n  Shop [SHP]\n    Desk [↳] *"), ["Top {Shop (Desk)}"]);
  deepStrictEqual(homeOf("Top\n  Shop [SHP]\n    Folder\n      Desk [↳] *\n      Bench [↳] *"), ["Top {Shop (Desk, Bench)}"]);
  // With no ticket code above it, it isn't a desk of anything.
  deepStrictEqual(homeOf("Top\n  Shop\n    Desk [↳] *"), ["Top {Desk}"]);
});

test("home leaves out projects without work, unless they hold branches of it together", () => {
  const group = (left: string, right: string) => homeOf(`Top\n  Group\n    Left [LFT]${left}\n    Right [RGT]${right}`);
  deepStrictEqual(group(" *", ""), ["Top {Left}"]);
  deepStrictEqual(group(" *", " *"), ["Top {Group: Left, Right}"]);
  deepStrictEqual(homeOf("Top\n  A\n    B\n      C\n        Deep *"), ["Top {Deep}"]);
  deepStrictEqual(homeOf("Top\n  A\n    B\n      C\n        Deep *\n      D *"), ["Top {B: Deep, D}"]);
});

test("on home a group in a group keeps its place in it", () => {
  deepStrictEqual(homeOf("Top\n  A\n    B\n      C *\n      D *\n    E *"), ["Top {A: E; A/B: C, D}"]);
  // A holder with a tile is on the page already: the names begin with it.
  deepStrictEqual(homeOf("Top\n  A\n    B *\n      C *\n      D\n        F *\n        G *\n    E *"), ["Top {A: B, E; B: C; B/D: F, G}"]);
});

test("on home one branch makes no group, in a business too", () => {
  deepStrictEqual(homeOf("Top\n  A *\n    B *"), ["Top {A, B}"]);
  deepStrictEqual(homeOf("Top\n  A *\n    B *\n      C *\n        D *"), ["Top {A, B, C, D}"]);
  deepStrictEqual(homeOf("Top\n  A\n    B *\n      C *\n    E *"), ["Top {A: B, C, E}"]);
  deepStrictEqual(homeOf("Top\n  A *\n    B\n      C *\n      D *"), ["Top {A; B: C, D}"]);
});

test("on home everything stands as in the tree, whenever it was opened", () => {
  deepStrictEqual(homeOf("Top\n  Shop [SHP] *3\n    Desk [↳] *2\n    Bench [↳] *1\n  B\n    C *5\n    D *4\n  E *"), ["Top {Shop (Desk, Bench); B: C, D; E}"]);
});

test("on home a project without tickets of its own that holds others is a group, not a desk", () => {
  for (const code of ["", " [↳]"]) {
    const group = (opened: string) => homeOf(`Top [TOP]\n  Group${code}${opened}\n    Left [LFT] *\n    Right [RGT] *`);
    deepStrictEqual([group(""), group(" *")].flat(), ["Top {Group: Left, Right}", "Top {Group; Group: Left, Right}"]);
  }
});

test("a project that holds others gets a tile of its own once it was worked in, not with a ticket code", () => {
  const top = (group: string) => homeOf(`Top\n  ${group}\n    Left [LFT] *\n    Right [RGT] *`);
  deepStrictEqual([top("Group"), top("Group [GRP]"), top("Group *")].flat(), ["Top {Group: Left, Right}", "Top {Group: Left, Right}", "Top {Group; Group: Left, Right}"]);
});

test("each step of the story changes one thing", () => {
  deepStrictEqual(homeStory.flatMap(({ outline }) => homeOf(outline)), [
    "Workshop {Rocket (Shell); Lab: Quarry, Reader}",
    "Workshop {Rocket (Shell); Lab: Quarry, Reader}",
    "Workshop {Rocket (Shell); Lab; Lab: Quarry, Reader}",
    "Workshop {Rocket (Shell); Lab; Lab: Quarry, Reader, Pets}",
    "Workshop {Rocket (Shell); Lab: Quarry, Pets}",
    "Workshop {Rocket (Shell); Quarry}",
  ]);
});

test("the project over all enterprises has its own place on home, with its desks", () => {
  const { tree, tabs } = homeScene("Hub [HUB] (hub) *\n  News [↳] *\n  Old [↳]\nFirm *");
  const { meta, cards } = homePage(tabs, tree, NOW);
  deepStrictEqual([meta && drawn(meta), cards.map(drawn)], ["Hub (News)", ["Firm"]]);
  deepStrictEqual(homePage([], tree, NOW).meta?.node.workspace.name, "Hub");
});

const scenes = [...homeFixtures, ...homeStory];

test("home shows each project worked in once, whatever the tree", () => {
  for (const { title, outline } of scenes) {
    const { tree, tabs, worked } = homeScene(outline);
    const { meta, cards } = homePage(tabs, tree, NOW);
    const names = ({ node, desks }: HomeTile) => [node, ...desks].map(({ workspace }) => workspace.name);
    const shown = [...(meta ? [meta] : []), ...cards].flatMap((card) => [...names(card), ...card.runs.flatMap(({ tiles }) => tiles.flatMap(names))]);
    deepStrictEqual(shown.length, new Set(shown).size, title);
    // Only enterprises over the limit are left out.
    deepStrictEqual(worked.filter((name) => shown.includes(rootOf(tree, name)) && !shown.includes(name)), [], title);
  }
});

test("on home each tile is in the group of the nearest project above it that names one", () => {
  for (const { title, outline } of scenes) {
    const { tree, tabs } = homeScene(outline);
    for (const { runs } of homePage(tabs, tree, NOW).cards) {
      const names = new Set(runs.flatMap(({ path }) => path.map(({ workspace }) => workspace.name)));
      for (const { path, tiles } of runs) {
        for (const { node: { workspace } } of tiles) {
          equal(path.at(-1)?.workspace.name, pathTo(tree, workspace.name).slice(0, -1).filter((name) => names.has(name)).at(-1), `${title}: ${workspace.name}`);
        }
      }
    }
  }
});

test("empty levels between projects change nothing on home, over businesses and over desks", () => {
  for (const { title, outline } of scenes) {
    const { tree, tabs } = homeScene(outline);
    let id = 0;
    const stretch = (node: TreeNode, root = true): TreeNode => {
      let long: TreeNode = { ...node, children: node.children.map((child) => stretch(child, false)) };
      for (let level = 0; !root && level < 100; level += 1) {
        id += 1;
        long = { workspace: ws(`empty ${id}`, null), children: [long], code: null };
      }
      return long;
    };
    deepStrictEqual(home(tabs, tree.map((root) => stretch(root))), home(tabs, tree), title);
  }
});

const rootOf = (tree: readonly TreeNode[], name: string) => pathTo(tree, name)[0];
