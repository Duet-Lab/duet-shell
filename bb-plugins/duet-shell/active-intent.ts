import { useSyncExternalStore } from "react";
import type { IntentTab } from "./intent-sections";

type ActiveIntent = Pick<IntentTab, "id" | "sectionId" | "path" | "ticket" | "name" | "emoji"> | null;
let active: ActiveIntent = null;
let duetReady = false;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function publishActiveIntent(next: ActiveIntent) {
  if (active?.id === next?.id && active?.sectionId === next?.sectionId && active?.path === next?.path &&
      active?.ticket === next?.ticket && active?.name === next?.name &&
      active?.emoji === next?.emoji) return;
  active = next;
  notify();
}

export function activeIntent(): ActiveIntent {
  return active;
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
