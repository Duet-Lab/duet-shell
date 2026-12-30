import { deepStrictEqual, equal, notEqual } from "node:assert/strict";
import test from "node:test";
import { ticketDrafts } from "./ticket-drafts.ts";

const storage = () => {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
};
let ids = 0;
/** A window has a session of its own; the local storage is common. */
const windowOf = (local = storage(), session = storage()) => ({ local, session, drafts: ticketDrafts(() => session, () => local, () => String(++ids)) });

test("each tab has a draft for each project, and it survives a reload", () => {
  const { local, session, drafts } = windowOf();
  const key = drafts.ofProject("new-1", "Lab");
  equal(drafts.ofProject("new-1", "Lab"), key);
  notEqual(drafts.ofProject("new-1", "Home"), key);
  notEqual(drafts.ofProject("new-2", "Lab"), key);
  equal(windowOf(local, session).drafts.ofProject("new-1", "Lab"), key);
});

test("a tab ID given out again doesn't bring back the draft of the closed one", () => {
  const { drafts } = windowOf();
  const key = drafts.ofProject("new-1", "Lab");
  drafts.keepTabs([]);
  notEqual(drafts.ofProject("new-1", "Lab"), key);
});

test("a draft sent without a confirmed ticket is found from any tab of its project", () => {
  const { drafts } = windowOf();
  const key = drafts.ofProject("new-1", "Lab");
  drafts.sent(key);
  drafts.keepTabs(["new-2"]);
  notEqual(drafts.ofProject("new-2", "Home"), key);
  equal(drafts.ofProject("new-2", "Lab"), key);
  notEqual(drafts.ofProject("new-3", "Lab"), key);
});

test("once the ticket has a number, the draft and its agent are the ticket's in every window", () => {
  const { local, drafts } = windowOf();
  const key = drafts.ofProject("new-1", "Lab");
  drafts.sent(key);
  drafts.keepTabs([]);
  drafts.give(key, "LAB001", "Gardener");
  notEqual(drafts.ofProject("new-1", "Lab"), key);
  const other = windowOf(local).drafts;
  deepStrictEqual(other.ofTicket("LAB001"), { key, agent: "Gardener" });
  deepStrictEqual(other.ofTicket("LAB002"), { key: "duet-shell:new-thread:LAB002", agent: undefined });
  // The first thread has started here; what the other window has written under the key stays reachable.
  drafts.started("LAB001");
  deepStrictEqual(other.ofTicket("LAB001"), { key, agent: undefined });
});

test("a blocked storage keeps the drafts until the window reloads", () => {
  const blocked = () => { throw new Error("blocked"); };
  const drafts = ticketDrafts(blocked, blocked, () => String(++ids));
  const key = drafts.ofProject("new-1", "Lab");
  equal(drafts.ofProject("new-1", "Lab"), key);
  drafts.give(key, "LAB001", "Gardener");
  equal(drafts.ofTicket("LAB001").key, key);
});
