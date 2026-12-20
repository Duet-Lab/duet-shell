import { deepStrictEqual, equal, match, rejects } from "node:assert/strict";
import test from "node:test";
import { firstMessage, MANAGER, openTicket, type OpenRequest } from "./open-ticket.ts";
import { toIntentTab, type DuetTab } from "./tabs.ts";

const tab = (ticket: string): DuetTab => ({
  ticket, place: "active", sectionId: "sec_new", name: "Garden", icon: "", color: null, filesRoot: null,
  shelf: "work", paused: null, page: null, errors: [],
});

function fixture() {
  const calls: string[] = [];
  const bodies: { instead?: string }[] = [];
  const state = { tab: null as DuetTab | null, lose: "" as "" | "open" | "create" | "cut", lostWrites: true, section: true };
  const run = (request: OpenRequest) => openTicket(request, {
    backendUrl: "http://duet",
    createSection: async (ticket, name) => {
      calls.push(`section ${ticket} ${name}`);
      if (!state.section) throw new Error("BB is busy");
      return "sec_new";
    },
    known: async (found) => toIntentTab(found),
    fetchImpl: (async (url: string, { body }: { body: string }) => {
      const path = new URL(url).pathname;
      calls.push(path);
      bodies.push(JSON.parse(body));
      if (path === "/navigator/open") {
        if (state.lose === "open") throw new Error("lost");
        if (state.lose === "cut") return new Response('{"ticket": {"num');
        return Response.json({ ticket: { number: "LAB001", name: "Garden" }, tab: state.tab, errors: [] });
      }
      const created = state.tab === null;
      if (state.lose !== "create" || state.lostWrites) state.tab ??= tab(JSON.parse(body).ticket);
      if (state.lose === "create") throw new Error("lost");
      return Response.json({ created, tab: state.tab });
    }) as never,
  });
  return { calls, bodies, state, run };
}

test("a ticket without a tab gets a section, then the tab", async () => {
  const { calls, run } = fixture();
  const { created, tab: opened } = await run({ existing: "LAB001" });
  deepStrictEqual([created, opened?.id], [true, "LAB001"]);
  deepStrictEqual(calls, ["/navigator/open", "section LAB001 Garden", "/tabs/create"]);
});

test("the New intent tab is named in every request, so that the ticket takes its place", async () => {
  const { bodies, state, run } = fixture();
  state.lose = "create";
  await run({ workspace: "Lab", prompt: "Let's plant a garden", instead: "new-1" });
  deepStrictEqual(bodies.map(({ instead }) => instead), ["new-1", "new-1", "new-1"]);
});

test("the first prompt goes to the manager, and Duet gets a ticket without a name", async () => {
  const { bodies, run } = fixture();
  const prompt = "I'd like a garden.\n\nMaybe with a pond?";
  await run({ workspace: "Lab", prompt });
  await run({ existing: "LAB001", prompt });
  deepStrictEqual(bodies[0], { workspace: "Lab", new: "" });
  deepStrictEqual(bodies.filter((body) => "prompt" in body), []);
  equal(firstMessage(prompt).endsWith(`\n\n${prompt}`), true);
  equal(firstMessage(), MANAGER.message);
});

test("a ticket with a tab makes nothing new", async () => {
  const { calls, state, run } = fixture();
  state.tab = tab("LAB001");
  equal((await run({ workspace: "Lab", home: true })).created, false);
  deepStrictEqual(calls, ["/navigator/open"]);
});

test("a lost answer after the tab was written opens that tab and starts no second manager", async () => {
  const { calls, state, run } = fixture();
  state.lose = "create";
  equal((await run({ existing: "LAB001" })).created, false);
  deepStrictEqual(calls, ["/navigator/open", "section LAB001 Garden", "/tabs/create", "/navigator/open"]);
});

test("a tab that was not written is an error, and the next try starts with a new section", async () => {
  const { state, run, calls } = fixture();
  Object.assign(state, { lose: "create", lostWrites: false });
  const failed = await run({ existing: "LAB001" });
  deepStrictEqual([failed.ticket, failed.tab], [{ number: "LAB001", name: "Garden" }, null]);
  match(failed.failure!, /unreachable: lost/);
  state.lose = "";
  equal((await run({ existing: "LAB001" })).created, true);
  equal(calls.filter((call) => call.startsWith("section")).length, 2);
});

test("an unconfirmed new ticket is never asked for twice", async () => {
  for (const lose of ["open", "cut"] as const) {
    const { state, run, calls } = fixture();
    state.lose = lose;
    await rejects(run({ workspace: "Lab", prompt: "Let's plant a garden" }), /Check whether it is in the list/);
    deepStrictEqual(calls, ["/navigator/open"]);
  }
});

test("once the ticket has a number, a failure names it instead of inviting to create it again", async () => {
  const { state, run } = fixture();
  state.section = false;
  deepStrictEqual(await run({ workspace: "Lab", prompt: "Let's plant a garden" }), {
    ticket: { number: "LAB001", name: "Garden" }, tab: null, created: false, errors: [], failure: "BB is busy",
  });
});
