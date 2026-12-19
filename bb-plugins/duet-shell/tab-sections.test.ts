import { deepStrictEqual, equal, match } from "node:assert/strict";
import test from "node:test";
import { tabSections } from "./tab-sections.ts";
import type { OpenableTab } from "./tabs.ts";

const tab = (id: string, change: Partial<OpenableTab> = {}): OpenableTab => ({
  id, place: "active", sectionId: `sec_${id}`, name: id, emoji: "", color: null, path: "@Studio", root: "/studio",
  archived: false, paused: null, page: null, errors: [], ...change,
});

function fixture(names: Record<string, string>) {
  const calls: string[] = [];
  const warnings: string[] = [];
  const taken = (name: string, but?: string) => Object.entries(names).some(([id, other]) => id !== but && other === name);
  const conflict = () => Object.assign(new Error("HTTP 409"), { status: 409 });
  const sections = tabSections({
    list: async () => Object.entries(names).map(([id, name]) => ({ id, name })),
    async create({ name }: { name: string }) {
      calls.push(`create ${name}`);
      if (taken(name)) throw conflict();
      names.sec_new = name;
      return { id: "sec_new", name };
    },
    async update({ id, name }: { id: string; name: string }) {
      calls.push(`rename ${id} ${name}`);
      if (taken(name, id)) throw conflict();
      if (id === "sec_broken") throw new Error("offline");
      names[id] = name;
      return { id, name };
    },
  } as never, (message) => warnings.push(message));
  return { names, calls, warnings, sections };
}

test("a new section adds a number when its name is taken and never adopts the other one", async () => {
  const { sections, names, calls } = fixture({ sec_person: "LAB001 Garden", sec_other: "LAB001 Garden 2" });
  equal(await sections.create("LAB001", "Garden"), "sec_new");
  equal(names.sec_new, "LAB001 Garden 3");
  equal(calls.length, 3);
});

test("a section follows the name of its ticket, and a name with a number is left alone", async () => {
  const { sections, names, calls } = fixture({ sec_A: "LAB001 Old name", sec_B: "B Garden 2", sec_C: "C" });
  const tabs = [tab("A", { name: "Garden" }), tab("B", { name: "Garden" }), tab("C")];
  deepStrictEqual(await sections.check(tabs), tabs);
  equal(names.sec_A, "A Garden");
  await sections.check(tabs);
  deepStrictEqual(calls, ["rename sec_A A Garden"]);
});

test("a tab without its section doesn't open, whatever other sections are called", async () => {
  const { sections, calls } = fixture({ sec_X: "A Garden" });
  const [gone] = await sections.check([tab("A", { name: "Garden", errors: ["earlier"] })]);
  equal(gone.sectionId, null);
  match(gone.errors[0], /no section sec_A/);
  equal(gone.errors[1], "earlier");
  deepStrictEqual(calls, []);
});

test("a rename that fails is not repeated with every poll", async () => {
  const { sections, calls, warnings } = fixture({ sec_broken: "Old" });
  const tabs = [tab("A", { sectionId: "sec_broken", name: "Garden" })];
  for (let i = 0; i < 3; i += 1) deepStrictEqual(await sections.check(tabs), tabs);
  equal(calls.length, 1);
  match(warnings[0], /offline/);
});
