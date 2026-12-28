import { deepStrictEqual, equal, throws } from "node:assert/strict";
import test from "node:test";
import { parseReport, renderReport, ReportError, type SearchReport } from "./search-report.ts";

const report: SearchReport = {
  page: {
    search: "s_abc123", in: ["@DUE117", "@Lab/a `b` folder"], query: "Корзина `x` # **y**", regex: false, case: true, word: false,
    include: ["*.md"], exclude: [".git"],
  },
  started: "2026-12-28T01:10:00.000Z", finished: "2026-12-28T01:10:02.000Z", state: "stopped", filesRead: null, matches: 54,
  skippedCounts: { binary: 3, unresolved: 1 }, error: null,
  hits: [{
    address: "@DUE117/a b/Notes.md", size: 1234,
    lines: [
      { line: 3, text: "# heading with `code` and ``two`` and -->", count: 1, ranges: [[2, 9]] },
      { line: 12, text: "", count: 51, ranges: [[0, 0]] },
      { line: 13, text: " ![img](x) <b>html</b> ` ", count: 2, ranges: [[1, 3], [5, 6]] },
      { line: 14, text: "…long Корзина…", count: 1, ranges: [[6, 13]] },
      { line: 15, text: "<!-- TODO --> and <!-- {\"x\":1} -->", count: 1, ranges: [[5, 9]] },
    ],
  }],
  skipped: [
    { address: "@DUE117/v.mp4", reason: "binary", size: 9 },
    { address: "@Gone", reason: "unresolved", folder: true, detail: "not found --> here" },
  ],
};

test("a report reads back as it was written, whatever the text holds", () => {
  const text = renderReport(report);
  deepStrictEqual(parseReport(text), report);
  equal(text.startsWith('---\nformat: "duet-search-results/1"\n'), true);
});

test("a report of another format, or broken by hand, is refused with the reason", () => {
  throws(() => parseReport("# notes\n"), ReportError);
  throws(() => parseReport(renderReport(report).replace("duet-search-results/1", "duet-search-results/9")), /unknown report format/);
  throws(() => parseReport(renderReport(report).replace(/ <!-- \{"size":1234\} -->/, "")), /missing data/);
});
