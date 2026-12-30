import assert from "node:assert/strict";
import test from "node:test";
import { parseMarkdownDocument } from "./frontmatter.ts";

const fields = (yaml: string) =>
  parseMarkdownDocument(`---\n${yaml}\n---\nBody\n`).frontmatter.map(({ key, value }) => [key, value]);

test("shows every value of a multi-line list", () => {
  assert.deepEqual(fields('one:\n  - "@Lab"\nmany:\n- "@Lab"\n# a note\n- \'@Shop\'\n- plain\nafter: end'), [
    ["one", "@Lab"], ["many", "@Lab, @Shop, plain"], ["after", "end"],
  ]);
});

test("keeps a list item with a colon in its list", () => {
  assert.deepEqual(fields('links:\n  - https://example.com/a\n  - "note: b"'), [
    ["links", "https://example.com/a, note: b"],
  ]);
});

test("shows plain values as they are written", () => {
  assert.deepEqual(fields('date: 2026-01-02\nversion: 1.10\nid: 007\nflag: yes\nparent: null\nempty:\nname: "A: b"\nflow: ["@A", b]\nglob: *.md'), [
    ["date", "2026-01-02"], ["version", "1.10"], ["id", "007"], ["flag", "yes"], ["parent", "null"], ["empty", ""],
    ["name", "A: b"], ["flow", '["@A", b]'], ["glob", "*.md"],
  ]);
});

test("joins folded text and keeps the lines of literal text", () => {
  assert.deepEqual(fields("folded: >\n  one\n  two\nliteral: |\n  one\n  two"), [
    ["folded", "one two"], ["literal", "one\ntwo"],
  ]);
});

test("shows nested values as their source under one field", () => {
  assert.deepEqual(fields("params:\n  fast: 3\n  slow:\n    max: 5\ncommands:\n  - name: end\n    args: 1\n  - name: top\ntemplate: {{name}}"), [
    ["params", "fast: 3\nslow:\n  max: 5"],
    ["commands", "- name: end\n  args: 1\n- name: top"],
    ["template", "{{name}}"],
  ]);
});

test("opens a document with broken frontmatter and hides none of it", () => {
  for (const yaml of ["title: a: b\nlist:\n  - x", "project: @Lab", "a: 1\na: 2", "list: [a"]) {
    assert.deepEqual(parseMarkdownDocument(`---\n${yaml}\n---\nBody\n`), {
      frontmatter: [], invalidFrontmatter: yaml, body: "Body\n",
    });
  }
});

test("reads Windows line endings", () => {
  assert.deepEqual(parseMarkdownDocument("---\r\nlist:\r\n  - a\r\n  - b\r\nmap:\r\n  c: 1\r\n  d: 2\r\n---\r\nBody\r\n"), {
    frontmatter: [{ key: "list", value: "a, b" }, { key: "map", value: "c: 1\nd: 2" }], body: "Body\r\n",
  });
});

test("leaves a document without frontmatter whole", () => {
  for (const raw of ["# Title\n", "---\nJust a paragraph.\n---\nBody\n", "Text\n---\na: 1\n---\n"]) {
    assert.deepEqual(parseMarkdownDocument(raw), { frontmatter: [], body: raw });
  }
  assert.deepEqual(parseMarkdownDocument("---\n# only a comment\n---\nBody\n"), { frontmatter: [], body: "Body\n" });
});
