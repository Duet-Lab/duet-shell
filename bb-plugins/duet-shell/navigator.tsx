import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import {
  experimental_Icon as Icon, experimental_VoiceInputTextarea as VoiceInputTextarea, useBbNavigate, useRpc, type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { openTicketInTab, TicketNotShownError, useDuetReady } from "./active-intent";
import {
  buildTree, codeProblem, filterTree, findNode, navigatorPage, navigatorSubPath, pathTo, shelfRows,
  type BoardTicket, type NavigatorBoard, type NavigatorWorkspace, type TreeNode,
} from "./navigator-api";
import {
  answeredOpenings, isOpening, updateNavigator, updateNavigatorTab, useNavigatorMemory, useNavigatorTab,
} from "./navigator-store";
import { isNewTicket, type OpenRequest } from "./open-ticket";
import type { rpcContract } from "./server";
import { decodeSubPath } from "./workspace-viewers";

const text = (error: unknown) => error instanceof Error ? error.message : String(error);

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

export function NavigatorTree({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const { tab, workspace: selected } = navigatorPage(decodeSubPath(subPath));
  const { branches } = useNavigatorMemory();
  const { query } = useNavigatorTab(tab);
  const { workspaces, tree, error, load } = useWorkspaces();
  const shown = useMemo(() => filterTree(tree, query), [tree, query]);
  // The way to the selected workspace is open even after a reload forgot the branches.
  const way = useMemo(() => new Set(pathTo(tree, selected).slice(0, -1)), [tree, selected]);
  const searching = query.trim() !== "";
  const isOpen = (id: string, depth: number) => searching || (branches[id] ?? (way.has(id) || depth === 0));
  const toggle = (id: string, open: boolean) =>
    updateNavigator((memory) => ({ branches: { ...memory.branches, [id]: open } }));

  const row = ({ workspace, children, code }: TreeNode, depth: number) => {
    const open = children.length > 0 && isOpen(workspace.id, depth);
    const isSelected = workspace.name === selected;
    return (
      <li key={workspace.id} role="treeitem" aria-expanded={children.length ? open : undefined} aria-selected={isSelected}>
        <div style={{ paddingLeft: depth * 14 }}
          className={`flex min-h-8 items-center rounded-md pr-2 text-sm ${isSelected ? "bg-sidebar-accent font-medium" : "hover:bg-sidebar-accent/60"}`}>
          {children.length > 0 ? (
            <button type="button" tabIndex={-1} aria-label={`${open ? "Close" : "Open"} ${workspace.name}`} onClick={() => toggle(workspace.id, !open)}
              className="flex size-7 shrink-0 items-center justify-center text-muted-foreground">
              <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5" aria-hidden="true" />
            </button>
          ) : <span className="size-7 shrink-0" aria-hidden="true" />}
          <button type="button" data-workspace={workspace.name} aria-current={isSelected ? "page" : undefined}
            title={workspace.manifest_error ?? workspace.description ?? undefined}
            onClick={() => navigate.toPluginPanel("navigator", { subPath: navigatorSubPath(tab, workspace.name) })}
            onKeyDown={(event) => {
              if ((event.key !== "ArrowRight" && event.key !== "ArrowLeft") || !children.length) return;
              event.preventDefault();
              toggle(workspace.id, event.key === "ArrowRight");
            }}
            className="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left text-sidebar-foreground">
            <span aria-hidden="true">{workspace.icon}</span>
            <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
            {workspace.manifest_error ? <span role="img" aria-label={workspace.manifest_error} className="text-amber-500">⚠</span> : null}
            <CodeTag code={code} />
          </button>
        </div>
        {open && <ul role="group">{children.map((child) => row(child, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <nav aria-label="Projects" className="space-y-2 pt-1" data-duet-navigator-tree="">
      <SearchField label="Find a project or a desk" value={query} change={(value) => updateNavigatorTab(tab, () => ({ query: value }))} />
      {error ? <Problem message={error} retry={load} /> : null}
      {workspaces === null ? (error ? null : <p className="px-2 text-sm text-muted-foreground">Loading…</p>) :
        shown.length ? <ul role="tree" aria-label="Projects">{shown.map((node) => row(node, 0))}</ul> :
          <p className="px-2 text-sm text-muted-foreground">Nothing found.</p>}
    </nav>
  );
}

// === The page: tickets of the selected workspace ===

export function NavigatorPanel({ subPath }: PluginNavPanelProps) {
  const { tab, workspace: selected } = navigatorPage(decodeSubPath(subPath));
  const { workspaces, tree } = useWorkspaces();
  useEffect(() => updateNavigatorTab(tab, () => ({ workspace: selected })), [tab, selected]);
  if (!selected) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        <p>Choose a project or a desk to see its tickets.<br />Nothing is created until you open something.</p>
      </div>
    );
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

  const open = async (what: string, request: OpenRequest) => {
    if (isOpening()) return;
    updateNavigator((memory) => ({ opening: { tab, workspace, what }, outcomes: { ...memory.outcomes, [workspace]: undefined } }));
    try {
      // The ticket's tab takes the place of this one, so what was typed here goes with it.
      await openTicketInTab(tab ? { ...request, instead: tab } : request);
      updateNavigator((memory) => ({ opening: null, answered: memory.answered + 1 }));
    } catch (cause) {
      const ticket = cause instanceof TicketNotShownError ? cause.ticket : undefined;
      // A refusal says itself what to do. Without one the ticket may be there.
      const advice = isNewTicket(request) && !ticket && !isRefusal(cause)
        ? "\nThe new ticket isn't confirmed. Check whether it is in the list before you create it again." : "";
      const prompt = ticket && "prompt" in request ? request.prompt : undefined;
      // The ticket exists: its prompt waits for its tab, not in the form that would create it again.
      if (ticket && isNewTicket(request)) updateNavigatorTab(tab, ({ prompts }) => ({ prompts: { ...prompts, [workspace]: "" } }));
      updateNavigator((memory) => ({
        opening: null,
        answered: memory.answered + 1,
        outcomes: { ...memory.outcomes, [workspace]: { message: text(cause) + advice, ticket, prompt, check: isNewTicket(request) && !ticket } },
      }));
    }
  };

  const desk = board !== null && board.owner !== null && board.owner.name !== workspace;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-4 p-4 md:p-6" data-duet-board={workspace}>
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-semibold">
              <span aria-hidden="true">{node?.workspace.icon}</span><span className="min-w-0 break-words">{workspace}</span>
            </h1>
            {node?.workspace.description ? <p className="mt-1 text-sm text-muted-foreground">{node.workspace.description}</p> : null}
          </div>
          {board?.actions.includes("home") ? (
            <button type="button" disabled={opening !== null} onClick={() => void open("home", { workspace, home: true })}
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
                <button type="button" disabled={opening !== null} onClick={() => void open(outcome.ticket!, { existing: outcome.ticket!, prompt: outcome.prompt })}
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
                <NewTicket tab={tab} workspace={workspace} busy={opening !== null} create={(prompt) => open("new", { workspace, prompt })} />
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

/** The first prompt of a new ticket. Its manager gets it and gives the ticket a name. */
function NewTicket({ tab, workspace, busy, create }: { tab: string; workspace: string; busy: boolean; create: (prompt: string) => Promise<void> }) {
  const draft = useNavigatorTab(tab).prompts[workspace] ?? "";
  const [open, setOpen] = useState(Boolean(draft));
  const [speaking, setSpeaking] = useState(false);
  const change = (prompt: string) => updateNavigatorTab(tab, ({ prompts }) => ({ prompts: { ...prompts, [workspace]: prompt } }));
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted">
        <Icon name="Plus" className="size-3.5" aria-hidden="true" />New ticket
      </button>
    );
  }
  const ready = draft.trim() !== "" && !busy && !speaking;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) void create(draft.trim());
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      // BB would leave the navigator. What is written stays: it can be long.
      event.preventDefault();
      event.stopPropagation();
    } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };
  return (
    <form onSubmit={submit} className="space-y-2 rounded-lg border border-border p-3">
      <VoiceInputTextarea autoFocus rows={4} value={draft} onValueChange={change} onVoiceInputActiveChange={setSpeaking} onKeyDown={onKeyDown}
        aria-label="First prompt of the new ticket" placeholder="What's on your mind? Write it as it comes."
        style={{ fieldSizing: "content", maxHeight: "50vh" } as CSSProperties}
        className="block w-full resize-none rounded-md border border-border bg-background px-2.5 py-2 text-sm outline-none focus:ring-2 focus:ring-ring" />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-xs text-muted-foreground">The intent manager will name the ticket and answer you.</p>
        <button type="button" onClick={() => { change(""); setOpen(false); }} className="rounded-md px-2.5 py-1.5 text-sm text-muted-foreground hover:bg-muted">Cancel</button>
        <button type="submit" disabled={!ready} className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50">
          {busy ? "Creating…" : "Create and open"}
        </button>
      </div>
    </form>
  );
}

function Shelf({ title, hint, tickets, shelf, query, opening, open }: {
  title: string; hint?: string; tickets: readonly BoardTicket[]; shelf: "work" | "backlog"; query: string;
  opening: string | null; open: (what: string, request: OpenRequest) => Promise<void>;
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
              onClick={() => void open(ticket.number, { existing: ticket.number })}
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
