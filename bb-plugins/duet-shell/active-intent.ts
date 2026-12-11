import { useSyncExternalStore } from "react";

type ActiveIntent = { id: string; path: string | null } | null;
let active: ActiveIntent = null;
let duetReady = false;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function publishActiveIntent(next: ActiveIntent) {
  if (active?.id === next?.id && active?.path === next?.path) return;
  active = next === null ? null : { id: next.id, path: next.path };
  notify();
}

export function publishDuetReady(next: boolean) {
  if (duetReady === next) return;
  duetReady = next;
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useActiveIntent(): ActiveIntent {
  return useSyncExternalStore(subscribe, () => active, () => null);
}

export function useDuetReady(): boolean {
  return useSyncExternalStore(subscribe, () => duetReady, () => false);
}
