import { invertedEffects } from "@codemirror/commands";
import { type Extension, RangeSet, RangeValue, StateEffect, StateField } from "@codemirror/state";
import type { LineBreak, OddBreak } from "./text-format.ts";

// The editor knows one kind of line break. Files with several kinds keep the rare ones here, each
// tied to its place in the text: it moves with the text, goes when its line break is deleted, and
// comes back with an undo.

class BreakKind extends RangeValue {
  readonly lineBreak: LineBreak;
  // Text typed on either side of the line break doesn't become a part of it.
  override startSide = 1;
  override endSide = -1;
  constructor(lineBreak: LineBreak) {
    super();
    this.lineBreak = lineBreak;
  }
  override eq(other: BreakKind) {
    return other.lineBreak === this.lineBreak;
  }
}

const KINDS: Record<LineBreak, BreakKind> = { "\n": new BreakKind("\n"), "\r\n": new BreakKind("\r\n"), "\r": new BreakKind("\r") };

export type OddBreaks = RangeSet<BreakKind>;
export const noOddBreaks: OddBreaks = RangeSet.empty;

export const toOddBreaks = (odd: readonly OddBreak[]): OddBreaks =>
  odd.length === 0 ? noOddBreaks : RangeSet.of(odd.map(({ at, lineBreak }) => KINDS[lineBreak].range(at, at + 1)));

export function listOddBreaks(breaks: OddBreaks): OddBreak[] {
  const odd: OddBreak[] = [];
  for (const cursor = breaks.iter(); cursor.value; cursor.next()) odd.push({ at: cursor.from, lineBreak: cursor.value.lineBreak });
  return odd;
}

export const sameOddBreaks = (a: OddBreaks, b: OddBreaks): boolean => a === b || (a.size === b.size && RangeSet.eq([a], [b]));

/** Replace them all, together with the text or on their own. */
export const setOddBreaks = StateEffect.define<OddBreaks>({ map: (breaks, changes) => breaks.map(changes) });

export const oddBreaks = StateField.define<OddBreaks>({
  create: () => noOddBreaks,
  update(breaks, transaction) {
    let next = breaks;
    if (transaction.docChanged && breaks.size > 0) {
      next = breaks.map(transaction.changes);
      const { doc } = transaction.state;
      // Text put in the place of a line break takes over its range, but isn't one.
      transaction.changes.iterChangedRanges((_fromA, _toA, from, to) => {
        next = next.update({
          filterFrom: from, filterTo: to,
          filter: (start, end) => end === start + 1 && start < doc.length && doc.lineAt(start).to === start,
        });
      });
    }
    for (const effect of transaction.effects) if (effect.is(setOddBreaks)) next = effect.value;
    return next;
  },
});

export const oddBreakHistory: Extension = invertedEffects.of((transaction) => {
  const before = transaction.startState.field(oddBreaks, false) ?? noOddBreaks;
  const touched = transaction.docChanged || transaction.effects.some((effect) => effect.is(setOddBreaks));
  const after = transaction.state.field(oddBreaks, false) ?? noOddBreaks;
  return touched && (before.size > 0 || after.size > 0) ? [setOddBreaks.of(before)] : [];
});
