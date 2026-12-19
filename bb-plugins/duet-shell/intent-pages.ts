import type { BbNavigate, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { focusTicket, type IntentTab } from "./intent-sections.ts";
import { focusIntentDraft } from "./new-thread-entry.ts";

type Thread = Pick<PluginSidebarThread, "id" | "sectionId" | "parentThreadId" | "isArchived" | "isHidden">;

export type ViewerPage =
  | { kind: "file"; intentId: string; path: string }
  | { kind: "web"; intentId: string; id: string; url: string };

type Page = ViewerPage | { kind: "thread"; id: string };

export function intentSubPath(intentId: string, path: string) {
  return `intent/${intentId}/${path}`;
}

// A child may be listed under its parent without having its own section.
function inSection(threads: readonly Thread[], id: string, sectionId: string): boolean {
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

export function createIntentPages() {
  const pages = new Map<string, { sectionId: string; root: string | null; page: Page }>();

  function get(tab: Pick<IntentTab, "id" | "sectionId" | "path">) {
    const saved = pages.get(tab.id);
    if (!saved || saved.sectionId !== tab.sectionId || saved.root !== tab.path) return;
    return saved.page;
  }

  return {
    get,
    leave(tab: IntentTab, threadId: string | null, viewer: ViewerPage | null, threads: readonly Thread[]) {
      let page: Page;
      if (threadId) {
        if (!inSection(threads, threadId, tab.sectionId)) return;
        page = { kind: "thread", id: threadId };
      } else {
        if (!viewer || viewer.intentId !== tab.id) return;
        page = viewer;
      }
      pages.set(tab.id, { sectionId: tab.sectionId, root: tab.path, page });
    },
    restore(tab: IntentTab, threads: readonly Thread[]) {
      const page = get(tab);
      if (page?.kind === "thread" && !inSection(threads, page.id, tab.sectionId)) return;
      if (page?.kind === "file" && (!tab.path || !page.path)) return;
      if (page?.kind === "web" && !webAddress(page.url)) return;
      return page;
    },
    forget(id: string) {
      pages.delete(id);
    },
  };
}

/**
 * The thread to show in place of one that was archived or deleted while it was
 * open: the tab's top-level thread with the latest activity, if any is left.
 */
export function nextThread(
  threads: readonly (Thread & Pick<PluginSidebarThread, "latestAttentionAt">)[],
  sectionId: string,
): string | undefined {
  return threads
    .filter((row) => row.sectionId === sectionId && row.parentThreadId === null &&
      !row.isArchived && !row.isHidden)
    .sort((a, b) => b.latestAttentionAt - a.latestAttentionAt)[0]?.id;
}

// Each BB window has its own renderer. Never put visited URLs in shared storage.
export const intentPages = createIntentPages();

export function openNewThread(
  navigate: Pick<BbNavigate, "toPluginPanel" | "toCompose">,
  tab: Pick<IntentTab, "id" | "ticket" | "sectionId">,
  replace = false,
) {
  intentPages.forget(tab.id);
  if (!focusTicket(tab.ticket)) {
    navigate.toCompose({ placement: { sectionId: tab.sectionId, pinned: false } });
  } else if (!focusIntentDraft(tab.id)) {
    navigate.toPluginPanel("new-thread", { replace });
  }
}
