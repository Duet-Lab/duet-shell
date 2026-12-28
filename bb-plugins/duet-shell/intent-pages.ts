import type { BbNavigate, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { focusIntentDraft } from "./new-thread-entry.ts";
import type { OpenableTab, OpenPage, SavedPage } from "./tabs.ts";

type Thread = Pick<PluginSidebarThread, "id" | "sectionId" | "parentThreadId" | "isArchived" | "isHidden">;
type DatedThread = Thread & Pick<PluginSidebarThread, "latestAttentionAt">;

export type ViewerPage =
  /**
   * A document or a folder by the alpha path the person reached it with; empty for the map of
   * the tab's folders. `canonical` is the one address of the same file, known once it is read.
   */
  | { kind: "file"; intentId: string; address: string; canonical?: string }
  | { kind: "web"; intentId: string; id: string; url: string; scroll?: number; touched?: boolean }
  /** A search page of the tab, by its ID. What it looks for is among the tab's open pages. */
  | { kind: "search"; intentId: string; id: string };

/**
 * `form`: the tab's New thread form. This window returns to it like to any page,
 * but Duet doesn't keep it: the draft itself lives in BB, under the ticket.
 */
export type Page = ViewerPage | { kind: "thread"; id: string } | { kind: "form"; intentId: string };

/** The site a saved web page opens in when no row of the sidebar has it. */
export const SAVED_SITE = "page";

/** The row of the sidebar a web address belongs to, among the tab's open pages and the built-in ones. */
export type SiteOf = (url: string, open: readonly OpenPage[]) => string | undefined;

export function intentSubPath(intentId: string, path: string) {
  return `intent/${intentId}/${path}`;
}

// A child may be listed under its parent without having its own section.
export function inSection(threads: readonly Thread[], id: string, sectionId: string): boolean {
  const visited = new Set<string>();
  let current: string | null = id;
  while (current && !visited.has(current)) {
    visited.add(current);
    const thread: Thread | undefined = threads.find((row) => row.id === current);
    if (!thread || thread.isArchived || thread.isHidden) return false;
    if (thread.sectionId !== null) return thread.sectionId === sectionId;
    current = thread.parentThreadId;
  }
  return false;
}

export function webAddress(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    // Ignore transient or invalid browser locations.
  }
  return null;
}

/** What Duet keeps of a page, or null for one that can't be reopened elsewhere. */
export function toSavedPage(page: Page): SavedPage | null {
  if (page.kind === "thread") return { thread: page.id };
  if (page.kind === "form") return null;
  if (page.kind === "file") return page.address ? { file: page.address } : null;
  if (page.kind === "search") return { search: page.id };
  const address = webAddress(page.url);
  if (!address) return null;
  const { username, password } = new URL(address);
  if (username || password) return null;
  return page.scroll === undefined ? { url: address } : { url: address, scroll: Math.round(page.scroll) };
}

/** A saved page in this tab. */
export function fromSavedPage(
  tab: Pick<OpenableTab, "id"> & { open?: readonly OpenPage[] }, saved: SavedPage, siteOf: SiteOf = () => undefined,
): Page {
  if ("thread" in saved) return { kind: "thread", id: saved.thread };
  if ("file" in saved) return { kind: "file", intentId: tab.id, address: saved.file };
  if ("search" in saved) return { kind: "search", intentId: tab.id, id: saved.search };
  const id = siteOf(saved.url, tab.open ?? []) ?? SAVED_SITE;
  return { kind: "web", intentId: tab.id, id, url: saved.url, scroll: saved.scroll };
}

/**
 * The last page of each tab in this window. It serves only switching between tabs.
 * A tab that comes back from the Basket, or a window that starts, takes the page
 * saved with the ticket: someone may have read further in another window.
 */
export function createIntentPages(siteOf?: SiteOf) {
  const pages = new Map<string, { sectionId: string; page: Page }>();

  function get(tab: Pick<OpenableTab, "id" | "sectionId">) {
    const saved = pages.get(tab.id);
    if (!saved || saved.sectionId !== tab.sectionId) return;
    return saved.page;
  }

  function usable(tab: OpenableTab, page: Page | undefined, threads: readonly Thread[]): page is Page {
    if (!page) return false;
    if (page.kind === "thread") return inSection(threads, page.id, tab.sectionId);
    if (page.kind === "form") return true;
    // A search that was closed, here or in another window, is no page to return to.
    if (page.kind === "search") return tab.open.some((row) => "search" in row && row.search === page.id);
    return page.kind === "file" || webAddress(page.url) !== null;
  }

  return {
    get,
    remember(tab: OpenableTab, page: Page) {
      pages.set(tab.id, { sectionId: tab.sectionId, page });
    },
    /** The page to show, and where it comes from. Without a usable one, the tab's freshest thread. */
    restore(tab: OpenableTab, threads: readonly DatedThread[]): { page: Page; from: "window" | "ticket" | "fallback" } | undefined {
      const seen = get(tab);
      if (usable(tab, seen, threads)) return { page: seen, from: "window" };
      const saved = tab.page ? fromSavedPage(tab, tab.page, siteOf) : undefined;
      if (!seen && usable(tab, saved, threads)) return { page: saved, from: "ticket" };
      const next = nextThread(threads, tab.sectionId);
      return next ? { page: { kind: "thread", id: next }, from: "fallback" } : undefined;
    },
    forget(id: string) {
      pages.delete(id);
    },
  };
}

/** The page on screen, if it belongs to the tab. A route of the previous tab doesn't. */
export function currentPage(
  tab: OpenableTab, threadId: string | null, viewer: ViewerPage | null, threads: readonly Thread[], onForm = false,
): Page | null {
  // The form always shows the selected tab.
  if (onForm) return { kind: "form", intentId: tab.id };
  if (threadId) return inSection(threads, threadId, tab.sectionId) ? { kind: "thread", id: threadId } : null;
  return viewer?.intentId === tab.id ? viewer : null;
}

/**
 * Tells Duet about the last page of a tab, but only after the person did
 * something: opened another page, scrolled a website and stopped, or left the
 * tab. A page that a restore or a fallback put on screen is not their choice.
 *
 * Duet keeps the page that arrives last, so each tab has one request at a time
 * and only the newest page waits behind it. A page counts as saved when Duet has
 * accepted it; after a refusal the next occasion sends it again.
 */
export function createPageSaver(
  send: (ticket: string, page: SavedPage) => Promise<unknown>,
  failed: (ticket: string, error: unknown) => void = () => {},
  delayMs = 2_000,
) {
  // `own` is false for a page that only stands in for one that is gone.
  const settled = new Map<string, { key: string; own: boolean }>();
  const lines = new Map<string, { page: SavedPage; next: SavedPage | null }>();
  let scrolling: { ticket: string; page: SavedPage; timer: ReturnType<typeof setTimeout> } | null = null;

  function cancel() {
    if (scrolling) clearTimeout(scrolling.timer);
    scrolling = null;
  }
  async function deliver(ticket: string, page: SavedPage) {
    const line: { page: SavedPage; next: SavedPage | null } = { page, next: null };
    lines.set(ticket, line);
    for (;;) {
      try {
        await send(ticket, line.page);
        settled.set(ticket, { key: JSON.stringify(line.page), own: true });
      } catch (error) {
        if (!line.next) failed(ticket, error);
      }
      if (!line.next) break;
      line.page = line.next;
      line.next = null;
    }
    lines.delete(ticket);
  }
  function opened(ticket: string, page: SavedPage) {
    cancel();
    const key = JSON.stringify(page);
    const line = lines.get(ticket);
    if (line) {
      line.next = JSON.stringify(line.page) === key ? null : page;
    } else if (settled.get(ticket)?.key !== key) {
      void deliver(ticket, page);
    }
  }
  function putAway(ticket: string, page: SavedPage) {
    cancel();
    const key = JSON.stringify(page);
    const known = settled.get(ticket);
    if (known?.key === key && !known.own) return;
    const line = lines.get(ticket);
    if (line) line.next = JSON.stringify(line.page) === key ? null : page;
    else void deliver(ticket, page);
  }
  return {
    opened,
    /**
     * The person paused the tab while this page was on screen. Duet gets it even if this
     * window has sent it before: another window may have sent a different one since.
     */
    putAway,
    /** The plugin itself put this page on screen: the one saved with the ticket, or one in its place. */
    shown(ticket: string, page: SavedPage, own: boolean) {
      settled.set(ticket, { key: JSON.stringify(page), own });
    },
    /** Saved once the scrolling has stopped. Another page or leaving the tab ends the wait. */
    scrolled(ticket: string, page: SavedPage) {
      cancel();
      scrolling = { ticket, page, timer: setTimeout(() => opened(ticket, page), delayMs) };
    },
    flush() {
      if (scrolling) opened(scrolling.ticket, scrolling.page);
    },
    /** The tab was away: what Duet has now may come from another window. Pages on their way still arrive. */
    forget(ticket: string) {
      if (scrolling?.ticket === ticket) cancel();
      settled.delete(ticket);
    },
  };
}

/**
 * The thread to show in place of one that was archived or deleted while it was
 * open: the tab's top-level thread with the latest activity, if any is left.
 */
export function nextThread(threads: readonly DatedThread[], sectionId: string): string | undefined {
  return threads
    .filter((row) => row.sectionId === sectionId && row.parentThreadId === null &&
      !row.isArchived && !row.isHidden)
    .sort((a, b) => b.latestAttentionAt - a.latestAttentionAt)[0]?.id;
}

export function openNewThread(
  navigate: Pick<BbNavigate, "toPluginPanel">, tab: Pick<OpenableTab, "id">, replace = false,
) {
  if (!focusIntentDraft(tab.id)) navigate.toPluginPanel("new-thread", { replace });
}
