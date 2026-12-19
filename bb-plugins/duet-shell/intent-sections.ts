import { isMap, parseDocument } from "yaml";

const SAFE_CSS_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl|oklch)a?\([0-9a-zA-Z.,%\s/-]+\)|[a-zA-Z]+)$/;

export interface IntentTab {
  id: string;
  fileName: string;
  sectionId: string;
  bbProjectId?: string;
  ticket?: string;
  emoji: string;
  name: string;
  color: string | null;
  path: string | null;
}

function scalarString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

// Duet ticket numbers, never free-form text from writable thread metadata.
export function focusTicket(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^@?[A-Z]{3}[A-Z0-9][0-9]{2}$/.test(value)) return;
  return value.replace(/^@/, "");
}

export function parseIntentYaml(fileName: string, source: string): IntentTab {
  const doc = parseDocument(source, { prettyErrors: false });
  if (doc.errors.length > 0) {
    throw new Error(`Invalid YAML in ${fileName}: ${doc.errors[0].message}`);
  }
  if (doc.contents === null || !isMap(doc.contents)) {
    throw new Error(`Expected a non-empty YAML mapping in ${fileName}.`);
  }
  const raw = (doc.toJS() ?? {}) as Record<string, unknown>;
  if (Object.keys(raw).length === 0) {
    throw new Error(`Empty Intent Tab mapping in ${fileName}.`);
  }
  if (typeof raw.sectionId !== "string" || raw.sectionId.trim().length === 0) {
    throw new Error(
      `Missing or invalid sectionId in ${fileName}: create a BB section first ("bb thread section create <name> --json") and set sectionId.`,
    );
  }
  if ("ticket" in raw) {
    const parsedTicket =
      typeof raw.ticket === "string" ? focusTicket(raw.ticket.trim()) : undefined;
    if (!parsedTicket) {
      throw new Error(`Invalid ticket in ${fileName}: expected a valid Duet ticket code.`);
    }
  }

  const sectionId = raw.sectionId.trim();
  const bbProjectId = scalarString(raw, "bbProjectId");
  const ticket = scalarString(raw, "ticket");
  const emoji = scalarString(raw, "emoji");
  const name = scalarString(raw, "name");
  const rawColor = scalarString(raw, "color");
  const path = scalarString(raw, "path");
  return {
    id: fileName,
    fileName,
    sectionId,
    // BB rejects the entire RPC response if a property is undefined.
    ...(bbProjectId ? { bbProjectId } : {}),
    ...(ticket ? { ticket } : {}),
    emoji,
    name: name || fileName.replace(/\.(?:ya?ml)$/i, "") || fileName,
    color: SAFE_CSS_COLOR_RE.test(rawColor) ? rawColor : null,
    path: path || null,
  };
}

// Strip a leading ticket code from the title-bar button label when the tab
// badge already displays the ticket code, without affecting section identity.
export function intentLabel({ name, ticket }: Pick<IntentTab, "name" | "ticket">): string {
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

// The BB section alone says which tab shows a thread. The ticket in the metadata
// is a record of where the thread was created, for finding it later.
export function threadDestination(tabs: readonly IntentTab[], tab: string, expectedId?: string) {
  const { sectionId } = intentForTicket(tabs, tab, expectedId);
  return { sectionId, pluginMetadata: { tab } };
}

export function ticketForSection(
  tabs: readonly IntentTab[],
  sectionId: string | null | undefined,
): string | undefined {
  if (!sectionId) return;
  const matches = tabs.filter((t) => t.sectionId === sectionId);
  if (matches.length !== 1) return;
  return focusTicket(matches[0].ticket);
}

interface Section {
  id: string;
}

interface ThreadSections {
  list(): Promise<readonly Section[]>;
}

export interface BindIntentSectionsResult {
  tabs: IntentTab[];
  conflicts: string[];
}

// A tab is bound to the BB section its YAML names, never by display name.
// Sections and files are only read here. A section that doesn't exist, or that
// several files claim, binds no tab: which of the files is right is for the
// person to say, and the answer doesn't depend on what was bound before.
export async function bindIntentSections(
  intents: readonly IntentTab[],
  sections: ThreadSections,
): Promise<BindIntentSectionsResult> {
  const existing = new Set((await sections.list()).map(({ id }) => id));
  const filesBySection = new Map<string, string[]>();
  for (const { sectionId, fileName } of intents) {
    filesBySection.set(sectionId, [...(filesBySection.get(sectionId) ?? []), fileName]);
  }
  const conflicts: string[] = [];
  for (const [sectionId, files] of filesBySection) {
    if (files.length > 1) {
      conflicts.push(
        `Duplicate sectionId "${sectionId}" in ${files.join(", ")}; assign a distinct sectionId to each tab.`,
      );
    } else if (!existing.has(sectionId)) {
      conflicts.push(
        `Intent Tab "${files[0]}" declares sectionId "${sectionId}", which does not exist in BB.`,
      );
    }
  }
  const tabs = intents.filter(
    ({ sectionId }) => existing.has(sectionId) && filesBySection.get(sectionId)!.length === 1,
  );
  return { tabs, conflicts };
}

const MAX_WATCHED_CLIENTS = 32;
const DEFAULT_CLIENT_TTL_MS = 5 * 60_000;

export function createIntentSelection(options: {
  now?: () => number;
  clientTtlMs?: number;
} = {}) {
  const now = options.now ?? Date.now;
  const clientTtlMs = options.clientTtlMs ?? DEFAULT_CLIENT_TTL_MS;
  let tabs: IntentTab[] = [];
  const watchedByClient = new Map<string, { intentId: string; updatedAt: number }>();

  function pruneExpired() {
    const cutoff = now() - clientTtlMs;
    for (const [clientId, entry] of watchedByClient) {
      if (entry.updatedAt <= cutoff) watchedByClient.delete(clientId);
    }
  }

  return {
    list() {
      return tabs;
    },
    get(intentId: string | undefined) {
      if (!intentId) return undefined;
      return tabs.find(({ id }) => id === intentId);
    },
    refresh(nextTabs: IntentTab[]) {
      tabs = nextTabs;
      pruneExpired();
      const validIds = new Set(tabs.map(({ id }) => id));
      for (const [clientId, entry] of watchedByClient) {
        if (!validIds.has(entry.intentId)) watchedByClient.delete(clientId);
      }
      return tabs;
    },
    watch(clientId: string, intentId: string | null) {
      pruneExpired();
      watchedByClient.delete(clientId);
      if (intentId === null) return true;
      if (!tabs.some(({ id }) => id === intentId)) return false;
      watchedByClient.set(clientId, { intentId, updatedAt: now() });
      while (watchedByClient.size > MAX_WATCHED_CLIENTS) {
        const oldest = watchedByClient.keys().next().value;
        if (oldest === undefined) break;
        watchedByClient.delete(oldest);
      }
      return true;
    },
    watchedTabs(): IntentTab[] {
      pruneExpired();
      const activeIds = new Set(
        [...watchedByClient.values()].map((entry) => entry.intentId),
      );
      return tabs.filter(({ id }) => activeIds.has(id));
    },
  };
}
