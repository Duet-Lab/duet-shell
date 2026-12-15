export interface IntentDefinition {
  id: string;
  fileName: string;
  bbProjectId?: string;
  ticket?: string;
  emoji: string;
  name: string;
  color: string | null;
  path: string | null;
}

export interface IntentTab extends IntentDefinition {
  sectionId: string;
}

// Duet ticket numbers, never free-form text from writable thread metadata.
export function focusTicket(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^@?[A-Z]{3}[A-Z0-9][0-9]{2}$/.test(value)) return;
  return value.replace(/^@/, "");
}

// The full name still identifies the BB section, even when it includes the ticket.
export function intentLabel({ name, ticket }: Pick<IntentDefinition, "name" | "ticket">): string {
  const code = focusTicket(ticket);
  if (!code) return name;
  const prefix = name.startsWith("@") ? `@${code}` : code;
  return name.startsWith(prefix + " ") ? name.slice(prefix.length).trimStart() || name : name;
}

export function intentForTicket(tabs: readonly IntentTab[], tab: string, expectedId?: string) {
  const matches = tabs.filter((t) => focusTicket(t.ticket) === tab);
  if (!matches.length) throw new Error(`No Intent Tab declares ticket: ${tab}.`);
  if (matches.length !== 1) throw new Error(`Multiple Intent Tabs declare ticket: ${tab}.`);
  if (expectedId !== undefined && matches[0].id !== expectedId) {
    throw new Error("The Intent Tab changed. Check the destination before sending.");
  }
  return matches[0];
}

export function threadDestination(tabs: readonly IntentTab[], tab: string, expectedId?: string) {
  const { sectionId } = intentForTicket(tabs, tab, expectedId);
  return { sectionId, pluginMetadata: { tab } };
}

interface Section {
  id: string;
  name: string;
}

interface ThreadSections {
  list(): Promise<readonly Section[]>;
  create(input: { name: string }): Promise<Section>;
}

export async function bindIntentSections(
  intents: readonly IntentDefinition[],
  sections: ThreadSections,
): Promise<IntentTab[]> {
  const idsByName = new Map(
    (await sections.list()).map(({ name, id }) => [name, id]),
  );
  const labels = new Set(intents.map(({ name }) => name));
  const claimedNames = new Set<string>();
  const tabs: IntentTab[] = [];
  for (const intent of intents) {
    let name = intent.name;
    if (claimedNames.has(name)) {
      // BB requires unique section names, even when two tabs share a label.
      name = `${intent.name} (${intent.fileName})`;
      for (let n = 2; labels.has(name) || claimedNames.has(name); n++) {
        name = `${intent.name} (${intent.fileName}, ${n})`;
      }
    }
    claimedNames.add(name);
    const sectionId = idsByName.get(name) ??
      (await sections.create({ name })).id;
    tabs.push({ ...intent, sectionId });
  }
  return tabs;
}

export function createIntentSelection() {
  let tabs: IntentTab[] = [];
  let activeId: string | null = null;

  return {
    get(intentId = activeId) {
      return tabs.find(({ id }) => id === intentId);
    },
    refresh(nextTabs: IntentTab[]) {
      tabs = nextTabs;
      if (!tabs.some(({ id }) => id === activeId)) activeId = null;
      return tabs;
    },
    select(intentId: string | null) {
      if (intentId !== null && !tabs.some(({ id }) => id === intentId)) {
        return false;
      }
      activeId = intentId;
      return true;
    },
    sectionForNewThread(thread: {
      originPluginId: string | null;
      sectionId: string | null;
      parentThreadId: string | null;
    }) {
      // Keep explicit placement, nesting, and plugin-owned threads intact.
      if (
        thread.originPluginId || thread.sectionId || thread.parentThreadId
      ) {
        return null;
      }
      return tabs.find(({ id }) => id === activeId)?.sectionId ?? null;
    },
  };
}
