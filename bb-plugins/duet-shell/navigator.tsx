import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  experimental_Icon as Icon, useBbNavigate, useRpc, type NewThreadRequest, type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { openTicketInTab, TicketNotShownError, useDuetReady, useWindowTabs, type OpenedTicket } from "./active-intent";
import { setFirstLaunch } from "./first-launch";
import {
  branchesOf, buildTree, codeProblem, filterTree, findNode, navigatorPage, navigatorSubPath,
  revealProject, setBranch, shelfRows, type BoardTicket, type NavigatorBoard, type NavigatorWorkspace, type OpenBranches, type TreeNode,
} from "./navigator-api";
import { NavigatorHome } from "./navigator-home";
import {
  answeredOpenings, isOpening, updateNavigator, updateNavigatorTab, useNavigatorMemory, useNavigatorTab,
} from "./navigator-store";
import { MANAGER, type OpenRequest } from "./open-ticket";
import type { rpcContract } from "./server";
import { reasonOf as text, startThread, ThreadForm } from "./thread-form";
import { drafts } from "./ticket-drafts";
import { decodeSubPath } from "./workspace-viewers";

/** Our server refuses with one of these codes. Any other failure leaves open what was done. */
const isRefusal = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && (error.code === "conflict" || error.code === "not_found");

/** Escape clears a search first. BB's own Escape would leave the navigator. */
function clearOnEscape(clear: () => void) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || !event.currentTarget.value) return;
    event.preventDefault();
    event.stopPropagation();
    clear();
  };
}

function useWorkspaces() {
  const rpc = useRpc<typeof rpcContract>();
  const ready = useDuetReady();
  const { version } = useNavigatorMemory();
  const [workspaces, setWorkspaces] = useState<NavigatorWorkspace[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    let live = true;
    rpc.call("navigatorWorkspaces").then(
      (answer) => { if (live) { setWorkspaces(answer.workspaces); setError(""); } },
      (cause: unknown) => { if (live) setError(text(cause)); },
    );
    return () => { live = false; };
  }, [rpc]);
  useEffect(() => { if (ready) return load(); }, [load, ready, version]);
  useEffect(() => {
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  const tree = useMemo(() => buildTree(workspaces ?? []), [workspaces]);
  return { workspaces, tree, error, load };
}

function Problem({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className="space-y-2 p-3 text-sm text-destructive">
      <p className="whitespace-pre-wrap">{message}</p>
      <button type="button" onClick={retry} className="rounded-md border border-border px-2.5 py-1 text-foreground hover:bg-muted">Retry</button>
    </div>
  );
}

function SearchField({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return (
    <label className="flex h-8 items-center gap-2 rounded-md border border-border bg-background px-2.5 text-sm focus-within:ring-2 focus-within:ring-ring">
      <Icon name="Search" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input type="text" value={value} aria-label={label} placeholder={label} onChange={(event) => change(event.target.value)}
        onKeyDown={clearOnEscape(() => change(""))}
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground" />
    </label>
  );
}

function CodeTag({ code }: { code: TreeNode["code"] }) {
  if (!code) return null;
  return (
    <span className={`shrink-0 font-mono text-[11px] ${code.inherited ? "text-muted-foreground" : "font-semibold text-sidebar-foreground"}`}>
      {code.inherited ? `[↳ ${code.value}]` : `[${code.value}]`}
    </span>
  );
}

// === The tree, in place of BB's thread list ===

const treeCss = `
[data-duet-navigator-tree] .dnt-fold { display: grid; grid-template-rows: 0fr; visibility: hidden; transition: grid-template-rows .2s ease, visibility .2s; }
[data-duet-navigator-tree] .dnt-fold > * { overflow: hidden; min-height: 0; }
[data-duet-navigator-tree] .dnt-fold[data-open] { grid-template-rows: 1fr; visibility: visible; }
[data-duet-navigator-tree] .dnt-chevron { transition: transform .2s ease; }
[data-duet-navigator-tree] [data-open] > .dnt-chevron { transform: rotate(90deg); }
[data-duet-navigator-tree] .dnt-root { border: 1px solid transparent; border-radius: 12px; margin-bottom: 2px; transition: background .2s, border-color .2s, box-shadow .2s, margin .2s; }
[data-duet-navigator-tree] .dnt-root > .dnt-row { min-height: 36px; border-radius: 11px; }
[data-duet-navigator-tree] .dnt-root[data-card] { margin: 8px 0; background: var(--background); border-color: var(--border); box-shadow: 0 1px 3px rgb(0 0 0 / .06); }
[data-duet-navigator-tree] .dnt-root[data-card] > .dnt-row { font-weight: 600; border-radius: 11px 11px 0 0; }
[data-duet-navigator-tree] .dnt-card { padding: 4px 6px 6px; border-top: 1px solid var(--border); }
@media (prefers-reduced-motion: reduce) { [data-duet-navigator-tree] * { transition: none !important; } }
`;
/** Longer than a branch takes to unfold: before that, its rows have no place to scroll to. */
const UNFOLDED_MS = 260;

function Chevron({ open, label, toggle }: { open: boolean; label: string; toggle: () => void }) {
  return (
    <button type="button" tabIndex={-1} aria-label={`${open ? "Close" : "Open"} ${label}`} onClick={toggle} data-open={open ? "" : undefined}
      className="flex size-7 shrink-0 items-center justify-center text-muted-foreground">
      <Icon name="ChevronRight" className="dnt-chevron size-3.5" aria-hidden="true" />
    </button>
  );
}

const Fold = ({ open, children }: { open: boolean; children: ReactNode }) =>
  <div className="dnt-fold" data-open={open ? "" : undefined}><div>{children}</div></div>;

const scrollToProject = (name: string) =>
  document.querySelector(`[data-duet-navigator-tree] [role="tree"] [data-workspace="${CSS.escape(name)}"]`)
    ?.scrollIntoView({ block: "nearest", behavior: "smooth" });

/** Go to a project and keep it in sight: open the way to it in the tree, close the rest, scroll to it. */
function useShowInTree(tab: string, tree: readonly TreeNode[]) {
  const navigate = useBbNavigate();
  return (name: string, open: OpenBranches) => {
    updateNavigatorTab(tab, () => ({ branches: revealProject(tree, open, name) }));
    navigate.toPluginPanel("navigator", { subPath: navigatorSubPath(tab, name) });
    window.setTimeout(() => scrollToProject(name), UNFOLDED_MS);
  };
}

export function NavigatorTree({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const { tab, workspace: selected } = navigatorPage(decodeSubPath(subPath));
  const { query, branches } = useNavigatorTab(tab);
  const { workspaces, tree, error, load } = useWorkspaces();
  const shown = useMemo(() => filterTree(tree, query), [tree, query]);
  // Nobody has touched the tree yet, or the window was reloaded: the way to the page is open.
  const open = useMemo(() => branches ?? revealProject(tree, [], selected), [branches, tree, selected]);
  // A search opens all it finds. What was open waits until it is over.
  const searching = query.trim() !== "";
  // The whole tree comes back around the project chosen in the search.
  const searched = useRef(false);
  useEffect(() => {
    if (searched.current && !searching && selected) {
      const timer = window.setTimeout(() => scrollToProject(selected), UNFOLDED_MS);
      searched.current = false;
      return () => window.clearTimeout(timer);
    }
    searched.current = searching;
  }, [searching, selected]);
  const setOpen = (next: OpenBranches) => { if (!searching) updateNavigatorTab(tab, () => ({ branches: next })); };
  const go = (name: string) => navigate.toPluginPanel("navigator", { subPath: navigatorSubPath(tab, name) });

  const showInTree = useShowInTree(tab, tree);

  const row = (node: TreeNode, depth: number) => {
    const { workspace, code, children } = node;
    const { name } = workspace;
    const root = depth === 0;
    const isOpen = children.length > 0 && (searching || open.includes(name));
    const toggle = (on: boolean) => setOpen(setBranch(tree, open, name, on));
    const rows = <ul role="group" className={root ? "dnt-card" : "pl-3"}>{children.map((child) => row(child, depth + 1))}</ul>;
    const tools = root && isOpen && !searching && children.some((child) => child.children.length) ? (
      <span className="mr-1.5 flex shrink-0 text-muted-foreground">
        <FoldButton sign="−" label={`Collapse everything in ${name}`} press={() => setOpen([name])} />
        <FoldButton sign="+" label={`Expand everything in ${name}`} press={() => setOpen(branchesOf(node))} />
      </span>
    ) : null;
    return (
      <li key={name} role="treeitem" aria-expanded={children.length ? isOpen : undefined} aria-selected={name === selected}
        className={root ? "dnt-root" : undefined} data-card={root && isOpen ? "" : undefined}>
        <div className={`dnt-row flex min-h-8 items-center rounded-md pr-2 text-sm ${name === selected ? "bg-sidebar-accent font-medium" : "hover:bg-sidebar-accent/60"}`}>
          {children.length ? <Chevron open={isOpen} label={name} toggle={() => toggle(!isOpen)} />
            : <span className="size-7 shrink-0" aria-hidden="true" />}
          <button type="button" data-workspace={name} aria-current={name === selected ? "page" : undefined}
            title={workspace.manifest_error ?? workspace.description ?? undefined}
            onClick={() => {
              // Found by a search, it stays in sight once the search is over.
              if (searching) return showInTree(name, open);
              // The name of an enterprise also opens its card. Deeper, only the arrow opens and closes.
              setOpen(root && children.length ? setBranch(tree, open, name, true) : open);
              go(name);
            }}
            onKeyDown={(event) => {
              if ((event.key !== "ArrowRight" && event.key !== "ArrowLeft") || !children.length) return;
              event.preventDefault();
              toggle(event.key === "ArrowRight");
            }}
            className="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left text-sidebar-foreground">
            <span aria-hidden="true">{workspace.icon}</span>
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {workspace.manifest_error ? <span role="img" aria-label={workspace.manifest_error} className="text-amber-500">⚠</span> : null}
          </button>
          {tools}
          <CodeTag code={code} />
        </div>
        {children.length ? <Fold open={isOpen}>{rows}</Fold> : null}
      </li>
    );
  };

  return (
    <nav aria-label="Projects" className="space-y-2 pt-1" data-duet-navigator-tree="">
      <style>{treeCss}</style>
      <SearchField label="Find a project or a desk" value={query} change={(value) => updateNavigatorTab(tab, () => ({ query: value }))} />
      {error ? <Problem message={error} retry={load} /> : null}
      <div>
        {workspaces === null ? (error ? null : <p className="px-2 text-sm text-muted-foreground">Loading…</p>) :
          shown.length ? <ul role="tree" aria-label="Projects">{shown.map((node) => row(node, 0))}</ul> :
            <p className="px-2 text-sm text-muted-foreground">Nothing found.</p>}
      </div>
    </nav>
  );
}

const FoldButton = ({ sign, label, press }: { sign: string; label: string; press: () => void }) => (
  <button type="button" aria-label={label} title={label} onClick={press}
    className="flex size-6 items-center justify-center rounded text-base font-normal leading-none hover:bg-sidebar-accent hover:text-sidebar-foreground">{sign}</button>
);

// === The page: tickets of the selected workspace, or home until one is selected ===

export function NavigatorPanel({ subPath }: PluginNavPanelProps) {
  const { tab, workspace: selected } = navigatorPage(decodeSubPath(subPath));
  const { workspaces, tree } = useWorkspaces();
  const tabs = useWindowTabs();
  const show = useShowInTree(tab, tree);
  useEffect(() => updateNavigatorTab(tab, () => ({ workspace: selected })), [tab, selected]);
  if (!selected) {
    if (workspaces === null) return null;
    return <NavigatorHome tree={tree} tabs={tabs} choose={(name) => {
      // A search left in the tree could hide the project.
      updateNavigatorTab(tab, () => ({ query: "" }));
      show(name, []);
    }} />;
  }
  return <Board key={`${tab}/${selected}`} tab={tab} workspace={selected} node={findNode(tree, selected)} workspaces={workspaces ?? []} />;
}

function Board({ tab, workspace, node, workspaces }: {
  tab: string; workspace: string; node: TreeNode | undefined; workspaces: readonly NavigatorWorkspace[];
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [read, setRead] = useState<{ board: NavigatorBoard; answered: number } | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const { opening: pending, outcomes, answered } = useNavigatorMemory();
  // After a request the list from before it proves nothing: a ticket whose confirmation was lost isn't in it.
  const board = read?.answered === answered ? read.board : null;
  const opening = pending && (pending.workspace === workspace && pending.tab === tab ? pending.what : "elsewhere");
  const outcome = outcomes[workspace];
  const [refusal, setRefusal] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // Only the latest request for the list counts: an answer held up from before would bring the old one back.
  const asking = useRef(0);
  const load = useCallback(() => {
    const mine = ++asking.current;
    const before = answeredOpenings();
    rpc.call("navigatorBoard", { workspace }).then(
      (answer) => { if (alive.current && mine === asking.current) { setRead({ board: answer, answered: before }); setError(""); } },
      (cause: unknown) => { if (alive.current && mine === asking.current) setError(text(cause)); },
    );
  }, [rpc, workspace]);
  // The board on screen reads again, also when another one, left since, sent the request.
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load, answered]);
  // A search would hide the ticket the person is asked to look for.
  useEffect(() => { if (outcome?.check) setQuery(""); }, [outcome]);

  /** One request at a time. The page it was sent from can be gone when the answer comes. */
  const ask = async (what: string, request: OpenRequest, numbered?: (ticket: string) => void): Promise<OpenedTicket> => {
    if (isOpening()) throw new Error("Duet is opening another ticket. Try again once it has opened.");
    const done = (outcome?: { message: string; ticket?: string; check?: boolean }) => updateNavigator((memory) => ({
      opening: null, answered: memory.answered + 1, outcomes: { ...memory.outcomes, [workspace]: outcome },
    }));
    updateNavigator((memory) => ({ opening: { tab, workspace, what }, outcomes: { ...memory.outcomes, [workspace]: undefined } }));
    try {
      // The ticket's tab takes the place of this one.
      const opened = await openTicketInTab(tab ? { ...request, instead: tab } : request, numbered);
      done();
      return opened;
    } catch (cause) {
      const ticket = cause instanceof TicketNotShownError ? cause.ticket : undefined;
      if (what !== "new" || ticket) done({ message: text(cause), ticket });
      else {
        // A refusal says itself what to do. Without one the ticket may be there.
        const advice = isRefusal(cause) ? "" : "\nThe new ticket isn't confirmed. Check whether it is in the list before you create it again.";
        done({ message: `${text(cause)}${advice}\nWhat you wrote is kept in the New ticket form.`, check: true });
      }
      throw cause;
    }
  };
  // The outcome is on the page.
  const open = (what: string, request: OpenRequest) => { if (!isOpening()) void ask(what, request).catch(() => {}); };

  /**
   * Make a ticket and start its first thread. Rejects unless the thread is known to have started:
   * the form then puts back what was written, under a key that by then may belong to the ticket.
   */
  const create = async (key: string, request: NewThreadRequest, agent: string) => {
    let ticket = "";
    if (!isOpening()) drafts.sent(key);
    let opened: OpenedTicket;
    try {
      opened = await ask("new", { workspace, new: true }, (number) => {
        // Before the window moves to the ticket's tab: its page needs all of this at once.
        ticket = number;
        drafts.give(key, number, agent);
        setFirstLaunch(number, { state: "starting", agent });
        updateNavigatorTab(tab, ({ forms }) => ({ forms: { ...forms, [workspace]: false } }));
      });
    } catch (cause) {
      if (ticket) setFirstLaunch(ticket, null);
      throw cause;
    }
    try {
      opened.showThread(await startThread(rpc, { tab: ticket, agent, request }));
    } catch (cause) {
      setFirstLaunch(ticket, { state: "failed", message: text(cause) });
      throw cause;
    }
    drafts.started(ticket);
    // The window is on its way to the thread. An empty form must not show up in between.
    window.setTimeout(() => setFirstLaunch(ticket, null), 1000);
  };

  const desk = board !== null && board.owner !== null && board.owner.name !== workspace;
  return (
    <div className="h-full overflow-y-auto" style={{ padding: "0 20px" }}>
      <div className="space-y-4" style={{ maxWidth: 780, margin: "28px auto 32px" }} data-duet-board={workspace}>
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <span aria-hidden="true">{node?.workspace.icon}</span><span className="min-w-0 break-words">{workspace}</span>
            </h1>
            {node?.workspace.description ? <p className="mt-1 text-sm text-muted-foreground">{node.workspace.description}</p> : null}
          </div>
          {board?.actions.includes("home") ? (
            <button type="button" disabled={opening !== null} onClick={() => open("home", { workspace, home: true })}
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {opening === "home" ? "Opening…" : desk ? "Open desk" : "Open project"}
            </button>
          ) : null}
        </header>
        {error ? <Problem message={error} retry={() => { setError(""); load(); }} /> : null}
        {outcome ? (
          <div role="alert" className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
            <p className="whitespace-pre-wrap">{outcome.message}</p>
            <div className="flex gap-2 text-foreground">
              {outcome.ticket ? (
                <button type="button" disabled={opening !== null} onClick={() => open(outcome.ticket!, { existing: outcome.ticket! })}
                  className="rounded-md border border-border bg-background px-2.5 py-1 hover:bg-muted disabled:opacity-50">Open {outcome.ticket}</button>
              ) : null}
              <button type="button" onClick={() => updateNavigator((memory) => ({ outcomes: { ...memory.outcomes, [workspace]: undefined } }))}
                className="rounded-md px-2.5 py-1 hover:bg-muted">Dismiss</button>
            </div>
          </div>
        ) : null}
        {board?.scan_error ? (
          <Problem message={`Nothing new can be opened here yet. ${refusal || board.scan_error}`}
            // Assigning the code it already has writes nothing and only scans.
            retry={() => void assign(desk ? null : board.code, board.owner?.name).then((reason) => setRefusal(reason ?? ""))} />
        ) : null}
        {board === null ? (error ? null : <p className="text-sm text-muted-foreground">Loading…</p>) :
          board.code === null ? <AssignCode board={board} workspaces={workspaces} assign={assign} /> : (
            <>
              {board.actions.includes("new") ? (
                <NewTicket tab={tab} workspace={workspace} create={create} />
              ) : null}
              {board.tickets.length > 8 || query ? <SearchField label="Find a ticket" value={query} change={setQuery} /> : null}
              <Shelf title="In work" tickets={board.tickets} shelf="work" query={query} opening={opening} open={open} />
              <Shelf title="Backlog" hint="Opening a ticket takes it into work" tickets={board.tickets} shelf="backlog" query={query} opening={opening} open={open} />
              {board.tickets.length === 0 ? <p className="text-sm text-muted-foreground">No tickets yet. Create the first one above.</p> : null}
              {desk ? <p className="text-xs text-muted-foreground">{board.owner?.name} keeps these tickets and gives the numbers.</p> : null}
            </>
          )}
      </div>
    </div>
  );

  /** Returns the refusal, or null when the code is written. */
  async function assign(own: string | null, inherit = board?.inherit_from?.name): Promise<string | null> {
    try {
      const answer = await rpc.call("assignCode", own ? { workspace, own } : { workspace, inherit: inherit ?? "" });
      updateNavigator((memory) => ({ version: memory.version + 1, codes: { ...memory.codes, [workspace]: "" } }));
      if (alive.current) { asking.current += 1; setRead({ board: answer, answered: answeredOpenings() }); }
      return null;
    } catch (cause) {
      return text(cause);
    }
  }
}

/** The form of a new ticket's first thread, the same as in the ticket's tab. */
function NewTicket({ tab, workspace, create }: {
  tab: string; workspace: string; create: (key: string, request: NewThreadRequest, agent: string) => Promise<void>;
}) {
  const open = useNavigatorTab(tab).forms[workspace] === true;
  const setOpen = (on: boolean) => updateNavigatorTab(tab, ({ forms }) => ({ forms: { ...forms, [workspace]: on } }));
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted">
        <Icon name="Plus" className="size-3.5" aria-hidden="true" />New ticket
      </button>
    );
  }
  return <NewTicketForm tab={tab} workspace={workspace} create={create} close={() => setOpen(false)} />;
}

function NewTicketForm({ tab, workspace, create, close }: {
  tab: string; workspace: string; create: (key: string, request: NewThreadRequest, agent: string) => Promise<void>; close: () => void;
}) {
  const [key] = useState(() => drafts.ofProject(tab, workspace));
  const color = useWindowTabs().find(({ id }) => id === tab)?.color ?? null;
  // BB takes Escape as the way back and would leave the navigator.
  const keepEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
  };
  // Its editor does so itself, before the key gets here, even while a menu of mentions is open.
  const keepEditorEscape = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLElement && event.target.isContentEditable) keepEscape(event);
  };
  return (
    <section aria-label="New ticket" className="pb-4" onKeyDown={keepEscape} onKeyDownCapture={keepEditorEscape}>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">New ticket</h2>
        <button type="button" onClick={close} className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted">Cancel</button>
      </div>
      <ThreadForm source={{ project: workspace }} draftKey={key} color={color} preferred={MANAGER.agent} focusRequest={1}
        send={(request, agent) => create(key, request, agent)} />
    </section>
  );
}

/** The page is one path in the header: opening the form goes one step further along it. */
export function useNavigatorTitle({ subPath }: PluginNavPanelProps) {
  const { tab, workspace } = navigatorPage(decodeSubPath(subPath));
  return useNavigatorTab(tab).forms[workspace] ? { title: "New thread" } : null;
}

function Shelf({ title, hint, tickets, shelf, query, opening, open }: {
  title: string; hint?: string; tickets: readonly BoardTicket[]; shelf: "work" | "backlog"; query: string;
  opening: string | null; open: (what: string, request: OpenRequest) => void;
}) {
  const rows = shelfRows(tickets, shelf, query);
  if (!rows.length) return null;
  return (
    <section aria-label={title}>
      <h2 className="flex items-baseline gap-2 border-b border-border pb-1.5 text-xs font-semibold text-muted-foreground">
        {title}<span className="font-normal">{rows.length}</span>{hint ? <span className="ml-auto font-normal">{hint}</span> : null}
      </h2>
      <ul className="pt-1">
        {rows.map(({ ticket, child }) => (
          <li key={ticket.number} className={child ? "ml-3 border-l border-border pl-3" : ""}>
            <button type="button" disabled={opening !== null} data-ticket={ticket.number} title={ticket.error ?? undefined}
              onClick={() => open(ticket.number, { existing: ticket.number })}
              className="flex min-h-9 w-full items-center gap-3 rounded-md px-2 py-1 text-left text-sm hover:bg-muted disabled:opacity-60">
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{ticket.number}</span>
              <span className={`min-w-0 truncate ${ticket.ticket_type === "task" || ticket.ticket_type === "project" ? "" : "font-semibold"}`}>{ticket.icon} {spaced(ticket.name)}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{ticket.description}</span>
              {ticket.error ? <span role="img" aria-label={ticket.error} className="text-amber-500">⚠</span> : null}
              {opening === ticket.number ? <span role="status" className="text-xs text-muted-foreground">Opening…</span> : null}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A folder name as words: `FocusTabs` is shown as `Focus Tabs`, as Duet names it elsewhere. */
function spaced(name: string): string {
  return name.replace(/_/g, " ").replace(/(?<=[\p{Ll}\p{Nd}])(?=\p{Lu})/gu, " ").replace(/(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu, " ").trim();
}

function AssignCode({ board, workspaces, assign }: {
  board: NavigatorBoard; workspaces: readonly NavigatorWorkspace[]; assign: (own: string | null) => Promise<string | null>;
}) {
  const { workspace, inherit_from: owner } = board;
  const code = useNavigatorMemory().codes[workspace] ?? "";
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");
  const problem = codeProblem(code, workspaces);
  const run = (own: string | null) => {
    setBusy(true);
    setRefusal("");
    void assign(own).then((reason) => { setBusy(false); setRefusal(reason ?? ""); });
  };
  return (
    <div className="mx-auto max-w-md space-y-5 py-8 text-center">
      <p className="text-sm text-muted-foreground">
        {workspace} doesn't keep tickets yet. {owner ? `Work on the tickets of ${owner.name}, or give it a code of its own.` : "Give it a ticket code to start work here."}
      </p>
      {owner ? (
        <button type="button" disabled={busy} onClick={() => run(null)} className="rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50">
          Keep tickets in {owner.name} <span className="font-mono text-xs text-muted-foreground">[↳ {owner.code}]</span>
        </button>
      ) : null}
      <form onSubmit={(event) => { event.preventDefault(); if (!problem && !busy) run(code); }} className="space-y-3">
        <input type="text" value={code} maxLength={3} aria-label="Ticket code" placeholder="ABC" autoCapitalize="characters" spellCheck={false}
          onChange={(event) => {
            const next = event.target.value.toUpperCase();
            setRefusal("");
            updateNavigator(({ codes }) => ({ codes: { ...codes, [workspace]: next } }));
          }}
          className="h-12 w-36 rounded-md border border-border bg-background text-center font-mono text-2xl tracking-[0.35em] outline-none focus:ring-2 focus:ring-ring" />
        <p role="status" className={`min-h-5 text-sm ${code.length === 3 && problem ? "text-destructive" : "text-muted-foreground"}`}>
          {problem ?? `The first ticket will be ${code}001`}
        </p>
        <button type="submit" disabled={busy || problem !== null} className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
          {busy ? "Assigning…" : "Assign code"}
        </button>
      </form>
      {refusal ? <p role="alert" className="text-sm text-destructive">{refusal}</p> : null}
    </div>
  );
}
