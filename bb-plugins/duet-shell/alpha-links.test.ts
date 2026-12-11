import { deepEqual, equal, throws } from "node:assert/strict";
import test from "node:test";
import { parseAlphaAddress as parse, locate } from "./alpha-links.ts";

test("root, spaces, bare file and selectors", () => {
  deepEqual(parse("@Проект/Документы/03-Глава/Глава.md # 97–357"), {
    root: "@Проект",
    path: "Документы/03-Глава/Глава.md",
    selector: "97–357",
  });
  deepEqual(parse("@My Vault/a b.md"), { root: "@My Vault", path: "a b.md", selector: "" });
  equal(parse("@R/../b"), null);
  equal(parse("@R//b"), null);
});

test("addresses use one-based inclusive locations; ambiguous headings never guess", () => {
  const body = "---\nt: one\n---\n~~~\n### Chapter\n~~~\n### Chapter\nContent\n";
  deepEqual(locate("Chapter", body), { kind: "line", line: 7, column: null });
  deepEqual(locate("7", body), { kind: "line", line: 7, column: null });
  deepEqual(locate("7–8", body), { kind: "range", startLine: 7, endLine: 8 });
  equal(locate("", body), null);
  for (const q of ["0", "9", "8–7", "Missing"]) throws(() => locate(q, body));
  throws(() => locate("Chapter", body + "### Chapter"), /more than once/);
});
