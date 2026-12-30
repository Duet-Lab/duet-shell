import { useSyncExternalStore } from "react";
import type { OpenRequest } from "./open-ticket";
import type { IntentTab, OpenableTab, OpenPage } from "./tabs";
import type { Selection } from "./window-tabs";

// What this window has selected, for the parts of the plugin outside the bar.
interface WindowTab {
  selection: Selection | null;
  /** The selected tab, when it stands for a ticket. */
  tab: OpenableTab | null;
  /** The selected tab has no ticket yet and shows the navigator. */
  isNew: boolean;
  /** Every tab, in Duet's order. */
  tabs: readonly IntentTab[];
  duetReady: boolean;
}

let current: WindowTab = { selection: null, tab: null, isNew: false, tabs: [], duetReady: false };
const listeners = new Set<() => void>();

const shown = ({ selection, tab, tabs, duetReady }: WindowTab) =>
  JSON.stringify([selection, duetReady, tab && [tab.id, tab.sectionId, tab.name, tab.emoji, tab.color, tab.open, tab.errors],
    tabs.map(({ id, place, color, projects }) => [id, place, color, projects])]);

export function publishWindowTab(next: WindowTab) {
  const same = shown(current) === shown(next);
  // Keep the object when nothing visible changed, so that nobody renders again.
  if (same) return;
  current = next;
  for (const listener of listeners) listener();
}

export const navigatorSelected = (): boolean => current.isNew;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useActiveIntent(): OpenableTab | null {
  return useSyncExternalStore(subscribe, () => current.tab, () => null);
}

export function useWindowTabs(): readonly IntentTab[] {
  return useSyncExternalStore(subscribe, () => current.tabs, () => current.tabs);
}

export function useDuetReady(): boolean {
  return useSyncExternalStore(subscribe, () => current.duetReady, () => false);
}

/** The ticket is there, but its tab didn't open. Asking for a new ticket again would make a second one. */
export class TicketNotShownError extends Error {
  readonly ticket: string;
  constructor(ticket: string, reason: string) {
    super(`${ticket} is there, but its tab didn't open. ${reason}`);
    this.ticket = ticket;
  }
}

// The bar owns the tabs this window shows. After keeping a page open or closing it, the part
// that asked hands the bar Duet's answer, so the window shows it without waiting for the next poll.
let openPagesTaker: ((ticket: string, open: readonly OpenPage[]) => void) | null = null;

export function registerOpenPagesTaker(take: (ticket: string, open: readonly OpenPage[]) => void) {
  openPagesTaker = take;
  return () => {
    if (openPagesTaker === take) openPagesTaker = null;
  };
}

export const showOpenPages = (ticket: string, open: readonly OpenPage[]): void => openPagesTaker?.(ticket, open);

/** A ticket whose tab has opened. */
export interface OpenedTicket {
  /** Go to a thread that has started in it, if the person is still where the ticket's tab opened. */
  showThread: (threadId: string) => void;
}
/** `numbered` is called as soon as the ticket is known to exist, before its tab opens, and also when it doesn't. */
type TicketOpener = (request: OpenRequest, numbered?: (ticket: string) => void) => Promise<OpenedTicket>;

// The bar owns the selection. Other parts ask it to open a ticket.
let opener: TicketOpener | null = null;

export function registerTicketOpener(open: TicketOpener) {
  opener = open;
  return () => {
    if (opener === open) opener = null;
  };
}

// A request for a new thread counts as the person's choice, whichever way it comes.
let formOpener: (() => boolean) | null = null;

export function registerFormOpener(open: () => boolean) {
  formOpener = open;
  return () => {
    if (formOpener === open) formOpener = null;
  };
}

/** Show the new thread form of the tab on screen. False without a tab of a ticket. */
export const askForNewThread = (): boolean => formOpener?.() ?? false;

export const openTicketInTab: TicketOpener = (request, numbered) => {
  return opener ? opener(request, numbered) : Promise.reject(new Error("The tab bar isn't ready yet."));
};
