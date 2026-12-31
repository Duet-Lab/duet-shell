import { match, ok } from "node:assert/strict";
import test from "node:test";
import { EDITOR_CSS } from "./editor-css.ts";

test("a block drawn by BB is laid out as a page, not as the text of the editor", () => {
  const rule = EDITOR_CSS.match(/^\.duet-editor \.cm-lp-block \{([^}]*)\}/m)?.[1];
  ok(rule);
  // With the editor's rules, the line breaks BB leaves around a table push it a screen down.
  match(rule, /white-space: normal;/);
  match(rule, /word-break: normal;/);
});
