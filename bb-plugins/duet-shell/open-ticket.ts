import { callDuet, DuetError } from "./duet-api.ts";
import type { DuetTab, IntentTab } from "./tabs.ts";

/**
 * What the navigator asks to open: a ticket, a new one, or the Curator of a workspace.
 * Duet gives a new ticket only a number: the agent of its first thread names it.
 */
export type OpenRequest = (
  | { existing: string }
  | { workspace: string; new: true }
  | { workspace: string; home: true }
) & {
  /** The New intent tab where it was chosen. The ticket's tab takes its place. */
  instead?: string;
};

export const isNewTicket = (request: OpenRequest) => "new" in request;

interface OpenedTicket {
  ticket: { number: string; name: string | null };
  tab: DuetTab | null;
  errors?: string[];
}

export interface OpenResult {
  ticket: { number: string; name: string };
  /** Without a name the manager doesn't greet: the first words there are for the agent the person chooses. */
  named: boolean;
  /** Null when the ticket is there but its tab didn't open; `failure` says why. */
  tab: IntentTab | null;
  failure?: string;
  created: boolean;
  /** Agents that could not be brought up to date while the tab came back. */
  errors: string[];
}

/**
 * Open a ticket in its tab. Duet finds or creates the ticket and brings an
 * existing tab back; for a new tab the plugin adds the BB section.
 *
 * Nothing is undone after a failure. The ticket is in the navigator and the tab,
 * if it was written, opens on the next try. Only an empty section can be left.
 * Once the ticket has a number, a failure is part of the result and not an error:
 * the person must go on with that ticket, not create another one.
 */
export async function openTicket(request: OpenRequest, { backendUrl, createSection, known, fetchImpl }: {
  backendUrl: string;
  createSection: (ticket: string, name: string) => Promise<string>;
  known: (tab: DuetTab, instead?: string) => Promise<IntentTab>;
  fetchImpl?: typeof fetch;
}): Promise<OpenResult> {
  const open = (body: object) => callDuet<OpenedTicket>(backendUrl, "/navigator/open", { body, timeoutMs: 90_000, fetchImpl });
  const { instead } = request;
  const isNew = isNewTicket(request);
  let opened: OpenedTicket;
  try {
    opened = await open("existing" in request ? { existing: request.existing, instead }
      : isNew ? { workspace: request.workspace, new: "", instead } : request);
  } catch (error) {
    // Asking again could create a second ticket.
    if (error instanceof DuetError && error.status === null && isNew) {
      throw new DuetError("Duet didn't confirm the new ticket. Check whether it is in the list before you create it again.", null);
    }
    throw error;
  }
  const ticket = { number: opened.ticket.number, name: opened.ticket.name || opened.ticket.number };
  const named = Boolean(opened.ticket.name);
  const errors = opened.errors ?? [];
  try {
    if (opened.tab) return { ticket, named, tab: await known(opened.tab, instead), created: false, errors };
    const answer = await createTab(ticket);
    return { ticket, named, tab: await known(answer.tab, instead), created: answer.created, errors };
  } catch (error) {
    return { ticket, named, tab: null, created: false, errors, failure: error instanceof Error ? error.message : String(error) };
  }

  async function createTab({ number, name }: { number: string; name: string }) {
    const sectionId = await createSection(number, name);
    let answer: { created: boolean; tab: DuetTab };
    try {
      answer = await callDuet(backendUrl, "/tabs/create", { body: { ticket: number, sectionId, instead }, fetchImpl });
    } catch (error) {
      if (!(error instanceof DuetError) || error.status !== null) throw error;
      // The tab may have been written and only the answer lost. The section stays either way.
      const again = await open({ existing: number, instead });
      if (!again.tab) throw error;
      answer = { created: false, tab: again.tab };
    }
    return answer;
  }
}

/** The first message of the manager that starts with every new tab of a ticket that has a name. */
export const MANAGER = {
  agent: "Элон", title: "элон", model: "astra", effort: "high",
  message: "The person has just opened a workspace tab for this existing ticket for the first time. " +
    "Read its documents; stay strictly read-only (don't edit files or start the work). " +
    "In a few sharp lines say what this ticket is and what is actually alive vs stale in it now, " +
    "then give three concrete options: soft (sharpen/update the intent and take the key next step), " +
    "medium (cut scope down to the core), and hard (close to archive or drop it completely, and how to do so without breaking anything).",
} as const;
