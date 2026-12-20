// What Duet tells the navigator, and what the tree makes of it. Duet decides what
// can be done with a workspace; the navigator only offers it.

export interface NavigatorWorkspace {
  id: string;
  name: string;
  icon: string | null;
  parent_id: string | null;
  description: string | null;
  /** The workspace's own code, `inherit`, or null when it has no tickets. */
  ticket_code: string | null;
  /** Null when the manifest can't be read; then `manifest_error` says why. */
  workspace_type: "ordinary" | "agent" | null;
  manifest_error: string | null;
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
 * The tree of businesses and desks. Agents are people to talk to, not places to
 * work, so they are left out, and what lies under them moves up to the nearest
 * workspace that is shown. The order is Duet's.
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
  const shown = workspaces.filter((workspace) => workspace.workspace_type !== "agent");
  const nodes = new Map(shown.map((workspace): [string, TreeNode] => {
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

/** The IDs on the way to a workspace, itself included; empty when it isn't in the tree. */
export function pathTo(nodes: readonly TreeNode[], name: string): string[] {
  for (const { workspace, children } of nodes) {
    if (workspace.name === name) return [workspace.id];
    const rest = pathTo(children, name);
    if (rest.length) return [workspace.id, ...rest];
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
