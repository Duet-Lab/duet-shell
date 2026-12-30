import { isolateHistory } from "@codemirror/commands";
import { diff } from "@codemirror/merge";
import { Annotation, ChangeSet, Compartment, EditorState, Text, Transaction, type Extension, type TransactionSpec } from "@codemirror/state";
import type { Draft, DraftStore } from "./draft-store.ts";
import type { Lock } from "./file-reader.ts";
import {
  listOddBreaks, noOddBreaks, oddBreakHistory, oddBreaks, type OddBreaks, sameOddBreaks, setOddBreaks, toOddBreaks,
} from "./line-breaks.ts";
import { closeText, openText, type TextFormat } from "./text-format.ts";

// One document being edited, apart from any view of it. It saves by itself, and it never replaces
// text it hasn't seen: a save names the version it was written over, and when the file has another
// one by then, the person chooses.

export type SaveAnswer = { outcome: "written"; sha256: string } | { outcome: "conflict" } | { outcome: "gone" };

export type DiskAnswer =
  | { kind: "same" }
  | { kind: "text"; content: string; sha256: string; lock: Lock | null }
  | { kind: "gone" }
  /** Something the editor can't show has taken the file's place. */
  | { kind: "other" };

export interface DocumentIO {
  /** Replace the version `expectedSha256`, and only it. */
  save(content: string, expectedSha256: string): Promise<SaveAnswer>;
  /** What the disk has now; "same" when it is still `knownSha256`. */
  read(knownSha256: string): Promise<DiskAnswer>;
  drafts: DraftStore;
  now?(): number;
}

/** A text as a file holds it. */
interface FileText {
  doc: Text;
  format: TextFormat;
  breaks: OddBreaks;
}

interface Version extends FileText {
  sha256: string;
  /** In bytes. */
  size: number;
}

export interface SessionStatus {
  /** The editor has text the disk doesn't. Whether anything is saved is never guessed from anything else. */
  dirty: boolean;
  /** Something has been saved since the document was opened. */
  saved: boolean;
  /** Why the last save failed, until one succeeds. */
  failure: string | null;
  problem: { kind: "conflict"; theirs: string } | { kind: "gone" } | { kind: "other" } | null;
  /** The unsaved text is also kept in the browser. */
  kept: boolean;
  /** Unsaved text of an earlier window, to restore or to throw away. */
  offered: Draft | null;
  lock: Lock | "bytes" | null;
  /** The version of the file the text was written over, and its size in bytes. */
  version: string;
  size: number;
}

/** A change that comes from the disk, not from the person. It is never saved back. */
export const fromDisk = Annotation.define<boolean>();

/** What the session needs of an editor view. */
export interface SessionView {
  readonly state: EditorState;
  dispatch(spec: TransactionSpec): void;
}

export const SAVE_DELAY_MS = 1_000;
/** Someone who types without a pause still gets saved this often. */
export const SAVE_AT_LEAST_MS = 8_000;
export const DRAFT_DELAY_MS = 300;
const SAVE_TIMEOUT_MS = 60_000;
const RETRY_MS = [2_000, 5_000, 15_000, 30_000];
/** A fresh draft belongs to another window that is about to save it. */
const DRAFT_SETTLED_MS = 10_000;

const sizeOf = (content: string) => new TextEncoder().encode(content).length;
const contentOf = ({ doc, format, breaks }: FileText) => closeText(format, doc.iterLines(), listOddBreaks(breaks));
const sameText = (a: FileText, b: FileText) =>
  a.format.mark === b.format.mark && a.format.lineBreak === b.format.lineBreak && a.doc.eq(b.doc) && sameOddBreaks(a.breaks, b.breaks);

function versionOf(content: string, sha256: string): Version {
  const { format, lines, odd } = openText(content);
  return { doc: Text.of(lines), format, breaks: toOddBreaks(odd), sha256, size: sizeOf(content) };
}

export interface SessionOptions {
  /** The canonical address of the file. */
  file: string;
  owner: string;
  content: string;
  sha256: string;
  lock: Lock | null;
  io: DocumentIO;
  extensions?: Extension;
  /** Whether an owner of a draft was this window, and its editor is gone: a reload cut it short. */
  isOrphan?: (owner: string) => boolean;
}

export class DocumentSession {
  readonly file: string;
  readonly owner: string;
  state: EditorState;
  /** Where the view was scrolled to, for the next view. */
  scroll: unknown = null;
  private readonly io: DocumentIO;
  private readonly access = new Compartment();
  /** The version of the file the text was written over. */
  private base: Version;
  private format: TextFormat;
  private theirs: Version | null = null;
  private view: SessionView | null = null;
  private status: SessionStatus;
  private readonly listeners = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> | null = null;
  /** Counts saves that began or ended. A read that spans one may carry an older file. */
  private epoch = 0;
  private refreshWanted = false;
  /**
   * Text of saves that got no answer, and of a restored draft. Found on disk, it is the session's
   * own. Answered saves are forgotten: if someone puts an older text of mine back, that is their change.
   */
  private readonly unanswered = new Set<string>();
  private waitingSince: number | null = null;
  private failures = 0;
  private disposed = false;

  constructor({ file, owner, content, sha256, lock, io, extensions = [], isOrphan = () => false }: SessionOptions) {
    this.file = file;
    this.owner = owner;
    this.io = io;
    this.base = versionOf(content, sha256);
    this.format = this.base.format;
    // The one promise everything rests on: untouched text goes back byte for byte.
    const faithful = contentOf(this.base) === content;
    this.status = {
      dirty: false, saved: false, failure: null, problem: null, kept: false, offered: null, lock: faithful ? lock : "bytes",
      version: this.base.sha256, size: this.base.size,
    };
    this.state = EditorState.create({
      doc: this.base.doc,
      extensions: [oddBreaks.init(() => this.base.breaks), oddBreakHistory, this.access.of(this.accessFor()), extensions],
    });
    void this.lookForDrafts(isOrphan);
  }

  readonly getStatus = (): SessionStatus => this.status;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** The text as it goes to the file. */
  get content(): string {
    return contentOf(this.text);
  }

  get dirty(): boolean {
    return !sameText(this.text, this.base);
  }

  get attached(): boolean {
    return this.view !== null;
  }

  /** Show the document in a view, which passes its transactions to `changed`. */
  attach(view: SessionView): void {
    this.view = view;
  }

  detach(view: SessionView): void {
    if (this.view !== view) return;
    this.state = view.state;
    this.view = null;
    void this.flush();
  }

  /** The view has applied these transactions. */
  changed(state: EditorState, transactions: readonly Transaction[]): void {
    this.state = state;
    if (transactions.some((one) => one.docChanged && !one.annotation(fromDisk))) this.edited();
  }

  /** Save now what isn't saved, without waiting for a pause. */
  async flush(): Promise<void> {
    this.stopTimers();
    if (this.saving) await this.saving;
    if (!this.canSave()) {
      if (this.dirty) await this.keepDraft();
      return;
    }
    await this.save();
  }

  /** Look at the disk. An untouched document follows it; a changed one is never overwritten by it. */
  async refresh(): Promise<void> {
    if (this.disposed) return;
    if (this.saving) {
      this.refreshWanted = true;
      return;
    }
    const at = this.epoch;
    const disk = await this.io.read(this.theirs?.sha256 ?? this.base.sha256);
    if (this.disposed) return;
    if (at !== this.epoch) {
      this.refreshWanted = true;
      if (!this.saving) this.refreshIfWanted();
      return;
    }
    this.meet(disk);
  }

  /** Conflict: put my text on disk. The other version stays one undo away. */
  async keepMine(): Promise<void> {
    const { theirs } = this;
    if (!theirs) return;
    const mine = this.text;
    this.replaceText(theirs, { undoable: true });
    this.replaceText(mine, { undoable: true });
    this.base = theirs;
    this.theirs = null;
    this.update({ problem: null });
    if (this.dirty) await this.flush();
    else this.settle();
  }

  /** Conflict: whether the two texts changed different lines, so that both changes can stay. */
  get canKeepBoth(): boolean {
    return this.theirs !== null && this.theirChanges(this.theirs) !== null;
  }

  /** Conflict: add what changed on disk to my text. False when both changed the same lines. */
  async keepBoth(): Promise<boolean> {
    const { theirs } = this;
    const changes = theirs && this.theirChanges(theirs);
    if (!theirs || !changes) return false;
    this.dispatch({ changes, annotations: [fromDisk.of(true), isolateHistory.of("full")] });
    this.base = theirs;
    this.theirs = null;
    this.update({ problem: null });
    if (this.dirty) await this.flush();
    else this.settle();
    return true;
  }

  /** What changed on disk since the last common version, as changes to my text; null when mine touch the same lines. */
  private theirChanges(theirs: Version): ChangeSet | null {
    const mine = this.text;
    // Lines from two texts with different line breaks can't be told to belong to either.
    for (const one of [theirs, mine, this.base]) {
      if (one.breaks.size > 0 || one.format.lineBreak !== mine.format.lineBreak || one.format.mark !== mine.format.mark) return null;
    }
    const { doc } = this.base;
    const from = doc.toString();
    const changesTo = (text: Text) => diff(from, text.toString(), { scanLimit: 1_000, timeout: 300 })
      .map(({ fromA, toA, fromB, toB }) => ({ from: fromA, to: toA, insert: text.slice(fromB, toB) }));
    const their = changesTo(theirs.doc);
    const my = changesTo(mine.doc);
    const lines = (one: { from: number; to: number }) => [doc.lineAt(one.from).number, doc.lineAt(one.to).number] as const;
    for (const one of their) {
      const [first, last] = lines(one);
      if (my.some((other) => {
        const [start, end] = lines(other);
        return first <= end && start <= last;
      })) return null;
    }
    return ChangeSet.of(their, doc.length).map(ChangeSet.of(my, doc.length));
  }

  /** Conflict: take the text from the disk. Mine stays one undo away. */
  takeTheirs(): void {
    if (this.theirs) this.follow(this.theirs, { undoable: true });
  }

  /**
   * Put the offered draft into the document. The text of the file stays one undo away. When the
   * file has changed since the draft was written, that is a conflict like any other.
   */
  async restoreDraft(): Promise<void> {
    const draft = this.status.offered;
    if (!draft || this.status.problem !== null) return;
    // What was typed after the offer appeared is the file's text by then, not lost under the draft.
    if (this.dirty) await this.flush();
    if (this.dirty || this.status.offered !== draft) return;
    const disk = this.base;
    this.takeDraft(draft);
    if (draft.baseSha256 !== disk.sha256 && this.dirty) {
      this.stopTimers();
      this.base = versionOf(draft.base, draft.baseSha256);
      this.theirs = disk;
      this.update({ problem: { kind: "conflict", theirs: contentOf(disk) } });
    }
    await this.keepDraft();
    await this.nextOffer(draft);
  }

  discardDraft(): void {
    const draft = this.status.offered;
    if (draft) void this.nextOffer(draft);
  }

  /** Stop for good. What isn't saved stays in the browser. */
  dispose(): void {
    this.stopTimers();
    if (this.dirty) void this.keepDraft();
    this.disposed = true;
    this.listeners.clear();
  }

  // -- Saving ---------------------------------------------------------------

  private get text(): FileText {
    return { doc: this.state.doc, format: this.format, breaks: this.state.field(oddBreaks, false) ?? noOddBreaks };
  }

  private canSave(): boolean {
    return !this.disposed && this.dirty && this.status.problem === null && this.status.lock === null;
  }

  private edited(): void {
    if (this.disposed) return;
    if (!this.dirty) {
      this.stopTimers();
      // Back at the text the change began with. In a conflict nothing of mine is left to protect.
      if (this.theirs) this.follow(this.theirs, { undoable: false });
      else if (this.saving) this.update({});
      else this.settle();
      return;
    }
    this.waitingSince ??= this.now();
    this.draftTimer ??= setTimeout(() => {
      this.draftTimer = null;
      void this.keepDraft();
    }, DRAFT_DELAY_MS);
    this.update({ kept: false });
    if (this.status.problem !== null) return;
    this.schedule(Math.min(SAVE_DELAY_MS, Math.max(0, this.waitingSince + SAVE_AT_LEAST_MS - this.now())));
  }

  private schedule(delay: number): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.saving === null && this.canSave()) void this.save();
    }, delay);
  }

  private save(): Promise<void> {
    this.saving = this.saveOnce().finally(() => {
      this.saving = null;
      this.epoch++;
      if (this.disposed) return;
      if (this.canSave() && !this.saveTimer) this.schedule(this.failures > 0 ? this.retryDelay() : SAVE_DELAY_MS);
      this.refreshIfWanted();
    });
    return this.saving;
  }

  private async saveOnce(): Promise<void> {
    const sent = this.text;
    const content = contentOf(sent);
    this.epoch++;
    this.waitingSince = null;
    this.unanswered.add(content);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        this.io.save(content, this.base.sha256),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("BB didn't answer in time.")), SAVE_TIMEOUT_MS);
        }),
      ]);
      this.failures = 0;
      if (answer.outcome === "written") {
        this.base = { ...sent, sha256: answer.sha256, size: sizeOf(content) };
        this.unanswered.clear();
        this.update({ saved: true, failure: null });
        if (!this.dirty) this.settle();
        return;
      }
      // Refused, so this text isn't on disk. An earlier save without an answer may be.
      this.unanswered.delete(content);
      this.update({ failure: null });
      if (answer.outcome === "gone") this.meet({ kind: "gone" });
      else this.meet(await this.io.read(""));
    } catch (error) {
      this.failures++;
      this.update({ failure: error instanceof Error ? error.message : String(error) });
      await this.keepDraft();
    } finally {
      clearTimeout(timer);
    }
  }

  private retryDelay(): number {
    return RETRY_MS[Math.min(this.failures, RETRY_MS.length) - 1] ?? SAVE_DELAY_MS;
  }

  /** The document and the disk agree. */
  private settle(): void {
    this.stopTimers();
    this.waitingSince = null;
    this.failures = 0;
    this.unanswered.clear();
    this.update({ failure: null, kept: false });
    this.io.drafts.delete(this.file, this.owner).catch(() => {});
  }

  // -- The disk -------------------------------------------------------------

  /** Show the version of the disk in place of the text here. */
  private follow(theirs: Version, how: { undoable: boolean }): void {
    this.replaceText(theirs, how);
    this.base = theirs;
    this.theirs = null;
    this.update({ problem: null });
    this.settle();
  }

  /** Compare the document with what the disk has now. */
  private meet(disk: DiskAnswer): void {
    if (disk.kind === "same") {
      if (this.status.problem?.kind !== "conflict") this.clearProblem();
      return;
    }
    if (disk.kind !== "text") {
      this.theirs = null;
      this.update({ problem: { kind: disk.kind } });
      if (this.dirty) void this.keepDraft();
      return;
    }
    if (this.status.lock !== "bytes" && disk.lock !== this.status.lock) {
      this.update({ lock: disk.lock });
      this.dispatch({ effects: this.access.reconfigure(this.accessFor()) });
    }
    if (disk.sha256 === this.base.sha256) {
      this.theirs = null;
      this.clearProblem();
      return;
    }
    const theirs = versionOf(disk.content, disk.sha256);
    if (!this.dirty || sameText(theirs, this.text)) {
      this.follow(theirs, { undoable: false });
      return;
    }
    if (this.unanswered.has(disk.content)) {
      this.base = theirs;
      this.theirs = null;
      this.clearProblem();
      return;
    }
    this.stopTimers();
    this.theirs = theirs;
    this.update({ problem: { kind: "conflict", theirs: disk.content } });
    void this.keepDraft();
  }

  private clearProblem(): void {
    this.update({ problem: null });
    if (this.canSave() && !this.saveTimer && !this.saving) this.schedule(SAVE_DELAY_MS);
  }

  private refreshIfWanted(): void {
    if (!this.refreshWanted) return;
    this.refreshWanted = false;
    // Nobody waits for this one. The next change on disk, or the next save, looks again.
    this.refresh().catch(() => {});
  }

  /** Make the document this text with the smallest changes, so the cursor keeps its place. */
  private replaceText(next: FileText, { undoable }: { undoable: boolean }): void {
    this.format = next.format;
    const changes = this.state.doc.eq(next.doc) ? [] : diff(this.state.doc.toString(), next.doc.toString(), { scanLimit: 1_000, timeout: 300 })
      .map(({ fromA, toA, fromB, toB }) => ({ from: fromA, to: toA, insert: next.doc.slice(fromB, toB) }));
    if (changes.length === 0 && sameOddBreaks(next.breaks, this.text.breaks)) return;
    this.dispatch({
      changes,
      effects: setOddBreaks.of(next.breaks),
      annotations: [fromDisk.of(true), Transaction.addToHistory.of(undoable), ...(undoable ? [isolateHistory.of("full")] : [])],
    });
  }

  private accessFor(): Extension {
    return EditorState.readOnly.of(this.status.lock !== null);
  }

  private dispatch(spec: TransactionSpec): void {
    if (this.view) this.view.dispatch(spec);
    else this.state = this.state.update(spec).state;
  }

  // -- Drafts ---------------------------------------------------------------

  private async keepDraft(): Promise<void> {
    if (!this.dirty) return;
    const { doc } = this.state;
    try {
      await this.io.drafts.put({
        file: this.file, owner: this.owner, content: this.content, at: this.now(),
        base: contentOf(this.base), baseSha256: this.base.sha256,
      });
      if (this.disposed) return;
      // A save may have gone through while the draft was on its way.
      if (!this.dirty) await this.io.drafts.delete(this.file, this.owner);
      else if (this.state.doc === doc) this.update({ kept: true });
    } catch {
      this.update({ kept: false });
    }
  }

  private async lookForDrafts(isOrphan: (owner: string) => boolean): Promise<void> {
    const drafts = await this.io.drafts.list(this.file).catch(() => []);
    for (const draft of drafts) {
      if (this.disposed) return;
      if (draft.owner === this.owner) continue;
      if (draft.content === this.content) {
        await this.io.drafts.delete(draft.file, draft.owner).catch(() => {});
      } else if (isOrphan(draft.owner) && draft.baseSha256 === this.base.sha256 && !this.dirty && this.status.lock === null) {
        // The same window was reloaded in the middle of typing: go on as if nothing happened.
        this.takeDraft(draft);
        await this.keepDraft();
        await this.io.drafts.delete(draft.file, draft.owner).catch(() => {});
      } else if (!this.status.offered && this.status.lock === null && (isOrphan(draft.owner) || this.now() - draft.at > DRAFT_SETTLED_MS)) {
        this.update({ offered: draft });
      }
    }
  }

  private takeDraft(draft: Draft): void {
    this.unanswered.add(draft.content);
    this.replaceText(versionOf(draft.content, ""), { undoable: true });
    this.edited();
  }

  private async nextOffer(done: Draft): Promise<void> {
    this.update({ offered: null });
    await this.io.drafts.delete(done.file, done.owner).catch(() => {});
    const rest = await this.io.drafts.list(this.file).catch(() => []);
    const next = rest.find((draft) => draft.owner !== this.owner && draft.content !== this.content && this.now() - draft.at > DRAFT_SETTLED_MS);
    if (next && !this.disposed) this.update({ offered: next });
  }

  // -- Small things ---------------------------------------------------------

  private now(): number {
    return this.io.now?.() ?? Date.now();
  }

  private stopTimers(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.saveTimer = this.draftTimer = null;
  }

  /** Every change of the status goes through here, so `dirty` and `size` can't fall behind the text. */
  private update(change: Partial<SessionStatus>): void {
    const next: SessionStatus = { ...this.status, ...change, dirty: this.dirty, version: this.base.sha256, size: this.base.size };
    // A keystroke that changes nothing here must not draw the page around the editor again.
    if ((Object.keys(next) as (keyof SessionStatus)[]).every((key) => next[key] === this.status[key])) return;
    this.status = next;
    for (const listener of this.listeners) listener();
  }
}
