import { useSyncExternalStore } from "react";

/** The first thread of a new ticket, started from a New workspace tab: the ticket's page tells how it goes. */
type FirstLaunch = { state: "starting"; agent: string } | { state: "failed"; message: string };

let launches: Readonly<Record<string, FirstLaunch>> = {};
const listeners = new Set<() => void>();

export function setFirstLaunch(ticket: string, launch: FirstLaunch | null) {
  if (!launch && !(ticket in launches)) return;
  const { [ticket]: _before, ...rest } = launches;
  launches = launch ? { ...rest, [ticket]: launch } : rest;
  for (const listener of listeners) listener();
}

export function useFirstLaunch(ticket: string | undefined): FirstLaunch | undefined {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => ticket === undefined ? undefined : launches[ticket], () => undefined);
}
