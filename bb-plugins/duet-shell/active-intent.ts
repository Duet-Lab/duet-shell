import { useSyncExternalStore } from "react";

type ActiveIntent = { id: string; path: string | null } | null;
let active: ActiveIntent = null;
const listeners = new Set<() => void>();

export function publishActiveIntent(next: ActiveIntent) {
  if (active?.id === next?.id && active?.path === next?.path) return;
  active = next === null ? null : { id: next.id, path: next.path };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useActiveIntent(): ActiveIntent {
  return useSyncExternalStore(subscribe, () => active, () => null);
}
