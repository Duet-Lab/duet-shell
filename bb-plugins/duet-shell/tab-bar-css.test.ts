import { match, ok } from "node:assert/strict";
import test from "node:test";
import { shellCss } from "./tab-bar-css.ts";

test("menus are carved out of the native window drag region", () => {
  const rule = shellCss(true, false).match(/^\[data-duet-menu\] \{([^}]*)\}/m)?.[1];
  ok(rule);
  match(rule, /^\s*app-region: no-drag;/m);
  match(rule, /^\s*-webkit-app-region: no-drag;/m);
});
