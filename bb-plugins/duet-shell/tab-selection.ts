import type { IntentTab } from "./tabs.ts";

const MAX_WATCHED_CLIENTS = 32;
const DEFAULT_CLIENT_TTL_MS = 5 * 60_000;

export function createTabSelection(options: {
  now?: () => number;
  clientTtlMs?: number;
} = {}) {
  const now = options.now ?? Date.now;
  const clientTtlMs = options.clientTtlMs ?? DEFAULT_CLIENT_TTL_MS;
  let tabs: IntentTab[] = [];
  const watchedByClient = new Map<string, { intentId: string; updatedAt: number }>();

  function pruneExpired() {
    const cutoff = now() - clientTtlMs;
    for (const [clientId, entry] of watchedByClient) {
      if (entry.updatedAt <= cutoff) watchedByClient.delete(clientId);
    }
  }

  return {
    list() {
      return tabs;
    },
    get(intentId: string | undefined) {
      if (!intentId) return undefined;
      return tabs.find(({ id }) => id === intentId);
    },
    refresh(nextTabs: IntentTab[]) {
      tabs = nextTabs;
      pruneExpired();
      const validIds = new Set(tabs.map(({ id }) => id));
      for (const [clientId, entry] of watchedByClient) {
        if (!validIds.has(entry.intentId)) watchedByClient.delete(clientId);
      }
      return tabs;
    },
    watch(clientId: string, intentId: string | null) {
      pruneExpired();
      watchedByClient.delete(clientId);
      if (intentId === null) return true;
      if (!tabs.some(({ id }) => id === intentId)) return false;
      watchedByClient.set(clientId, { intentId, updatedAt: now() });
      while (watchedByClient.size > MAX_WATCHED_CLIENTS) {
        const oldest = watchedByClient.keys().next().value;
        if (oldest === undefined) break;
        watchedByClient.delete(oldest);
      }
      return true;
    },
    watchedTabs(): IntentTab[] {
      pruneExpired();
      const activeIds = new Set(
        [...watchedByClient.values()].map((entry) => entry.intentId),
      );
      return tabs.filter(({ id }) => activeIds.has(id));
    },
  };
}
