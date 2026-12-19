import { useSyncExternalStore } from "react";

/**
 * What the navigator keeps while its window is open: the search, the open
 * branches, and forms that aren't finished. The tree and the page are separate
 * parts of BB's layout and come and go with the route, so it can't live in them.
 */
interface NavigatorMemory {
  query: string;
  /** Branches the person opened or closed. Others follow the default. */
  branches: Readonly<Record<string, boolean>>;
  /** Unfinished names of new tickets and unfinished codes, by workspace. */
  names: Readonly<Record<string, string>>;
  codes: Readonly<Record<string, string>>;
  /**
   * What Duet is being asked to open, from any workspace. One thing at a time: a
   * request for a new ticket must not be repeated because its page was left.
   */
  opening: { workspace: string; what: string } | null;
  /** Grows with every answer to such a request: lists read before it no longer count. */
  answered: number;
  /**
   * How the last attempt in a workspace failed. It stays until the next one or until it is
   * dismissed. With `check` a new ticket may be there without a confirmation.
   */
  outcomes: Readonly<Record<string, { message: string; ticket?: string; check?: boolean } | undefined>>;
  /** The workspace on the page, so that the plus returns to it. */
  workspace: string;
  /** Grows when the tree has to be read again. */
  version: number;
}

let memory: NavigatorMemory = { query: "", branches: {}, names: {}, codes: {}, opening: null, answered: 0, outcomes: {}, workspace: "", version: 0 };
const listeners = new Set<() => void>();

export const chosenWorkspace = () => memory.workspace;
export const isOpening = () => memory.opening !== null;
export const answeredOpenings = () => memory.answered;

export function updateNavigator(change: (memory: NavigatorMemory) => Partial<NavigatorMemory>) {
  memory = { ...memory, ...change(memory) };
  for (const listener of listeners) listener();
}

export function useNavigatorMemory(): NavigatorMemory {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, () => memory, () => memory);
}
