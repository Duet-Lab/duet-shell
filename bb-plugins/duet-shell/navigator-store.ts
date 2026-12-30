import { useSyncExternalStore } from "react";
import type { OpenBranches } from "./navigator-api";

/**
 * What the navigator keeps while its window is open: the search, the open
 * branches, and what is on its page. The tree and the page are separate
 * parts of BB's layout and come and go with the route, so it can't live in them.
 */
interface NavigatorMemory {
  /** What belongs to one New intent tab, by its ID. */
  pages: Readonly<Record<string, NavigatorTabMemory>>;
  /** Unfinished codes, by workspace. */
  codes: Readonly<Record<string, string>>;
  /**
   * What Duet is being asked to open, from any workspace. One thing at a time: a
   * request for a new ticket must not be repeated because its page was left.
   */
  opening: { tab: string; workspace: string; what: string } | null;
  /** Grows with every answer to such a request: lists read before it no longer count. */
  answered: number;
  /**
   * How the last attempt in a workspace failed. It stays until the next one or until it is
   * dismissed. A `ticket` is there without its tab. With `check` a new ticket may be there without a confirmation.
   */
  outcomes: Readonly<Record<string, { message: string; ticket?: string; check?: boolean } | undefined>>;
  /** Grows when the tree has to be read again. */
  version: number;
}

interface NavigatorTabMemory {
  /** The search in the tree. */
  query: string;
  /** What is open in the tree. Null until the person opens or closes something: the way to the page is. */
  branches: OpenBranches | null;
  /** Workspaces whose form of a new ticket is open. The page's title says so too. */
  forms: Readonly<Record<string, boolean>>;
  /** The workspace on the page, so that the tab returns to it. */
  workspace: string;
}

const EMPTY_TAB: NavigatorTabMemory = { query: "", branches: null, forms: {}, workspace: "" };
let memory: NavigatorMemory = { pages: {}, codes: {}, opening: null, answered: 0, outcomes: {}, version: 0 };
const listeners = new Set<() => void>();

export const chosenWorkspace = (tab: string) => memory.pages[tab]?.workspace ?? "";
export const isOpening = () => memory.opening !== null;
export const answeredOpenings = () => memory.answered;

export function updateNavigator(change: (memory: NavigatorMemory) => Partial<NavigatorMemory>) {
  memory = { ...memory, ...change(memory) };
  for (const listener of listeners) listener();
}

export function updateNavigatorTab(tab: string, change: (memory: NavigatorTabMemory) => Partial<NavigatorTabMemory>) {
  updateNavigator(({ pages }) => {
    const page = pages[tab] ?? EMPTY_TAB;
    return { pages: { ...pages, [tab]: { ...page, ...change(page) } } };
  });
}

/** The tab is gone. Its ID can be given out again. */
export function forgetNavigatorTab(tab: string) {
  if (tab in memory.pages) updateNavigator(({ pages: { [tab]: _gone, ...pages } }) => ({ pages }));
}

export const useNavigatorTab = (tab: string): NavigatorTabMemory => useNavigatorMemory().pages[tab] ?? EMPTY_TAB;

export function useNavigatorMemory(): NavigatorMemory {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, () => memory, () => memory);
}
