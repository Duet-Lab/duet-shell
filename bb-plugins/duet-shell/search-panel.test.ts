import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { toQuery } from "./search-panel.ts";

const plain = { replace: "", caseSensitive: false, wholeWord: false, regexp: false };
const found = (doc: string, search: string, more = {}, joined = true) => {
  const cursor = toQuery({ ...plain, search, ...more }, joined).getCursor(EditorState.create({ doc }));
  const all: string[] = [];
  for (let item = cursor.next(); !item.done; item = cursor.next()) all.push(doc.slice(item.value.from, item.value.to));
  return all;
};

test("where lines are shown joined, a space finds the line break drawn as one, and nothing more", () => {
  assert.deepEqual(found("one\ntwo one two\n> one\n> two", "one two"), ["one\ntwo", "one two", "one\n> two"]);
  assert.deepEqual(found("## one\n\ntwo is here, one\ttwo, one  two", "one two"), []);
});

test("in source and code the text means itself", () => {
  assert.deepEqual(found("return one\n    two = 1; one two", "one two", {}, false), ["one two"]);
});

test("signs mean themselves unless asked for an expression", () => {
  assert.deepEqual(found("a (b) c.d a (b) cxd", "(b) c.d"), ["(b) c.d"]);
  assert.deepEqual(found("a\\nb", "\\n"), ["\\n"]);
  assert.deepEqual(found("a1 b22", "[a-z]\\d+", { regexp: true }), ["a1", "b22"]);
});
