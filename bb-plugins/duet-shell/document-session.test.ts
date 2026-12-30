import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { mock, type TestContext } from "node:test";
import { history, undo } from "@codemirror/commands";
import { type EditorState, Transaction } from "@codemirror/state";
import { DocumentSession, type DiskAnswer, type DocumentIO, type SessionOptions } from "./document-session.ts";
import type { Draft, DraftStore } from "./draft-store.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const rest = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function memoryDrafts(initial: Draft[] = []): DraftStore & { all: Map<string, Draft> } {
  const all = new Map(initial.map((draft) => [`${draft.file}|${draft.owner}`, draft]));
  return {
    all,
    list: async (file) => [...all.values()].filter((draft) => draft.file === file).sort((a, b) => b.at - a.at),
    put: async (draft) => { all.set(`${draft.file}|${draft.owner}`, draft); },
    delete: async (file, owner) => { all.delete(`${file}|${owner}`); },
  };
}

/** A file with the promise of BB's write: it replaces only the version the caller names. */
function disk(initial: string | null) {
  const file = {
    text: initial,
    writes: [] as string[],
    save: async (content: string, expected: string): ReturnType<DocumentIO["save"]> => {
      if (file.text === null) return { outcome: "gone" };
      if (sha(file.text) !== expected) return { outcome: "conflict" };
      file.text = content;
      file.writes.push(content);
      return { outcome: "written", sha256: sha(content) };
    },
    read: async (known: string): Promise<DiskAnswer> =>
      file.text === null ? { kind: "gone" } : sha(file.text) === known ? { kind: "same" }
        : { kind: "text", content: file.text, sha256: sha(file.text), lock: null },
  };
  return file;
}

function open(t: TestContext, content: string, options: Partial<SessionOptions> & { drafts?: ReturnType<typeof memoryDrafts> } = {}) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  const file = disk(content);
  const drafts = options.drafts ?? memoryDrafts();
  const session = new DocumentSession({
    file: "@ABC001/Note.md", owner: "window-1:1", content, sha256: sha(content), lock: null, extensions: history(),
    io: { save: (text, expected) => file.save(text, expected), read: (known) => file.read(known), drafts }, ...options,
  });
  const apply = (transaction: Transaction) => session.changed(transaction.state, [transaction]);
  const type = (text: string, at = session.state.doc.length) => apply(session.state.update({ changes: { from: at, insert: text } }));
  const undoOnce = () => undo({ state: session.state as EditorState, dispatch: apply });
  const wait = async (ms: number) => { await rest(); mock.timers.tick(ms); await rest(); };
  return { session, file, drafts, type, undoOnce, wait };
}

test("saves by itself after a pause, and never without an edit", async (t) => {
  const { session, file, type, wait } = open(t, "one\n");
  await wait(60_000);
  assert.deepEqual(file.writes, []);
  type("two");
  await wait(900);
  assert.equal(session.getStatus().dirty, true);
  assert.deepEqual(file.writes, []);
  await wait(200);
  assert.deepEqual(file.writes, ["one\ntwo"]);
  assert.equal(session.getStatus().saved, true);
  assert.equal(session.getStatus().dirty, false);
});

test("typing without a pause is still saved, and undoing to the file's text saves nothing", async (t) => {
  const { file, type, undoOnce, wait } = open(t, "");
  for (let i = 0; i < 12; i++) {
    type("x");
    await wait(800);
  }
  assert.ok(file.writes.length >= 1);
  await wait(2_000);
  const written = file.writes.length;
  type("y");
  undoOnce();
  await wait(5_000);
  assert.equal(file.writes.length, written);
});

test("keeps the byte order mark and every line break it wasn't asked to change", async (t) => {
  for (const content of ["\ufeffa\r\nb\r\n", "a\r\nb\nc\rd\n", "a\rb\r", "a\nb", ""]) {
    const { session, file, type, wait } = open(t, content);
    type("Z", 0);
    await wait(1_100);
    const mark = content.startsWith("\ufeff") ? "\ufeff" : "";
    assert.deepEqual(file.writes, [mark + "Z" + content.slice(mark.length)]);
    assert.equal(session.getStatus().lock, null);
    mock.timers.reset();
  }
});

test("a file with several kinds of line breaks is edited without a stray character", async (t) => {
  const { session, file, type, undoOnce, wait } = open(t, "one\r\ntwo\nthree\r\nfour\rfive\r\n");
  assert.equal(session.state.doc.toString(), "one\ntwo\nthree\nfour\nfive\n");
  // At the end of a line, before its line break.
  type("!", 7);
  await wait(1_100);
  assert.equal(file.text, "one\r\ntwo!\nthree\r\nfour\rfive\r\n");
  type("\n", 3);
  await wait(1_100);
  assert.equal(file.text, "one\r\n\r\ntwo!\nthree\r\nfour\rfive\r\n");
  undoOnce();
  undoOnce();
  assert.equal(session.content, "one\r\ntwo\nthree\r\nfour\rfive\r\n");
});

test("a rare line break that was deleted comes back as it was", async (t) => {
  const { session, file, undoOnce, wait } = open(t, "a\r\nb\nc\r\nd\r\n");
  const cut = session.state.update({ changes: { from: 1, to: 5 } });
  session.changed(cut.state, [cut]);
  await wait(1_100);
  assert.equal(file.text, "a\r\nd\r\n");
  undoOnce();
  assert.equal(session.content, "a\r\nb\nc\r\nd\r\n");
  await wait(1_100);
  assert.equal(file.text, "a\r\nb\nc\r\nd\r\n");
});

test("a letter typed over a rare line break is only a letter", async (t) => {
  const { session, file, wait } = open(t, "a\r\nb\nc\r\nd\r\n");
  const put = (from: number, to: number, insert: string) => {
    const one = session.state.update({ changes: { from, to, insert } });
    session.changed(one.state, [one]);
  };
  put(3, 4, "X");
  await wait(1_100);
  assert.equal(file.text, "a\r\nbXc\r\nd\r\n");
  put(3, 4, "");
  put(3, 3, "X");
  assert.equal(session.dirty, false);
  put(3, 4, "\n");
  assert.equal(session.content, "a\r\nb\r\nc\r\nd\r\n");
});

test("only the line breaks changed on disk: the document follows them", async (t) => {
  const { session, file, wait } = open(t, "a\nb\nc\n");
  file.text = "a\r\nb\nc\n";
  await session.refresh();
  assert.equal(session.content, file.text);
  file.text = "a\r\nb\r\nc\r\n";
  await session.refresh();
  assert.equal(session.content, file.text);
  await wait(60_000);
  assert.deepEqual(file.writes, []);
});

test("a new line takes the line break of the file", async (t) => {
  const { session, file, wait } = open(t, "a\r\nb");
  const transaction = session.state.update(session.state.replaceSelection("x\ny\n"));
  session.changed(transaction.state, [transaction]);
  await wait(1_100);
  assert.deepEqual(file.writes, ["x\r\ny\r\na\r\nb"]);
});

test("an untouched document follows the disk and keeps the cursor in its place", async (t) => {
  const { session, file, wait } = open(t, "first\nsecond\nthird\n");
  const move = session.state.update({ selection: { anchor: 15 } });
  session.changed(move.state, [move]);
  file.text = "new line\nfirst\nsecond\nthird, changed\n";
  await session.refresh();
  assert.equal(session.content, file.text);
  assert.equal(session.state.doc.lineAt(session.state.selection.main.head).text, "third, changed");
  await wait(60_000);
  assert.deepEqual(file.writes, []);
});

test("a change on disk while typing overwrites nothing and stops saving until the person chooses", async (t) => {
  const { session, file, drafts, type, wait } = open(t, "base\n");
  type("mine");
  file.text = "agent\n";
  await wait(1_100);
  assert.deepEqual(session.getStatus().problem, { kind: "conflict", theirs: "agent\n" });
  type(" more");
  await wait(60_000);
  assert.equal(file.text, "agent\n");
  assert.equal([...drafts.all.values()][0]?.content, "base\nmine more");
});

test("keeping mine writes it over exactly the version that was shown; the other is one undo away", async (t) => {
  const { session, file, type, undoOnce, wait } = open(t, "base\n");
  type("mine");
  file.text = "agent\n";
  await wait(1_100);
  await session.keepMine();
  assert.equal(file.text, "base\nmine");
  assert.equal(session.getStatus().problem, null);
  undoOnce();
  assert.equal(session.content, "agent\n");
});

test("another change on disk after the choice is a new conflict, not a loss", async (t) => {
  const { session, file, type, wait } = open(t, "base\n");
  type("mine");
  file.text = "agent 1\n";
  await wait(1_100);
  file.text = "agent 2\n";
  await session.keepMine();
  assert.equal(file.text, "agent 2\n");
  assert.deepEqual(session.getStatus().problem, { kind: "conflict", theirs: "agent 2\n" });
});

test("taking the version from disk saves nothing; mine is one undo away and is saved then", async (t) => {
  const { session, file, type, undoOnce, wait } = open(t, "base\n");
  type("mine");
  file.text = "agent\n";
  await wait(1_100);
  session.takeTheirs();
  assert.equal(session.content, "agent\n");
  await wait(60_000);
  assert.deepEqual(file.writes, []);
  undoOnce();
  assert.equal(session.content, "base\nmine");
  await wait(1_100);
  assert.equal(file.text, "base\nmine");
});

test("changes to different lines can both stay, and nothing is merged unasked", async (t) => {
  const { session, file, type, undoOnce, wait } = open(t, "one\ntwo\nthree\nfour\n");
  type(" mine", 3);
  file.text = "one\ntwo\nthree, agent\nfour\nfive\n";
  await wait(1_100);
  assert.equal(session.getStatus().problem?.kind, "conflict");
  assert.equal(session.canKeepBoth, true);
  assert.equal(file.text, "one\ntwo\nthree, agent\nfour\nfive\n");
  assert.equal(await session.keepBoth(), true);
  assert.equal(file.text, "one mine\ntwo\nthree, agent\nfour\nfive\n");
  undoOnce();
  assert.equal(session.content, "one mine\ntwo\nthree\nfour\n");
});

test("changes to one line can't both stay", async (t) => {
  const { session, file, type, wait } = open(t, "one\ntwo\n");
  type(" mine", 3);
  file.text = "one, agent\ntwo\n";
  await wait(1_100);
  assert.equal(session.canKeepBoth, false);
  assert.equal(await session.keepBoth(), false);
  assert.equal(file.text, "one, agent\ntwo\n");
  assert.equal(session.content, "one mine\ntwo\n");
});

test("undoing to the common version in a conflict follows the disk instead of getting stuck", async (t) => {
  const { session, file, type, undoOnce, wait } = open(t, "v1\n");
  type("mine");
  file.text = "v2\n";
  await wait(1_100);
  assert.equal(session.getStatus().problem?.kind, "conflict");
  undoOnce();
  assert.equal(session.content, "v2\n");
  assert.equal(session.getStatus().problem, null);
  assert.equal(session.getStatus().dirty, false);
  file.text = "v3\n";
  await session.refresh();
  assert.equal(session.content, "v3\n");
  assert.deepEqual(file.writes, []);
});

test("text typed after the file went away is never called saved", async (t) => {
  const { session, file, type, wait } = open(t, "a");
  type("b");
  await wait(1_100);
  assert.equal(session.getStatus().saved, true);
  file.text = null;
  await session.refresh();
  assert.deepEqual([session.getStatus().dirty, session.getStatus().problem?.kind], [false, "gone"]);
  type("c");
  assert.equal(session.getStatus().dirty, true);
  await wait(60_000);
  assert.equal(session.getStatus().dirty, true);
});

test("the status changes only when it has something new to say", async (t) => {
  const { session, type } = open(t, "a");
  let told = 0;
  session.subscribe(() => { told++; });
  for (let i = 0; i < 20; i++) type("x");
  assert.equal(told, 1);
});

test("the same text on both sides is no conflict", async (t) => {
  const { session, file, type, wait } = open(t, "base");
  type("!");
  file.text = "base!";
  await wait(1_100);
  assert.equal(session.getStatus().problem, null);
  assert.equal(session.getStatus().dirty, false);
});

test("a save whose answer got lost isn't mistaken for someone else's change", async (t) => {
  const { session, file, type, wait } = open(t, "base");
  const save = file.save;
  file.save = async (content, expected) => {
    await save(content, expected);
    file.save = save;
    throw new Error("The connection was lost.");
  };
  type("1");
  await wait(1_100);
  assert.equal(session.getStatus().failure, "The connection was lost.");
  type("2");
  await wait(60_000);
  await wait(60_000);
  assert.equal(file.text, "base12");
  assert.equal(session.getStatus().problem, null);
  assert.equal(session.getStatus().dirty, false);
});

test("someone who puts back an older text of mine has made a change", async (t) => {
  const { session, file, type, wait } = open(t, "v0");
  type("1");
  await wait(1_100);
  type("2");
  await wait(1_100);
  assert.equal(file.text, "v012");
  type("3");
  file.text = "v01";
  await wait(1_100);
  assert.equal(file.text, "v01");
  assert.deepEqual(session.getStatus().problem, { kind: "conflict", theirs: "v01" });
});

test("a failed save keeps the text in the browser and tries again by itself", async (t) => {
  const { session, file, drafts, type, wait } = open(t, "base");
  const save = file.save;
  file.save = async () => { throw new Error("The disk is full."); };
  type("!");
  await wait(1_100);
  assert.equal(session.getStatus().failure, "The disk is full.");
  assert.equal(session.getStatus().kept, true);
  assert.equal(drafts.all.size, 1);
  file.save = save;
  await wait(2_100);
  assert.equal(file.text, "base!");
  assert.equal(drafts.all.size, 0);
});

test("a file that is gone isn't made again, and comes back with the text when it returns", async (t) => {
  const { session, file, type, wait } = open(t, "base");
  type("!");
  file.text = null;
  await wait(1_100);
  assert.deepEqual(session.getStatus().problem, { kind: "gone" });
  await wait(60_000);
  assert.equal(file.text, null);
  assert.equal(session.content, "base!");
  file.text = "base";
  await session.refresh();
  await wait(1_100);
  assert.equal(file.text, "base!");
});

test("a read that a save has overtaken doesn't bring the old text back", async (t) => {
  const { session, file, type, wait } = open(t, "old");
  const read = file.read;
  let answer!: () => void;
  const held = new Promise<void>((resolve) => { answer = resolve; });
  file.read = async () => {
    const seen: DiskAnswer = { kind: "text", content: "someone's older text", sha256: sha("someone's older text"), lock: null };
    await held;
    file.read = read;
    return seen;
  };
  const refreshing = session.refresh();
  type(" new");
  await wait(1_100);
  assert.equal(file.text, "old new");
  answer();
  await refreshing;
  await rest();
  assert.equal(session.content, "old new");
  assert.equal(session.getStatus().problem, null);
});

test("typing during a save is saved next, over the version just written", async (t) => {
  const { session, file, type, wait } = open(t, "");
  const save = file.save;
  let go!: () => void;
  const held = new Promise<void>((resolve) => { go = resolve; });
  file.save = async (content, expected) => {
    await held;
    file.save = save;
    return save(content, expected);
  };
  type("a");
  await wait(1_100);
  assert.equal(session.getStatus().dirty, true);
  type("b");
  go();
  await rest();
  assert.equal(file.text, "a");
  await wait(1_100);
  assert.deepEqual(file.writes, ["a", "ab"]);
});

test("leaving the page saves at once", async (t) => {
  const { session, file, type } = open(t, "a");
  const view = { state: session.state, dispatch: () => {} };
  session.attach(view);
  type("b");
  view.state = session.state;
  session.detach(view);
  await rest();
  assert.equal(file.text, "ab");
});

test("a window that was reloaded in the middle of typing goes on with the text", async (t) => {
  const drafts = memoryDrafts([{ file: "@ABC001/Note.md", owner: "window-1:0", content: "base, typed", base: "base", baseSha256: sha("base"), at: 999_999 }]);
  const { session, file, wait } = open(t, "base", { drafts, isOrphan: (owner) => owner.startsWith("window-1:") });
  await rest();
  assert.equal(session.content, "base, typed");
  await wait(1_100);
  assert.equal(file.text, "base, typed");
  assert.equal(drafts.all.size, 0);
});

test("text of a closed window is offered, not put in; a fresh draft of a live window isn't", async (t) => {
  const draft = { file: "@ABC001/Note.md", content: "lost text", base: "base", baseSha256: sha("base") };
  const drafts = memoryDrafts([{ ...draft, owner: "window-2:1", at: 999_500 }, { ...draft, owner: "window-3:1", at: 500_000 }]);
  const { session, file, undoOnce, wait } = open(t, "base", { drafts });
  await rest();
  assert.equal(session.content, "base");
  assert.equal(session.getStatus().offered?.owner, "window-3:1");
  await session.restoreDraft();
  await wait(1_100);
  assert.equal(file.text, "lost text");
  assert.equal(session.getStatus().offered, null);
  assert.deepEqual([...drafts.all.values()].map(({ owner }) => owner), ["window-2:1"]);
  undoOnce();
  assert.equal(session.content, "base");
});

test("restoring text over a file that has changed since is a conflict, not a loss", async (t) => {
  const drafts = memoryDrafts([{
    file: "@ABC001/Note.md", owner: "window-2:1", content: "one mine\ntwo\nthree\n", base: "one\ntwo\nthree\n", baseSha256: sha("one\ntwo\nthree\n"), at: 1,
  }]);
  const { session, file, wait } = open(t, "one\ntwo\nthree, agent\n", { drafts });
  await rest();
  await session.restoreDraft();
  await wait(60_000);
  assert.equal(file.text, "one\ntwo\nthree, agent\n");
  assert.equal(session.content, "one mine\ntwo\nthree\n");
  assert.equal(session.getStatus().problem?.kind, "conflict");
  assert.equal(drafts.all.size, 1);
  assert.equal(await session.keepBoth(), true);
  assert.equal(file.text, "one mine\ntwo\nthree, agent\n");
  assert.equal(drafts.all.size, 0);
});

test("a protected file is read-only and follows the disk; it opens for editing when that changes", async (t) => {
  const { session, file } = open(t, "a", { lock: "protected" });
  assert.equal(session.state.readOnly, true);
  file.read = async () => ({ kind: "text", content: "b", sha256: sha("b"), lock: null });
  await session.refresh();
  assert.equal(session.content, "b");
  assert.equal(session.state.readOnly, false);
});

test("a session that was stopped writes nothing more and leaves its text in the browser", async (t) => {
  const { session, file, drafts, type, wait } = open(t, "a");
  type("b");
  session.dispose();
  await wait(60_000);
  assert.deepEqual(file.writes, []);
  assert.equal([...drafts.all.values()][0]?.content, "ab");
});
