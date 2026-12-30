// Focus tabs as Duet describes them. Duet owns the tabs and their order; the
// plugin shows them and adds only what BB knows: whether the section exists.

export type TabPlace = "pinned" | "active" | "basket";

/** A search page as Duet keeps it: where to look and what for. Its results are never saved. */
export interface SearchPage {
  /** The ID of the page, given by the plugin: `s_` and lowercase letters or digits. */
  search: string;
  /** Alpha paths of folders or files, each searched once. */
  in: string[];
  query: string;
  regex: boolean;
  case: boolean;
  word: boolean;
  include: string[];
  exclude: string[];
}

/** The last page of a tab, as saved with its ticket. A search is only its ID: it is defined among the open pages. */
export type SavedPage = { file: string } | { url: string; scroll?: number } | { thread: string } | { search: string };

/** A page kept open in the sidebar: a document or a folder by its alpha path, a website, or a search. */
export type OpenPage = { file: string } | { url: string; scroll?: number } | SearchPage;

export const isSearchPage = (page: OpenPage): page is SearchPage => "search" in page;

/** A tab in an answer of Duet. */
export interface DuetTab {
  /** Null for a New intent tab, which has its ID in `new`. */
  ticket: string | null;
  new?: string;
  place: TabPlace;
  sectionId: string | null;
  name: string | null;
  icon: string | null;
  /** A named hue. The local appearance supplies the paint. */
  color: string | null;
  shelf: "work" | "backlog" | "archive" | null;
  paused: string | null;
  page: SavedPage | null;
  /** Missing in an answer of a Duet that doesn't keep pages open yet. */
  open?: OpenPage[];
  /** The projects of its ticket, the owner last. Missing in an answer of a Duet that doesn't name them yet. */
  projects?: string[];
  errors: string[];
}

export interface IntentTab {
  /** The ticket number: a ticket has at most one tab. A New intent tab has an ID of its own, `new-1`. */
  id: string;
  /** A tab without a ticket yet: the navigator is in it, to choose one. */
  isNew?: true;
  /** Its ticket is known to have only a number so far. Not set when Duet couldn't tell. */
  unnamed?: true;
  /** The projects of its ticket, the owner last. Missing when Duet is too old to name them. */
  projects?: readonly string[];
  place: TabPlace;
  /** Null when the tab can't open; `errors` says why. */
  sectionId: string | null;
  name: string;
  emoji: string;
  color: string | null;
  archived: boolean;
  paused: string | null;
  page: SavedPage | null;
  /** What the person keeps open in the sidebar, in its order. The notepad is not listed: it is always open. */
  open: readonly OpenPage[];
  errors: string[];
}

/** A tab that has its BB section. Only such a tab shows threads. */
export type OpenableTab = IntentTab & { sectionId: string };

// Duet ticket numbers, never free-form text from writable thread metadata.
export function focusTicket(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^@?[A-Z]{3}[A-Z0-9][0-9]{2}$/.test(value)) return;
  return value.replace(/^@/, "");
}

const NEW_INTENT = { name: "New workspace", emoji: "🌱" };

export function toIntentTab(tab: DuetTab): IntentTab {
  const id = tab.ticket ?? tab.new ?? "";
  return {
    id,
    ...(tab.ticket === null ? { isNew: true } : {}),
    // A ticket that can't be found has no name either, but no shelf as well.
    ...(tab.ticket !== null && tab.name === null && tab.shelf !== null ? { unnamed: true } : {}),
    ...(tab.projects ? { projects: tab.projects } : {}),
    place: tab.place,
    sectionId: tab.sectionId,
    name: tab.ticket === null ? NEW_INTENT.name : tab.name || id,
    emoji: tab.ticket === null ? NEW_INTENT.emoji : tab.icon ?? "",
    color: typeof tab.color === "string" ? tab.color : null,
    archived: tab.shelf === "archive",
    paused: tab.paused,
    page: tab.page,
    open: tab.open ?? [],
    errors: tab.errors,
  };
}

export function isOpenable(tab: IntentTab): tab is OpenableTab {
  return tab.sectionId !== null;
}

/** A tab that can take a thread, or the reason there is none. */
export function tabForTicket(tabs: readonly IntentTab[], ticket: string): OpenableTab {
  const tab = tabs.find(({ id }) => id === ticket);
  if (!tab) throw new Error(`${ticket} has no tab. Open it from the navigator first.`);
  if (!isOpenable(tab)) throw new Error(`The tab of ${ticket} can't open: ${tab.errors[0] ?? "it has no BB section."}`);
  return tab;
}

// The BB section alone says which tab shows a thread. The ticket in the metadata
// is a record of where the thread was created, for finding it later.
export function threadDestination(tabs: readonly IntentTab[], ticket: string) {
  const { sectionId } = tabForTicket(tabs, ticket);
  return { sectionId, pluginMetadata: { tab: ticket } };
}

export function ticketForSection(
  tabs: readonly IntentTab[], sectionId: string | null | undefined,
): string | undefined {
  return sectionId ? tabs.find((tab) => tab.sectionId === sectionId)?.id : undefined;
}

/** Put the tabs where Duet's answer to a move says they are, without waiting for the next full answer. */
export function applyPlaces(
  tabs: readonly IntentTab[], { pinned, active }: { pinned: readonly string[]; active: readonly string[] },
): IntentTab[] {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const row = (ids: readonly string[], place: TabPlace) =>
    ids.flatMap((id) => byId.get(id) ?? []).map((tab): IntentTab => ({ ...tab, place, paused: null }));
  const listed = new Set([...pinned, ...active]);
  // A New intent tab has nothing to keep: off the bar it is gone.
  const basket = tabs.filter(({ id, isNew }) => !listed.has(id) && !isNew).map((tab): IntentTab =>
    tab.place === "basket" ? tab : { ...tab, place: "basket", paused: new Date().toISOString() });
  basket.sort((a, b) => Date.parse(b.paused ?? "1970-01-01") - Date.parse(a.paused ?? "1970-01-01"));
  return [...row(pinned, "pinned"), ...row(active, "active"), ...basket];
}

/** Where a move leaves the tabs on the bar. Duet does the same; this shows the result before it answers. */
export function movedPlaces(
  tabs: readonly IntentTab[], id: string, to: TabPlace, before?: string | null,
): { pinned: string[]; active: string[] } {
  const row = (place: TabPlace) => tabs.filter((tab) => tab.place === place).map((tab) => tab.id);
  const places = { pinned: row("pinned"), active: row("active") };
  const tab = tabs.find((tab) => tab.id === id);
  const from = tab?.place;
  if (!from || from === "basket" || (from === "pinned" && to === "basket") || (tab.isNew && to === "pinned")) return places;
  if (from === to && (before === undefined || before === id)) return places;
  const rest = { pinned: places.pinned.filter((row) => row !== id), active: places.active.filter((row) => row !== id) };
  if (to === "basket") return rest;
  const at = before ? rest[to].indexOf(before) : -1;
  rest[to].splice(at < 0 ? rest[to].length : at, 0, id);
  return rest;
}
