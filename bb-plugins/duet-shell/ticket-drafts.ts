/**
 * Where the drafts of new tickets are. BB keeps the text and its attachments under a key;
 * this remembers whose key it is, so that what was written is found again after a failure.
 *
 * A New workspace tab has a draft for each project, for the life of its window. Tab IDs are
 * given out again, so a key is never made of one. Once the ticket has its number, the draft
 * belongs to the ticket in every window: its New thread form goes on with it.
 */
interface ProjectDraft {
  /** Empty when the tab is gone: any tab of this window can go on with it. */
  tab: string;
  project: string;
  key: string;
  /** A ticket was asked for with it, so it isn't dropped with its tab. */
  sent?: true;
}

interface TicketDraft {
  ticket: string;
  key: string;
  /** Chosen for the first thread. Gone once that thread has started. */
  agent?: string;
}

const PROJECTS_KEY = "duet-shell:new-ticket-drafts:v1";
const TICKETS_KEY = "duet-shell:ticket-drafts:v1";
const MAX_TICKETS = 200;

type Store = Pick<Storage, "getItem" | "setItem">;

export function ticketDrafts(session: () => Store, local: () => Store, newId: () => string) {
  // A blocked storage still leaves the drafts of this window reachable until it reloads.
  const memory = new Map<string, unknown[]>();
  function read<T>(storage: () => Store, name: string): T[] {
    try {
      const value: unknown = JSON.parse(storage().getItem(name) ?? "null");
      if (Array.isArray(value)) return value as T[];
    } catch {
      // Below.
    }
    return (memory.get(name) ?? []) as T[];
  }
  function write<T>(storage: () => Store, name: string, value: T[]) {
    memory.set(name, value);
    try {
      storage().setItem(name, JSON.stringify(value));
    } catch {
      // Above.
    }
  }
  const projects = () => read<ProjectDraft>(session, PROJECTS_KEY);
  const tickets = () => read<TicketDraft>(local, TICKETS_KEY);

  return {
    /** The key of a project's draft in a tab. One left by a tab that is gone is taken over. */
    ofProject(tab: string, project: string): string {
      const all = projects();
      const mine = (owner: string) => all.find((row) => row.project === project && row.tab === owner);
      const found = mine(tab) ?? mine("");
      if (found?.tab === tab) return found.key;
      const key = found?.key ?? `duet-shell:new-ticket:${newId()}`;
      write(session, PROJECTS_KEY, [...all.filter((row) => row !== found), { ...found, tab, project, key }]);
      return key;
    },
    sent(key: string) {
      write(session, PROJECTS_KEY, projects().map((row) => row.key === key ? { ...row, sent: true as const } : row));
    },
    /** Only these New workspace tabs are left. */
    keepTabs(tabs: readonly string[]) {
      const all = projects();
      const gone = ({ tab }: ProjectDraft) => tab !== "" && !tabs.includes(tab);
      if (all.some(gone)) {
        write(session, PROJECTS_KEY, all.flatMap((row) => !gone(row) ? row : row.sent ? { ...row, tab: "" } : []));
      }
    },
    /** The ticket has its number: the draft is the ticket's from now on, and the project gets another. */
    give(key: string, ticket: string, agent: string) {
      write(session, PROJECTS_KEY, projects().filter((row) => row.key !== key));
      write(local, TICKETS_KEY, [...tickets().filter((row) => row.ticket !== ticket), { ticket, key, agent }].slice(-MAX_TICKETS));
    },
    /**
     * The draft of a ticket's New thread form. The key stays after the first thread has started:
     * another window may still have its own words under it.
     */
    ofTicket(ticket: string): { key: string; agent?: string } {
      const { key, agent } = tickets().find((row) => row.ticket === ticket) ?? { key: `duet-shell:new-thread:${ticket}` };
      return { key, agent };
    },
    started(ticket: string) {
      const all = tickets();
      if (all.some((row) => row.ticket === ticket && row.agent)) {
        write(local, TICKETS_KEY, all.map(({ agent, ...row }) => row.ticket === ticket ? row : { ...row, ...(agent ? { agent } : {}) }));
      }
    },
  };
}

export const drafts = ticketDrafts(() => window.sessionStorage, () => window.localStorage, () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
