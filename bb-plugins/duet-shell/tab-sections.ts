import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { IntentTab } from "./tabs.ts";

type Sections = Pick<BbPluginApi["sdk"]["threadSections"], "list" | "create" | "update">;
type Section = { id: string; name: string };

const MAX_NAME_ATTEMPTS = 20;

/** `DUE102 Focus tabs`: the number comes first, so the section is easy to find in BB's own list. */
export function sectionName(ticket: string, name: string): string {
  return name === ticket ? ticket : `${ticket} ${name}`;
}

/** A section keeps its name when it only differs by the number added because the name was taken. */
function isNamed(section: Section, expected: string): boolean {
  return section.name === expected ||
    (section.name.startsWith(expected + " ") && /^\d+$/.test(section.name.slice(expected.length + 1)));
}

/** Try the name, then the name with a number. BB answers 409 when another section has it. */
async function withFreeName<T>(name: string, attempt: (name: string) => Promise<T>): Promise<T> {
  for (let n = 1; ; n += 1) {
    try {
      return await attempt(n === 1 ? name : `${name} ${n}`);
    } catch (error) {
      const taken = error instanceof Error && "status" in error && error.status === 409;
      if (!taken || n === MAX_NAME_ATTEMPTS) throw error;
    }
  }
}

/**
 * The BB sections of tabs. A section is only ever found by its ID. None is
 * deleted here: BB would detach the threads someone moved into it meanwhile.
 */
export function tabSections(sections: Sections, warn: (message: string) => void) {
  // A rename that failed is not repeated every two seconds, only when a name changes.
  const failed = new Set<string>();
  return {
    async create(ticket: string, name: string): Promise<string> {
      return (await withFreeName(sectionName(ticket, name), (free) => sections.create({ name: free }))).id;
    },
    /** Mark the tabs whose section is gone, and give the other sections the current name of the ticket. */
    async check(tabs: readonly IntentTab[]): Promise<IntentTab[]> {
      const existing = new Map((await sections.list()).map((row): [string, Section] => [row.id, row]));
      return Promise.all(tabs.map(async (tab) => {
        if (tab.sectionId === null) return tab;
        const section = existing.get(tab.sectionId);
        if (!section) {
          return { ...tab, sectionId: null, errors: [`BB has no section ${tab.sectionId}. It was deleted or is on another server.`, ...tab.errors] };
        }
        const expected = sectionName(tab.id, tab.name);
        const key = JSON.stringify([section.id, section.name, expected]);
        // Without its ticket a tab has no name of its own to give.
        if (tab.name !== tab.id && !isNamed(section, expected) && !failed.has(key)) {
          await withFreeName(expected, (name) => sections.update({ id: section.id, name })).catch((error: unknown) => {
            failed.add(key);
            warn(`Could not rename the section of ${tab.id}: ${error instanceof Error ? error.message : error}`);
          });
        }
        return tab;
      }));
    },
  };
}
