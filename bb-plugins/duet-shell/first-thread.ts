import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import type { AgentTarget } from "./agent-environment.ts";
import { tabForTicket, threadDestination, type IntentTab } from "./tabs.ts";

type Spawn = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];
type Input = NonNullable<Spawn["input"]>;

/** What a form of this plugin sends: BB's request, the agent, and the tab the thread belongs to. */
export interface StartRequest {
  tab: string;
  agent: string;
  request: NewThreadRequest;
}

/** Asks the agent of a ticket's first thread to set the ticket up. The person's own words stand before it. */
export const newTicketNote = (ticket: string): string => `

---
Note from Duet: the message above starts a new ticket, ${ticket}. It has only a number so far.
Once you understand what the person wants, and before you start the work, set the ticket up
with one \`duet ticket edit ${ticket}\` call (\`--name\`, \`--icon\`, \`--description\` in the manner of its
neighbors). If it clearly belongs to more business desks, pass any already-listed additional
projects first and add the new ones after them with \`--additional @Project\` (repeating
\`--additional\` replaces the whole list), then re-run \`duet orient '@${ticket}'\` so you see
their modules and entry points. The folder moves with the name, so use \`@${ticket}\` or the path from
the answer from then on. Save the person's words verbatim in \`@${ticket}/INDEX.md\`.
Then go on with what they asked.`;

const TITLE_LENGTH = 80;

/** The person's first words as a title, or null when they sent only files. */
export function titleFrom(input: Input): string | null {
  const words = input.flatMap((part) => part.type === "text" && part.visibility !== "agent-only" ? [part.text] : [])
    .join(" ").replace(/\s+/gu, " ").trim();
  const letters = [...words];
  return letters.length > TITLE_LENGTH ? `${letters.slice(0, TITLE_LENGTH - 1).join("").trimEnd()}…` : words || null;
}

/**
 * Starts the threads of the plugin's forms.
 *
 * The first thread of a ticket without a name also gets the note that asks its agent to set
 * the ticket up. Whether it is the first is read from the ticket and its BB section, not
 * remembered by a window, so it holds after a failure, a reload, and in another window. While
 * that thread is starting, no other one starts in the ticket: two agents would rename one folder.
 */
export function threadStarter({ freshTabs, hasThreads, prepareAgent, spawn }: {
  /** The tabs as Duet has just described them. Rejects when it can't. */
  freshTabs: () => Promise<readonly IntentTab[]>;
  /** Whether a BB section has any thread at all, hidden and archived ones included. */
  hasThreads: (sectionId: string) => Promise<boolean>;
  prepareAgent: (name: string, tab: string, providerId: string) => Promise<AgentTarget>;
  spawn: (request: Spawn) => Promise<{ id: string }>;
}) {
  const starting = new Set<string>();
  // The check itself takes time, so checks of one ticket go one after another.
  const checks = new Map<string, Promise<unknown>>();

  function claimFirst(ticket: string): Promise<{ tabs: readonly IntentTab[]; first: boolean }> {
    const check = async () => {
      if (starting.has(ticket)) throw new Error(`${ticket} is starting its first thread. Send this again once it has opened.`);
      const tabs = await freshTabs();
      const tab = tabForTicket(tabs, ticket);
      const first = tab.unnamed === true && !await hasThreads(tab.sectionId);
      if (first) starting.add(ticket);
      return { tabs, first };
    };
    const mine = (checks.get(ticket) ?? Promise.resolve()).then(check, check);
    checks.set(ticket, mine);
    void mine.catch(() => {}).finally(() => { if (checks.get(ticket) === mine) checks.delete(ticket); });
    return mine;
  }

  return async ({ tab, agent, request }: StartRequest): Promise<string> => {
    const { tabs, first } = await claimFirst(tab);
    try {
      const { projectId, environmentId } = await prepareAgent(agent, tab, request.providerId);
      const input = request.input as Input;
      const thread = await spawn({
        ...request,
        projectId,
        environment: { type: "reuse", environmentId },
        // BB keeps only the values marked as the person's choice and takes the rest from the
        // project's defaults; the project is the agent's now, not the form's. What the form
        // shows is what the person sends, so every shown value counts as chosen.
        executionInputSources: {
          ...request.executionInputSources,
          providerId: "explicit",
          model: "explicit",
          reasoningLevel: "explicit",
          permissionMode: "explicit",
          ...(request.serviceTier === undefined ? {} : { serviceTier: "explicit" }),
        },
        ...threadDestination(tabs, tab),
        ...(first ? {
          input: [...input, { type: "text", text: newTicketNote(tab), mentions: [], visibility: "agent-only" }],
          // BB 0.52.0 would make the title of the note too.
          title: titleFrom(input) ?? tab,
        } : {}),
      } as Spawn);
      return thread.id;
    } finally {
      if (first) starting.delete(tab);
    }
  };
}
