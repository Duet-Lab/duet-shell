import { isOpenable, type IntentTab } from "./tabs.ts";

// What a window has selected: the ID of a tab, or Classic BB, which Duet doesn't keep.
export const CLASSIC = "classic";
export type Selection = string;

const FIXED_PINS = 2;

export const pinnedTabs = (tabs: readonly IntentTab[]) => tabs.filter(({ place }) => place === "pinned");
export const activeTabs = (tabs: readonly IntentTab[]) => tabs.filter(({ place }) => place === "active");

/**
 * What has the third place: the last choice from the menu of pins beyond the first two,
 * be it a pin or Classic BB. It stays there until another takes over.
 */
export function thirdPlace(tabs: readonly IntentTab[], selected: Selection | null, previous: Selection | null): Selection | null {
  if (selected === CLASSIC) return CLASSIC;
  return pinnedTabs(tabs).slice(FIXED_PINS).find(({ id }) => id === selected)?.id ?? previous;
}

/** The first two pins always have an icon. The third place is empty when its tab is no longer pinned. */
export function visiblePins(tabs: readonly IntentTab[], third: Selection | null): IntentTab[] {
  return pinnedTabs(tabs).filter(({ id }, index) => index < FIXED_PINS || id === third);
}

export const canSelect = (tab: IntentTab) => tab.place !== "basket" && (tab.isNew === true || isOpenable(tab));

/** Where a window starts: its last tab if that is still on the bar, else the first one that opens, else Classic BB. */
export function initialSelection(tabs: readonly IntentTab[], stored: Selection | null): Selection {
  if (stored === CLASSIC) return stored;
  const onBar = tabs.filter(canSelect);
  return (onBar.find(({ id }) => id === stored) ?? onBar.find(({ place }) => place === "active") ?? onBar[0])?.id ?? CLASSIC;
}

/**
 * What a window selects when its tab leaves the bar, here or in another window:
 * the neighbor on the right, else on the left, else the first pin, else Classic BB.
 */
export function successor(before: readonly IntentTab[], now: readonly IntentTab[], gone: string): Selection {
  const row = activeTabs(before).map(({ id }) => id);
  const at = row.indexOf(gone);
  const left = new Set(now.filter(canSelect).filter(({ place }) => place === "active").map(({ id }) => id));
  return row.slice(at + 1).find((id) => left.has(id)) ??
    row.slice(0, Math.max(at, 0)).reverse().find((id) => left.has(id)) ??
    now.find((tab) => tab.place === "pinned" && canSelect(tab))?.id ?? CLASSIC;
}

export interface Box { left: number; width: number }

/**
 * The position a dragged tab would take: the neighbors it has passed by half of
 * their width make room. `boxes` are the tabs as they stood when the drag began.
 */
export function dropIndex(boxes: readonly Box[], from: number, shift: number): number {
  const start = boxes[from].left + shift;
  const end = start + boxes[from].width;
  let index = from;
  while (index + 1 < boxes.length && end > boxes[index + 1].left + boxes[index + 1].width / 2) index += 1;
  if (index > from) return index;
  while (index > 0 && start < boxes[index - 1].left + boxes[index - 1].width / 2) index -= 1;
  return index;
}

/** How far a neighbor moves to make room for the dragged tab. */
export function makeRoom(boxes: readonly Box[], from: number, to: number, index: number): number {
  if (index > from && index <= to) return -boxes[from].width;
  if (index < from && index >= to) return boxes[from].width;
  return 0;
}

/** The neighbor the dropped tab stands in front of, or null at the end of the row. */
export function neighborAfter(ids: readonly string[], from: number, to: number): string | null {
  const rest = ids.filter((_, index) => index !== from);
  return rest[to] ?? null;
}

export function pausedAgo(paused: string | null, now: number): string {
  const time = paused ? Date.parse(paused) : NaN;
  if (!Number.isFinite(time)) return "";
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
