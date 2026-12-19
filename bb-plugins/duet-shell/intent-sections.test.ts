import { deepStrictEqual, equal, match, throws } from "node:assert/strict";
import test from "node:test";
import {
  bindIntentSections,
  createIntentSelection,
  focusTicket,
  intentLabel,
  parseIntentYaml,
  threadDestination,
  ticketForSection,
  type IntentTab,
} from "./intent-sections.ts";

function intent(fileName: string, name: string, sectionId: string): IntentTab {
  return {
    id: fileName,
    fileName,
    sectionId,
    name,
    emoji: "",
    color: null,
    path: null,
  };
}

function section(id: string, name: string) {
  return { id, name, createdAt: 0, updatedAt: 0 };
}

test("tab labels omit only a matching focus ticket prefix without affecting section identity", () => {
  const tab = { name: "LABX01 Studio", ticket: "@LABX01" };
  equal(intentLabel(tab), "Studio");
  equal(tab.name, "LABX01 Studio");
  equal(intentLabel({ name: "@LABX01 Studio", ticket: "LABX01" }), "Studio");
  equal(intentLabel({ name: "Studio", ticket: "LABX01" }), "Studio");
  equal(intentLabel({ name: "LABX01 Studio", ticket: "LABX02" }), "LABX01 Studio");
  equal(intentLabel({ name: "LABX01 Studio" }), "LABX01 Studio");
  equal(intentLabel({ name: "LABX01", ticket: "LABX01" }), "LABX01");
});

test("parseIntentYaml requires explicit sectionId and handles inline comments on quoted scalars", () => {
  const raw = [
    "# Tab definition",
    'ticket: "LABX01" # focus ticket comment',
    "sectionId: sec_solar",
    'emoji: "☀️"',
    'name: "LABX01 Solar" # display name',
    'color: "#6b3fa0"',
    'path: "@StudioDesk"',
    "",
  ].join("\n");
  const parsed = parseIntentYaml("Solar.yaml", raw);
  equal(parsed.ticket, "LABX01");
  equal(focusTicket(parsed.ticket), "LABX01");
  equal(parsed.sectionId, "sec_solar");
  equal(parsed.name, "LABX01 Solar");
  equal(parsed.path, "@StudioDesk");

  throws(() => parseIntentYaml("NoSection.yaml", "ticket: LABX01\nname: Solar\n"), /Missing or invalid sectionId/);
  throws(() => parseIntentYaml("Empty.yaml", ""), /non-empty YAML mapping/);
  throws(() => parseIntentYaml("EmptyMap.yaml", "{}\n"), /Empty Intent Tab/);
  throws(() => parseIntentYaml("BadTicket.yaml", "ticket: la\nsectionId: sec_solar\n"), /Invalid ticket/);
  throws(() => parseIntentYaml("ArraySection.yaml", "ticket: LABX01\nsectionId: []\n"), /Missing or invalid sectionId/);
  throws(() => parseIntentYaml("BlankSection.yaml", 'ticket: LABX01\nsectionId: "   "\n'), /Missing or invalid sectionId/);
});

test("a composer targets its own tab section independently of other windows", () => {
  const sun = { ...intent("sun.yml", "Sun", "s"), ticket: "@LABX01" };
  const moon = { ...intent("moon.yml", "Moon", "m"), ticket: "LABX02" };
  const selection = createIntentSelection();
  const tabs = selection.refresh([sun, moon]);
  selection.watch("window-1", sun.id);
  selection.watch("window-2", moon.id);
  deepStrictEqual(
    selection.watchedTabs().map(({ id }) => id),
    [sun.id, moon.id],
  );
  const target = threadDestination(tabs, focusTicket(sun.ticket)!, sun.id);
  deepStrictEqual(target, { sectionId: "s", pluginMetadata: { tab: "LABX01" } });
  equal(ticketForSection(tabs, "s"), "LABX01");
  equal(ticketForSection(tabs, "m"), "LABX02");
  equal(ticketForSection(tabs, "unknown"), undefined);
  equal(ticketForSection(tabs, null), undefined);
});

test("a missing, reassigned or duplicated focus ticket cannot redirect a draft", () => {
  const sun = { ...intent("sun.yml", "Sun", "s"), ticket: "LABX01" };
  const moon = { ...intent("moon.yml", "Moon", "m"), ticket: "@LABX01" };
  equal(focusTicket(""), undefined);
  equal(focusTicket("LABX01 extra"), undefined);
  throws(() => threadDestination([], sun.ticket, sun.id), /No Intent Tab/);
  throws(() => threadDestination([moon], sun.ticket, sun.id), /changed/);
  throws(() => threadDestination([sun, moon], sun.ticket, sun.id), /Multiple/);
});

test("binds strictly by sectionId regardless of display names and reports unknown or duplicate sectionIds as conflicts", async () => {
  const existing = [
    section("sec_alpha", "Completely Renamed In BB"),
    section("sec_beta_1", "Research"),
    section("sec_beta_2", "Research Second"),
    section("sec_original", "OriginalProject"),
  ];
  const sections = {
    async list() {
      return existing;
    },
  };

  // Two tabs with identical display name "Research" and a renamed BB section all
  // bind purely by sectionId without touching section names or creating anything.
  const clean = await bindIntentSections(
    [
      intent("Alpha.yaml", "StudioDesk", "sec_alpha"),
      intent("Research1.yaml", "Research", "sec_beta_1"),
      intent("Research2.yml", "Research", "sec_beta_2"),
    ],
    sections,
  );
  deepStrictEqual(
    clean.tabs.map(({ id, sectionId }) => [id, sectionId]),
    [
      ["Alpha.yaml", "sec_alpha"],
      ["Research1.yaml", "sec_beta_1"],
      ["Research2.yml", "sec_beta_2"],
    ],
  );

  // Unknown sectionId is reported as a conflict and omitted, never matched by name!
  const withUnknown = await bindIntentSections(
    [
      intent("Alpha.yaml", "StudioDesk", "sec_alpha"),
      intent("Deleted.yaml", "Research", "sec_gone"),
    ],
    sections,
  );
  deepStrictEqual(
    withUnknown.tabs.map(({ id, sectionId }) => [id, sectionId]),
    [["Alpha.yaml", "sec_alpha"]],
  );
  equal(withUnknown.conflicts.length, 1);
  match(withUnknown.conflicts[0], /Deleted\.yaml.*sec_gone/);

  // A copied YAML claims its original's section: neither binds until the person fixes it.
  const duplicate = await bindIntentSections(
    [
      intent("AAA001 Copy.yaml", "AAA001 Copy", "sec_original"),
      intent("ZZZ001 Original.yaml", "ZZZ001 Original", "sec_original"),
    ],
    sections,
  );
  deepStrictEqual(duplicate.tabs, []);
  equal(duplicate.conflicts.length, 1);
  match(duplicate.conflicts[0], /AAA001 Copy\.yaml, ZZZ001 Original\.yaml/);
});

test("multiple client windows watch their own active tabs and stale closed windows expire", () => {
  let clock = 10_000;
  const selection = createIntentSelection({ now: () => clock, clientTtlMs: 60_000 });
  const duet = {
    ...intent("Intent1.yaml", "StudioDesk", "sec_duet"),
    path: "@StudioDesk",
  };
  const research = intent("Intent2.yaml", "Research", "sec_research");
  selection.refresh([duet, research]);
  equal(selection.get(undefined), undefined);
  equal(selection.watch("win-a", duet.id), true);
  equal(selection.watch("win-b", research.id), true);
  equal(selection.watch("win-c", "missing"), false);
  equal(selection.get(duet.id)?.path, "@StudioDesk");
  deepStrictEqual(
    selection.watchedTabs().map(({ id }) => id),
    [duet.id, research.id],
  );

  clock += 40_000;
  selection.watch("win-b", research.id);
  clock += 25_000;
  deepStrictEqual(
    selection.watchedTabs().map(({ id }) => id),
    [research.id],
  );

  selection.watch("win-b", null);
  deepStrictEqual(selection.watchedTabs(), []);
});
