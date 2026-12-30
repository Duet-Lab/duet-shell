import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import type { IntentTab } from "./tabs.ts";
import type { ThreadRow } from "./thread-section.ts";
import { hasThreads, threadTickets } from "./thread-ticket.ts";

type Row = ThreadRow & { archived?: boolean };

function fixture(rows: Row[], metadata: Record<string, Record<string, string>> = {}) {
  const tab = (id: string, sectionId: string | null): IntentTab => ({
    id, place: "active", sectionId, name: id, emoji: "", color: null, open: [],
    archived: false, paused: null, page: null, errors: [],
  });
  const state = { tabs: [tab("LABX01", "sun"), { ...tab("LABX02", "moon"), place: "basket" }, tab("LABX03", null)] as IntentTab[] };
  const sdk = {
    get: async ({ threadId }: { threadId: string }) => {
      const row = rows.find(({ id }) => id === threadId);
      if (!row) throw new Error("not found");
      return row;
    },
    list: async (f: { sectionId: string; archived: boolean; limit: number; offset: number }) =>
      rows.filter((r) => r.sectionId === f.sectionId && Boolean(r.archived) === f.archived)
        .slice(f.offset, f.offset + f.limit),
    getPluginMetadata: async ({ threadId }: { threadId: string }) => metadata[threadId] ?? {},
    experimental_listPluginMetadata: async ({ threadIds }: { threadIds: string[] }) => ({
      threads: threadIds.filter((id) => metadata[id]).map((threadId) => ({ threadId, metadata: metadata[threadId] })),
    }),
    updatePluginMetadata: async ({ threadId, set }: { threadId: string; set: { tab: string } }) =>
      (metadata[threadId] = { ...metadata[threadId], ...set }),
  };
  return { state, metadata, tickets: threadTickets(sdk as never, () => state.tabs) };
}

const row = (id: string, sectionId: string | null, rest: Partial<Row> = {}): Row =>
  ({ id, sectionId, parentThreadId: null, ...rest });

test("a thread BB creates gets the ticket of its tab once", async () => {
  const sideChat = row("side", null, {
    sourceThreadId: "root", visibility: "hidden", originKind: "fork", originPluginId: "side-chat",
  });
  const { tickets, metadata, state } = fixture([row("root", "sun"), sideChat], { launched: { tab: "LABX02" } });
  await tickets.record(row("fork", "moon"));
  await tickets.record(sideChat);
  await tickets.record(row("launched", "sun"));
  await tickets.record(row("classic", null));
  await tickets.record(row("untracked", "user section"));
  deepStrictEqual(metadata, { launched: { tab: "LABX02" }, fork: { tab: "LABX02" }, side: { tab: "LABX01" } });
  // The tab or its section can go: the record stays.
  state.tabs = [];
  await tickets.record(row("fork", null));
  equal(metadata.fork.tab, "LABX02");
});

test("missed threads are filled in, archived ones and later pages included", async () => {
  const many = Array.from({ length: 205 }, (_, i) => row(`t${i}`, "sun"));
  const { tickets, metadata } = fixture(
    [...many, row("archived", "moon", { archived: true }), row("other", "user section")],
    { t0: { tab: "LABX02" }, t1: { note: "kept" } },
  );
  equal(await tickets.fill(), 205);
  equal(metadata.t0.tab, "LABX02");
  deepStrictEqual(metadata.t1, { note: "kept", tab: "LABX01" });
  equal(metadata.t204.tab, "LABX01");
  equal(metadata.archived.tab, "LABX02");
  equal(metadata.other, undefined);
  equal(await tickets.fill(), 0);
});

test("an archived or a hidden thread is a thread too", async () => {
  const rows = [row("old", "sun", { archived: true })];
  const list = async (f: { sectionId: string; archived: boolean; includeHidden?: boolean }) =>
    f.includeHidden ? rows.filter((r) => r.sectionId === f.sectionId && Boolean(r.archived) === f.archived) : [];
  equal(await hasThreads({ list } as never, "sun"), true);
  equal(await hasThreads({ list } as never, "moon"), false);
});
