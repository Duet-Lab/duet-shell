import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import {
  addressName, addressSegments, addressTrail, childAddress, compareEntries, copiedAddress,
  isDotName, isHiddenName, openTree, parentAddress, relativeAddress, searchPlace,
} from "./addresses.ts";

test("an alpha path is a head and folders, with a bare head allowed", () => {
  deepStrictEqual(addressSegments("@Duet.git/spec/PRODUCT.md"), ["Duet.git", "spec", "PRODUCT.md"]);
  deepStrictEqual(addressSegments(" @Duet.git/ "), ["Duet.git"]);
  deepStrictEqual(addressSegments("@Lab/a # 1.md"), ["Lab", "a # 1.md"], "a file name may hold what a link reads as a selector");
  for (const text of ["", "@", "Duet.git/a", "@Lab/../x", "@Lab/./x", "@Lab\\x", "@Lab/a\nb"]) equal(addressSegments(text), null, text);
});

test("the trail opens every folder on the way", () => {
  deepStrictEqual(addressTrail("@Lab/work/DUE117_Sidebar"), [
    { name: "@Lab", address: "@Lab" }, { name: "work", address: "@Lab/work" },
    { name: "DUE117_Sidebar", address: "@Lab/work/DUE117_Sidebar" }]);
  equal(parentAddress("@Lab/work/a.md"), "@Lab/work");
  equal(parentAddress("@Lab"), null);
  equal(childAddress("@Lab/work/", "a.md"), "@Lab/work/a.md");
  equal(addressName("@Lab/work/a.md"), "a.md");
});

test("a relative link stays under the head of its document", () => {
  equal(relativeAddress("@Lab/docs/a.md", "img/x.png"), "@Lab/docs/img/x.png");
  equal(relativeAddress("@Lab/docs/a.md", "../x.png?raw=1"), "@Lab/x.png");
  equal(relativeAddress("@Lab/a.md", "../x.png"), null);
  for (const target of ["", "#top", "/x.png", "https://example.com/x.png"]) equal(relativeAddress("@Lab/a.md", target), null);
});

test("an address is copied as inline code", () => {
  equal(copiedAddress("@Duet.git/spec/PRODUCT.md"), "`@Duet.git/spec/PRODUCT.md`");
});

test("a listing hides system files and sorts folders first, numbers as numbers", () => {
  deepStrictEqual([".git", ".DS_Store", ".bb-open-pages.yaml.tmp", ".gitignore", "bb-open-pages.yaml"].map(isHiddenName),
    [true, true, true, false, false]);
  const names = (rows: { name: string; kind: "directory" | "file" }[]) => rows.sort(compareEntries).map((row) => row.name);
  deepStrictEqual(names([
    { name: "b.md", kind: "file" }, { name: "10_x", kind: "directory" }, { name: "A.md", kind: "file" },
    { name: "2_x", kind: "directory" }]), ["2_x", "10_x", "A.md", "b.md"]);
});

test("what is open is a tree from the heads of its addresses, the notepad in its ticket", () => {
  const names = (rows: { name: string; pinned: boolean; notepad: boolean; children: unknown[] }[]): unknown =>
    rows.map((row) => [row.name + (row.pinned ? "*" : "") + (row.notepad ? "!" : ""), names(row.children as never)]);
  deepStrictEqual(names(openTree("@DUE117/Notepad.md", [])), [["DUE117", [["Notepad.md!", []]]]]);
  deepStrictEqual(names(openTree("@DUE117/Notepad.md", ["@DUE117/03_Explorer/TechDesign.md", "@DUE117/INDEX.md", "@Duet.git/spec", "@Duet.git/spec/PRODUCT.md"])), [
    ["DUE117", [["Notepad.md!", []], ["03_Explorer", [["TechDesign.md*", []]]], ["INDEX.md*", []]]],
    ["Duet.git", [["spec*", [["PRODUCT.md*", []]]]]],
  ]);
  deepStrictEqual([".venv", ".gitignore", "venv"].map(isDotName), [true, true, false]);
});

test("a search stands under the nearest folder its places share, or at the top", () => {
  deepStrictEqual(searchPlace(["@DUE117/02_Design", "@DUE117/03_Explorer/spec"]), "@DUE117");
  deepStrictEqual(searchPlace(["@DUE117/02_Design"]), "@DUE117/02_Design", "one folder is its own place");
  deepStrictEqual(searchPlace(["@DUE117/02_Design", "@DUE117/02_Design/a"]), "@DUE117/02_Design");
  deepStrictEqual(searchPlace(["@DUE117/02_Design", "@DuetLab/concept-car"]), null, "different heads: the top");
  deepStrictEqual(searchPlace(["@DUE117/02_Design", "@DUE117/02_Designs"]), "@DUE117", "names, not letters");
  deepStrictEqual(searchPlace([]), null);
});

test("a search makes the way to its place", () => {
  const [ticket] = openTree("@DUE117/Notepad.md", [], [{ id: "s_one111", place: "@DUE117/02_Design" }, { id: "s_top111", place: null }]);
  deepStrictEqual(ticket!.children.map((child) => [child.name, child.pinned, child.searches]),
    [["Notepad.md", false, []], ["02_Design", false, ["s_one111"]]]);
});
