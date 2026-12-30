// What Duet tells the navigator, and what the tree makes of it. Duet decides what
// can be done with a workspace; the navigator only offers it.

import { condense, type Condensed } from "./condensed-tree.ts";
import type { IntentTab } from "./tabs.ts";

export interface NavigatorWorkspace {
  id: string;
  name: string;
  icon: string | null;
  parent_id: string | null;
  description: string | null;
  /** The project's own code, `inherit`, or null when it has no tickets. */
  ticket_code: string | null;
  manifest_error: string | null;
  /** The project over all the others, such as the place to come to with anything. */
  meta?: boolean;
}

export interface BoardTicket {
  number: string;
  name: string;
  shelf: "work" | "backlog" | "archive";
  ticket_type: string;
  icon: string | null;
  description: string | null;
  parent: string | null;
  error: string | null;
}

export interface NavigatorBoard {
  workspace: string;
  owner: { name: string; folder: string } | null;
  code: string | null;
  tickets: BoardTicket[];
  actions: ("new" | "home" | "own" | "inherit")[];
  inherit_from: { name: string; folder: string; code: string } | null;
  /** After assigning a code: why the registry doesn't have it yet. */
  scan_error?: string | null;
}

export interface TreeNode {
  workspace: NavigatorWorkspace;
  children: TreeNode[];
  /** The code whose tickets it works on, and whether it comes from above. */
  code: { value: string; inherited: boolean } | null;
}

/**
 * The tree of projects and desks. Every entry in `/projects` is a real project;
 * an entry whose parent_id isn't in the list moves up to the nearest project shown.
 * The order is Duet's.
 */
export function buildTree(workspaces: readonly NavigatorWorkspace[]): TreeNode[] {
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const above = function* (workspace: NavigatorWorkspace) {
    const seen = new Set([workspace.id]);
    for (let next = byId.get(workspace.parent_id ?? ""); next && !seen.has(next.id); next = byId.get(next.parent_id ?? "")) {
      seen.add(next.id);
      yield next;
    }
  };
  const ownCode = ({ ticket_code: code }: NavigatorWorkspace) => code && code !== "inherit" ? code : null;
  const nodes = new Map(workspaces.map((workspace): [string, TreeNode] => {
    const own = ownCode(workspace);
    let code: TreeNode["code"] = own ? { value: own, inherited: false } : null;
    if (workspace.ticket_code === "inherit") {
      for (const ancestor of above(workspace)) {
        const value = ownCode(ancestor);
        if (value) { code = { value, inherited: true }; break; }
      }
    }
    return [workspace.id, { workspace, children: [], code }];
  }));
  const roots: TreeNode[] = [];
  for (const node of nodes.values()) {
    let parent: TreeNode | undefined;
    for (const ancestor of above(node.workspace)) {
      parent = nodes.get(ancestor.id);
      if (parent) break;
    }
    (parent?.children ?? roots).push(node);
  }
  return roots;
}

const matches = (text: string, query: string) => text.toLocaleLowerCase().includes(query);

/** The branches with a match, down to it. A match keeps everything under it. */
export function filterTree(nodes: readonly TreeNode[], query: string): TreeNode[] {
  const wanted = query.trim().toLocaleLowerCase();
  if (!wanted) return [...nodes];
  return nodes.flatMap((node) => {
    if (matches(node.workspace.name, wanted) || matches(node.code?.value ?? "", wanted)) return [node];
    const children = filterTree(node.children, query);
    return children.length ? [{ ...node, children }] : [];
  });
}

/** The names on the way to a workspace, itself included; empty when it isn't in the tree. */
export function pathTo(nodes: readonly TreeNode[], name: string): string[] {
  for (const { workspace, children } of nodes) {
    if (workspace.name === name) return [name];
    const rest = pathTo(children, name);
    if (rest.length) return [workspace.name, ...rest];
  }
  return [];
}

export function findNode(nodes: readonly TreeNode[], name: string): TreeNode | undefined {
  for (const node of nodes) {
    const found = node.workspace.name === name ? node : findNode(node.children, name);
    if (found) return found;
  }
}

// The navigator's page names the New intent tab it is in and the workspace chosen there.
// A page from before it did, or one opened by hand, has no tab.
export const navigatorSubPath = (tab: string, workspace: string) => [tab, workspace].filter(Boolean).join("/");

export function navigatorPage(decoded: string): { tab: string; workspace: string } {
  const [, tab = "", workspace = ""] = /^(?:(new-\d+)(?:\/|$))?(.*)$/.exec(decoded) ?? [];
  return { tab, workspace };
}

export interface TicketRow { ticket: BoardTicket; child: boolean }

/** A shelf as rows: programs and routines with their tickets under them, then the rest. */
export function shelfRows(tickets: readonly BoardTicket[], shelf: BoardTicket["shelf"], query = ""): TicketRow[] {
  const wanted = query.trim().toLocaleLowerCase();
  const here = tickets.filter((ticket) => ticket.shelf === shelf);
  const hit = (ticket: BoardTicket) => !wanted ||
    [ticket.number, ticket.name, ticket.description ?? ""].some((text) => matches(text, wanted));
  const groups = here.filter((ticket) => here.some(({ parent }) => parent === ticket.number));
  const grouped = new Set(groups.map(({ number }) => number));
  const row = (ticket: BoardTicket, child: boolean): TicketRow => ({ ticket, child });
  return [
    ...groups.flatMap((group) => {
      const children = here.filter(({ parent }) => parent === group.number);
      const found = hit(group) ? children : children.filter(hit);
      return hit(group) || found.length ? [row(group, false), ...found.map((ticket) => row(ticket, true))] : [];
    }),
    ...here.filter((ticket) => !grouped.has(ticket.number) && !grouped.has(ticket.parent ?? "") && hit(ticket))
      .map((ticket) => row(ticket, false)),
  ];
}

const RESERVED_CODES = new Set(["CON", "PRN", "AUX", "NUL"]);

/** What can be said about a code before Duet checks it against the disk. */
export function codeProblem(code: string, workspaces: readonly NavigatorWorkspace[]): string | null {
  if (!/^[A-Z]{3}$/.test(code)) return "Three Latin letters";
  if (RESERVED_CODES.has(code)) return `Windows can't create a folder named ${code}`;
  const owner = workspaces.find((workspace) => workspace.ticket_code === code);
  return owner ? `${code} is taken by ${owner.name}` : null;
}

// === The open branches ===

/** The names of one open root and of what is open under it. Not IDs: every scan gives new ones. */
export type OpenBranches = readonly string[];

/** Every branch of a node, itself included. */
export const branchesOf = (node: TreeNode): string[] =>
  node.children.length ? [node.workspace.name, ...node.children.flatMap(branchesOf)] : [];

/** Opening a root closes the others, and closing the open one forgets what was open in it. */
export function setBranch(tree: readonly TreeNode[], open: OpenBranches, name: string, on: boolean): OpenBranches {
  if (tree.some(({ workspace }) => workspace.name === name)) return open.includes(name) === on ? open : on ? [name] : [];
  const rest = open.filter((other) => other !== name);
  return on ? [...rest, name] : rest;
}

/** Open the way to a project and the project itself; what else is open in the same root stays. */
export function revealProject(tree: readonly TreeNode[], open: OpenBranches, name: string): OpenBranches {
  const way = pathTo(tree, name);
  if (!way.length) return open;
  return [...new Set([...(open.includes(way[0]) ? open : []), ...way])];
}

// === The home page ===

/** A business and the desks of it that were opened. */
export interface HomeTile { node: TreeNode; desks: TreeNode[] }
/**
 * Businesses that stand together. `path` names the projects that hold them, from the nearest one
 * with a tile of its own or, without such, from the outermost. Empty for a business nobody holds.
 */
export interface HomeRun { path: TreeNode[]; tiles: HomeTile[] }
/** An enterprise. Without runs only itself and its desks were opened. */
export interface HomeCard extends HomeTile { opened: boolean; runs: HomeRun[] }
/** The project over all enterprises has a place of its own and no card. */
export interface HomePage { meta: HomeCard | null; cards: HomeCard[] }

export const HOME_CARDS_LIMIT = 7;
const HOME_DAYS = 30;

/**
 * The projects opened lately: those of the tickets on the bar, of those paused within the last days
 * and of the pinned ones. A ticket opens the project it is in and all it was added to. Time decides
 * only what is here. Everything stands as in the tree, so it keeps its place from day to day.
 *
 * What a project is decides how it looks, wherever it stands. A desk keeps its tickets in the
 * business over it and holds nothing: it is a line under that business. Any other project that was
 * opened has a tile of its own. A project that wasn't is here only to name a group, see condense().
 */
export function homePage(tabs: readonly IntentTab[], tree: readonly TreeNode[], now: number, limit = HOME_CARDS_LIMIT): HomePage {
  const since = now - HOME_DAYS * 24 * 60 * 60 * 1000;
  // Latest first, for the limit: the bar in its order, then the Basket. When a pinned tab was last used nobody knows.
  const recent = [
    ...tabs.filter(({ place }) => place === "active"),
    ...tabs.filter(({ place, paused }) => place === "basket" && paused !== null && Date.parse(paused) >= since),
    ...tabs.filter(({ place }) => place === "pinned"),
  ];
  const names = [...new Set(recent.flatMap(({ projects }) => projects ?? []))];

  const isDesk = ({ code, children }: TreeNode) => code?.inherited === true && !children.length;
  const opened = new Set<TreeNode>();
  const desks = new Map<TreeNode, TreeNode[]>();
  /** `owner` is the nearest business above with tickets, however far. A desk was opened with it. */
  const mark = (node: TreeNode, owner: TreeNode | undefined) => {
    const desk = isDesk(node) && owner;
    if (names.includes(node.workspace.name)) {
      opened.add(desk || node);
      if (desk) desks.set(desk, [...(desks.get(desk) ?? []), node]);
    }
    for (const child of node.children) mark(child, node.code && !node.code.inherited ? node : owner);
  };
  for (const root of tree) mark(root, undefined);
  const tile = (node: TreeNode): HomeTile => ({ node, desks: desks.get(node) ?? [] });

  /** One branch makes no group: it stands next to the business it is in. */
  const abreast = (branch: Condensed<TreeNode>): Condensed<TreeNode>[] =>
    branch.children.length === 1 ? [{ ...branch, children: [] }, ...abreast(branch.children[0])] : [branch];
  /** The businesses one project holds, then the groups in it. A business with a group is a tile here and names the group. */
  const held = (path: TreeNode[], branches: readonly Condensed<TreeNode>[]): HomeRun[] => {
    const here = branches.flatMap(abreast);
    const tiles = here.filter(({ destination }) => destination).map(({ node }) => tile(node));
    return [
      ...(tiles.length ? [{ path, tiles }] : []),
      ...here.flatMap(({ node, destination, children }) => (children.length ? held(destination ? [node] : [...path, node], children) : [])),
    ];
  };
  const card = (root: TreeNode): HomeCard => ({
    ...tile(root), opened: opened.has(root),
    // Branch by branch, so that a group stands next to the business it is of.
    runs: condense(root.children, ({ children }) => children, (node) => opened.has(node)).flatMap((branch) => held([], [branch])),
  });
  const meta = tree.find(({ workspace }) => workspace.meta);
  const rootOf = (name: string) => tree.find((root) => root !== meta && pathTo([root], name).length);
  const latest = new Set([...new Set(names.flatMap((name) => rootOf(name) ?? []))].slice(0, limit));
  return {
    meta: meta ? card(meta) : null,
    cards: tree.filter((root) => latest.has(root)).map(card),
  };
}
