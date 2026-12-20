import { deepStrictEqual, equal, match } from "node:assert/strict";
import test from "node:test";
import { buildTree, codeProblem, filterTree, pathTo, shelfRows, type BoardTicket, type NavigatorWorkspace, type TreeNode, navigatorPage, navigatorSubPath } from "./navigator-api.ts";

const ws = (id: string, parent: string | null, code: string | null = null, type: NavigatorWorkspace["workspace_type"] = "ordinary"): NavigatorWorkspace => ({
  id, name: id, parent_id: parent, ticket_code: code, workspace_type: type, icon: null, description: null, manifest_error: type ? null : "broken",
});
const workspaces = [
  ws("Root", null), ws("Lab", "Root", "LAB"), ws("Desk", "Lab", "inherit"), ws("Agent", "Lab", "inherit", "agent"),
  ws("Under", "Agent", "inherit"), ws("Plain", "Lab"), ws("Broken", "Root", null, null), ws("Lost", "Root", "inherit"),
];
const outline = (nodes: readonly TreeNode[]): unknown[] => nodes.map(({ workspace, children }) =>
  children.length ? [workspace.name, outline(children)] : workspace.name);

test("agents are left out and what lies under them moves up", () => {
  deepStrictEqual(outline(buildTree(workspaces)), [["Root", [["Lab", ["Desk", "Under", "Plain"]], "Broken", "Lost"]]]);
});

test("a desk shows the nearest code above, and a workspace without the field shows none", () => {
  const [{ children }] = buildTree(workspaces);
  const codes = Object.fromEntries([...children[0].children, ...children].map(({ workspace, code }) => [workspace.name, code]));
  deepStrictEqual(codes, {
    Desk: { value: "LAB", inherited: true }, Under: { value: "LAB", inherited: true }, Plain: null,
    Lab: { value: "LAB", inherited: false }, Broken: null, Lost: null,
  });
});

test("a search keeps the way to a match, and a loop of parents ends", () => {
  const tree = buildTree(workspaces);
  deepStrictEqual(outline(filterTree(tree, "des")), [["Root", [["Lab", ["Desk"]]]]]);
  deepStrictEqual(pathTo(tree, "Desk"), ["Root", "Lab", "Desk"]);
  deepStrictEqual(pathTo(tree, "Agent"), []);
  equal(buildTree([ws("A", "B"), ws("B", "A")]).length, 0);
});

test("tickets stand under their program, on its shelf", () => {
  const ticket = (number: string, shelf: BoardTicket["shelf"], parent: string | null = null): BoardTicket =>
    ({ number, shelf, parent, name: number === "LAB002" ? "Roses" : "Other", ticket_type: "project", icon: null, description: null, error: null });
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
