import { callDuet, DuetError } from "./duet-api.ts";
import type { DuetAvailability, DuetStatusWire } from "./duet-connection.ts";
import { applyPlaces, toIntentTab, type DuetTab, type IntentTab, type OpenPage } from "./tabs.ts";

const TABS_TIMEOUT_MS = 10_000;

export interface TabsSnapshot {
  duetStatus: DuetStatusWire;
  intents: IntentTab[];
  /** What is wrong with the bar as a whole, not with one tab. */
  errors: string[];
}

/**
 * The last answer of Duet about tabs. When an answer doesn't come, the bar stays
 * as it was and says so: a stalled drive must not take the tabs away. Only when
 * Duet isn't running at all does BB show its plain self.
 */
export function createTabsState({ probe, sections, fetchImpl, changed }: {
  probe: () => Promise<DuetAvailability>;
  sections: { check(tabs: readonly IntentTab[]): Promise<IntentTab[]> };
  fetchImpl?: typeof fetch;
  /** Called when something a window shows has changed. The last page alone isn't such a thing. */
  changed: (snapshot: TabsSnapshot) => void;
}) {
  let availability: DuetAvailability = { state: "not-installed", message: "Duet hasn't been checked yet." };
  let snapshot: TabsSnapshot = { duetStatus: { state: "not-installed", message: availability.message }, intents: [], errors: [] };
  let digest = "";
  let refreshing: Promise<TabsSnapshot> | undefined;
  // Why the last request for the tabs failed while the previous ones are still shown; null after an answer.
  let stale: string | null = null;
  // An answer that was on its way while a tab moved may describe the bar before the move.
  let moves = 0;

  function publish(next: TabsSnapshot) {
    snapshot = next;
    const nextDigest = JSON.stringify({ ...next, intents: next.intents.map(({ page: _page, ...tab }) => tab) });
    if (nextDigest === digest) return;
    digest = nextDigest;
    changed(next);
  }

  async function load(): Promise<TabsSnapshot> {
    availability = await probe();
    if (availability.state !== "ready") {
      publish({ duetStatus: { state: availability.state, message: availability.message }, intents: [], errors: [] });
      return snapshot;
    }
    for (;;) {
      const before = moves;
      try {
        const answer = await callDuet<{ tabs: DuetTab[]; errors: string[] }>(
          availability.backendUrl, "/tabs", { timeoutMs: TABS_TIMEOUT_MS, fetchImpl });
        const intents = await sections.check(answer.tabs.map(toIntentTab));
        if (before !== moves) continue;
        stale = null;
        publish({ duetStatus: { state: "ready" }, intents, errors: answer.errors });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        stale = reason;
        // Nothing to keep on the first answer: name the reason instead of an empty bar.
        const kept = snapshot.duetStatus.state === "ready";
        publish(kept || error instanceof DuetError === false
          ? { duetStatus: { state: "ready" }, intents: snapshot.intents, errors: [`The tabs may be out of date. ${reason}`] }
          : { duetStatus: { state: "backend-offline", message: reason }, intents: [], errors: [] });
      }
      return snapshot;
    }
  }

  return {
    get availability() { return availability; },
    get snapshot() { return snapshot; },
    /** Why the tabs shown are those of an earlier answer, or null when Duet has just answered. */
    get stale() { return stale; },
    /** Ask Duet now. Calls made meanwhile share the answer. */
    refresh(): Promise<TabsSnapshot> {
      return (refreshing ??= load().finally(() => { refreshing = undefined; }));
    },
    /** The answer of Duet to a move. */
    moved(places: { pinned: string[]; active: string[] }): TabsSnapshot {
      moves += 1;
      publish({ ...snapshot, intents: applyPlaces(snapshot.intents, places) });
      return snapshot;
    },
    /** The answer of Duet to keeping a page open or closing it. */
    opened(ticket: string, open: readonly OpenPage[]): TabsSnapshot {
      moves += 1;
      publish({ ...snapshot, intents: snapshot.intents.map((tab) => tab.id === ticket ? { ...tab, open } : tab) });
      return snapshot;
    },
    /**
     * A tab that Duet has just described: new, brought back, or with a fresher last page.
     * `instead` is the New intent tab where its ticket was chosen. It goes, and a tab that joins the row takes its place.
     */
    async known(tab: DuetTab, instead?: string): Promise<IntentTab> {
      moves += 1;
      const [intent] = await sections.check([toIntentTab(tab)]);
      const rest = snapshot.intents.filter(({ id }) => id !== intent.id);
      const at = snapshot.intents.findIndex(({ id, place }) => id === intent.id && place === intent.place);
      if (at >= 0) rest.splice(at, 0, intent);
      else {
        const left = rest.findIndex(({ id }) => id === instead);
        const basket = rest.findIndex(({ place }) => place === "basket");
        rest.splice(left >= 0 ? left : basket < 0 ? rest.length : basket, 0, intent);
      }
      publish({ ...snapshot, intents: rest.filter(({ id }) => id !== instead) });
      return intent;
    },
  };
}

export type TabsState = ReturnType<typeof createTabsState>;
