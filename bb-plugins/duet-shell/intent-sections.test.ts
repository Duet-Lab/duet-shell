import { deepStrictEqual, equal, throws } from "node:assert/strict";
import test from "node:test";
import {
  bindIntentSections,
  createIntentSelection,
  focusTicket,
  intentLabel,
  threadDestination,
} from "./intent-sections.ts";

test("tab labels omit only a matching focus ticket prefix without renaming the section", () => {
  const tab = { name: "LABX01 Studio", ticket: "@LABX01" };
  equal(intentLabel(tab), "Studio");
  equal(tab.name, "LABX01 Studio");
  equal(intentLabel({ name: "@LABX01 Studio", ticket: "LABX01" }), "Studio");
  equal(intentLabel({ name: "Studio", ticket: "LABX01" }), "Studio");
  equal(intentLabel({ name: "LABX01 Studio", ticket: "LABX02" }), "LABX01 Studio");
  equal(intentLabel({ name: "LABX01 Studio" }), "LABX01 Studio");
  equal(intentLabel({ name: "LABX01", ticket: "LABX01" }), "LABX01");
});

test("a composer targets its own tab even when another window selected a different one", () => {
  const sun = { ...intent("sun.yml", "Sun"), ticket: "@LABX01", sectionId: "s" };
  const moon = { ...intent("moon.yml", "Moon"), ticket: "LABX02", sectionId: "m" };
  const selection = createIntentSelection();
  const tabs = selection.refresh([sun, moon]);
  selection.select(moon.id);
  const target = threadDestination(tabs, focusTicket(sun.ticket)!, sun.id);
  deepStrictEqual(target, { sectionId: "s", pluginMetadata: { tab: "LABX01" } });
  equal(selection.sectionForNewThread({ ...target, originPluginId: "duet-shell", parentThreadId: null }), null);
});

test("a missing, reassigned or duplicated focus ticket cannot redirect a draft", () => {
  const sun = { ...intent("sun.yml", "Sun"), ticket: "LABX01", sectionId: "s" };
  const moon = { ...intent("moon.yml", "Moon"), ticket: "@LABX01", sectionId: "m" };
  equal(focusTicket(""), undefined);
  equal(focusTicket("LABX01 extra"), undefined);
  throws(() => threadDestination([], sun.ticket, sun.id), /No Intent Tab/);
  throws(() => threadDestination([moon], sun.ticket, sun.id), /changed/);
  throws(() => threadDestination([sun, moon], sun.ticket, sun.id), /Multiple/);
});

function intent(fileName: string, name: string) {
  return { id: fileName, fileName, name, emoji: "", color: null, path: null };
}

function section(id: string, name: string) {
  return { id, name, createdAt: 0, updatedAt: 0 };
}

test("reuses known sections and creates missing sections once", async () => {
  const existing = [
    section("sec_duet", "StudioDesk"),
    section("sec_research", "Research"),
    section("sec_personal", "Personal"),
  ];
  const created: string[] = [];
  const sections = {
    async list() {
      return existing;
    },
    async create({ name }: { name: string }) {
      created.push(name);
      const added = section("sec_new", name);
      existing.push(added);
      return added;
    },
  };
  const intents = [
    intent("Intent1.yaml", "StudioDesk"),
    intent("Intent2.yaml", "Research"),
    intent("Intent3.yml", "New"),
  ];
  const first = await bindIntentSections(intents, sections);
  deepStrictEqual(
    first.map(({ sectionId }) => sectionId),
    ["sec_duet", "sec_research", "sec_new"],
  );
  deepStrictEqual(await bindIntentSections(intents, sections), first);
  deepStrictEqual(created, ["New"]);
});

test("two files with the same label map to distinct BB sections", async () => {
  const intents = [
    intent("Research.yaml", "Research"),
    intent("Research.yml", "Research"),
    intent("Other.yaml", "Research (Research.yml)"),
  ];
  const tabs = await bindIntentSections(intents, {
    async list() {
      return [];
    },
    async create({ name }) {
      return section(name, name);
    },
  });
  deepStrictEqual(
    tabs.map(({ sectionId }) => sectionId),
    ["Research", "Research (Research.yml, 2)", "Research (Research.yml)"],
  );
});

test("unplaced top-level threads follow the acknowledged tab", () => {
  const selection = createIntentSelection();
  const duet = {
    ...intent("Intent1.yaml", "StudioDesk"),
    sectionId: "sec_duet",
    path: "@StudioDesk",
  };
  const research = {
    ...intent("Intent2.yaml", "Research"),
    sectionId: "sec_research",
  };
  const thread = {
    originPluginId: null,
    sectionId: null,
    parentThreadId: null,
  };
  selection.refresh([duet, research]);
  equal(selection.sectionForNewThread(thread), null);
  equal(selection.select(duet.id), true);
  equal(selection.get()?.path, "@StudioDesk");
  equal(selection.sectionForNewThread(thread), duet.sectionId);
  equal(selection.select("missing"), false);
  equal(selection.sectionForNewThread(thread), duet.sectionId);
  equal(selection.select(research.id), true);
  equal(selection.get()?.path, null);
  equal(selection.get(duet.id)?.path, "@StudioDesk");
  equal(selection.sectionForNewThread(thread), research.sectionId);
  equal(
    selection.sectionForNewThread({ ...thread, sectionId: "sec_other" }),
    null,
  );
  equal(
    selection.sectionForNewThread({ ...thread, parentThreadId: "thr_parent" }),
    null,
  );
  equal(
    selection.sectionForNewThread({
      ...thread,
      originPluginId: "other-plugin",
    }),
    null,
  );
  selection.refresh([duet]);
  equal(selection.sectionForNewThread(thread), null);
  selection.select(duet.id);
  equal(selection.select(null), true);
  equal(selection.get(), undefined);
  equal(selection.sectionForNewThread(thread), null);
});
