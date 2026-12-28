import { deepStrictEqual } from "node:assert/strict";
import test from "node:test";
import { resultTree, type TreeFolder } from "./search-tree.ts";

const shape = (folders: TreeFolder<number>[]): unknown =>
  folders.map((folder) => [folder.label, shape(folder.folders), folder.leaves.map((leaf) => leaf.name)]);

test("a chain of folders without branches is one row; folders come before files, by name", () => {
  const tree = resultTree([
    { address: "@DUE117/02_Design/designs/carbon/b.html", value: 1 },
    { address: "@DUE117/02_Design/designs/carbon/a10.html", value: 2 },
    { address: "@DUE117/02_Design/designs/carbon/a9.html", value: 3 },
    { address: "@DUE117/05_Search/TechDesign.md", value: 4 },
    { address: "@DUE117/INDEX.md", value: 5 },
    { address: "@Nexus/x/y/z.md", value: 6 },
  ]);
  deepStrictEqual(shape(tree), [
    ["@DUE117", [
      ["02_Design / designs / carbon", [], ["a9.html", "a10.html", "b.html"]],
      ["05_Search", [], ["TechDesign.md"]],
    ], ["INDEX.md"]],
    ["@Nexus / x / y", [], ["z.md"]],
  ]);
});

test("a folder that is an entry itself stands among the folders", () => {
  const tree = resultTree([
    { address: "@Lab/b.md", value: 1 },
    { address: "@Lab/.git", folder: true, value: 2 },
    { address: "@Gone", folder: true, value: 3 },
  ]);
  deepStrictEqual(shape(tree), [["@Lab", [], [".git", "b.md"]], ["", [], ["@Gone"]]]);
});
