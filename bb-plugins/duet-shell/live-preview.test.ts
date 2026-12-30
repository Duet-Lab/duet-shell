import assert from "node:assert/strict";
import test from "node:test";
import { commonmarkLanguage, markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { buildInline, livePreview, tableCellOffset } from "./live-preview.ts";

function preview(doc: string) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: commonmarkLanguage, extensions: [GFM] }), livePreview] });
  ensureSyntaxTree(state, doc.length, 5_000);
  // The state is made again over the finished tree.
  const ready = state.update({ changes: { from: 0, insert: "" } }).state;
  const inline = buildInline(ready, [{ from: 0, to: ready.doc.length }]);
  const hidden: string[] = [];
  inline.hidden.between(0, ready.doc.length, (from, to) => { hidden.push(ready.sliceDoc(from, to)); });
  const blocks: string[] = [];
  for (const set of ready.facet(EditorView.decorations)) {
    if (typeof set !== "function") set.between(0, ready.doc.length, (from, to) => { blocks.push(ready.sliceDoc(from, to)); });
  }
  return { hidden, blocks, unknown: inline.unknown };
}

test("hides marks and never the words", () => {
  assert.deepEqual(preview("# Title\n\n**bold**, *it*, ~~no~~, `code`, [text](https://a.b \"t\")\n").hidden,
    ["# ", "**", "**", "*", "*", "~~", "~~", "`", "`", "[", "](https://a.b \"t\")"]);
});

test("leaves brackets, footnotes and unknown syntax as they are written", () => {
  assert.deepEqual(preview("[TODO] and a note[^1] and [[wiki]]\n\n[^1]: The note\n").hidden, []);
  assert.deepEqual(preview("See [here][a]\n\n[a]: https://a.b\n").hidden, ["[", "][a]"]);
});

test("joins the lines of a paragraph the way Markdown reads them, and not where they break on purpose", () => {
  assert.deepEqual(preview("one\ntwo\n\nthree\\\nfour\n").blocks, ["\n"]);
  assert.deepEqual(preview("> one\n> two\n").blocks, ["\n> "]);
  assert.deepEqual(preview("- one\n  two\n- three\n").blocks, ["\n  "]);
});

test("never replaces a line break from the plugin, which the editor would refuse", () => {
  for (const doc of [
    "[hello](https://example.com\n\"title\")", "[hello](\nhttps://example.com)", "[hello][\nref]\n\n[ref]: https://a.b",
    "![first\nsecond](pic.png)", "![alt](pic.png\n\"title\")", "-\n  [x] done", "**bold\nbold**", "`code\ncode`", "> - [ ]\n> x", "<https://a.b>\n<b\nid=1>",
  ]) {
    for (const hidden of preview(doc).hidden) assert.ok(!hidden.includes("\n"), JSON.stringify([doc, hidden]));
  }
});

test("draws the frontmatter and tables as blocks", () => {
  assert.deepEqual(preview("---\na: 1\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nend\n").blocks,
    ["---\na: 1\n---", "| a | b |\n|---|---|\n| 1 | 2 |"]);
  assert.deepEqual(preview("---\nnot fields\n---\n").blocks, []);
});

test("asks about alpha paths and about nothing else", () => {
  assert.deepEqual(preview("`@ABC001/Note.md` and `code` and `@ABC001/Note.md`\n").unknown, ["@ABC001/Note.md"]);
});

test("a click on a cell means its place in the source", () => {
  const source = "| a | b |\n|---|---|\n| one \\| more | two |";
  assert.equal(source.slice(tableCellOffset(source, 0, 1)).slice(0, 1), "b");
  assert.equal(source.slice(tableCellOffset(source, 1, 0)).slice(0, 3), "one");
  assert.equal(source.slice(tableCellOffset(source, 1, 1)).slice(0, 3), "two");
});
