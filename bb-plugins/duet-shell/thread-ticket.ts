import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { focusTicket, ticketForSection, type IntentTab } from "./tabs.ts";
import { loadThreadSection, type ThreadRow } from "./thread-section.ts";

type Threads = Pick<
  BbPluginApi["sdk"]["threads"],
  "get" | "list" | "getPluginMetadata" | "updatePluginMetadata" | "experimental_listPluginMetadata"
>;

const PAGE = 200;

/** Whether a BB section has any thread at all, hidden and archived ones included. */
export async function hasThreads(threads: Pick<Threads, "list">, sectionId: string): Promise<boolean> {
  for (const archived of [false, true]) {
    if ((await threads.list({ sectionId, archived, includeHidden: true, limit: 1 })).length) return true;
  }
  return false;
}

/**
 * Every thread keeps the ticket of the Intent Tab it was created in, as `tab` in
 * its plugin metadata. It is a record for finding threads later: the section
 * alone says which tab shows a thread, but BB clears it on every thread when
 * the section is deleted. A recorded ticket is never replaced here.
 *
 * Threads this plugin launches are created with the record. These two add it to
 * the rest: forks, side chats and handoffs, which BB creates itself.
 */
export function threadTickets(threads: Threads, tabs: () => readonly IntentTab[]) {
  const write = (threadId: string, tab: string) =>
    threads.updatePluginMetadata({ threadId, set: { tab } });

  return {
    /** For a thread BB has just created. */
    async record(thread: ThreadRow) {
      const ticket = ticketForSection(tabs(), await loadThreadSection(threads, thread));
      if (!ticket) return;
      const { tab } = await threads.getPluginMetadata({ threadId: thread.id });
      if (!focusTicket(tab)) await write(thread.id, ticket);
    },
    /** For threads created while the plugin or Duet wasn't running. Returns how many it filled. */
    async fill(signal?: AbortSignal) {
      let filled = 0;
      for (const { sectionId, id: ticket } of tabs()) {
        if (!sectionId) continue;
        for (const archived of [false, true]) {
          for (let offset = 0; ; offset += PAGE) {
            const page = await threads.list({
              sectionId, archived, includeHidden: true, limit: PAGE, offset, signal,
            });
            if (page.length) {
              const known = await threads.experimental_listPluginMetadata({
                threadIds: page.map(({ id }) => id), signal,
              });
              const recorded = new Set(
                known.threads.filter(({ metadata }) => focusTicket(metadata.tab)).map((row) => row.threadId),
              );
              for (const { id } of page) {
                if (recorded.has(id)) continue;
                signal?.throwIfAborted();
                await write(id, ticket);
                filled += 1;
              }
            }
            if (page.length < PAGE) break;
          }
        }
      }
      return filled;
    },
  };
}
