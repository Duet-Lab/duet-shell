import { deepStrictEqual, equal } from "node:assert/strict";
import test from "node:test";
import { condense, type Condensed } from "./condensed-tree.ts";

interface Node { name: string; wanted: boolean; children: Node[] }
const node = (name: string, wanted: boolean, ...children: Node[]): Node => ({ name, wanted, children });
const of = (name: string, ...children: Node[]) => node(name, false, ...children);
const to = (name: string, ...children: Node[]) => node(name, true, ...children);
const condensed = (nodes: readonly Node[]) => condense(nodes, ({ children }) => children, ({ wanted }) => wanted);
/** A destination has a star. */
const drawn = (nodes: readonly Condensed<Node>[]): string => nodes.map(({ node: { name }, destination, children }) =>
  `${name}${destination ? "*" : ""}${children.length ? `(${drawn(children)})` : ""}`).join(" ");
const count = (nodes: readonly Condensed<Node>[], wanted: (one: Condensed<Node>) => boolean): number =>
  nodes.reduce((sum, one) => sum + (wanted(one) ? 1 : 0) + count(one.children, wanted), 0);

test("each role is kept or left out", () => {
  const cases: [string, Node, string][] = [
    ["Inactive", of("x", of("a"), of("b")), ""],
    ["PassThrough", of("x", to("a"), of("b")), "a*"],
    ["BranchPoint", of("x", to("a"), to("b")), "x(a* b*)"],
    ["Destination", to("x", of("a")), "x*"],
    ["Anchor of one", to("x", to("a")), "x*(a*)"],
    ["Anchor of two", to("x", to("a"), to("b")), "x*(a* b*)"],
  ];
  for (const [role, tree, expected] of cases) equal(drawn(condensed([tree])), expected, role);
});

test("branches count, not the nodes in them", () => {
  // Two nodes of interest, one under the other, are one branch.
  equal(drawn(condensed([of("x", to("a", to("b")))])), "a*(b*)");
  // A branch point under a branch of its own is one branch too.
  equal(drawn(condensed([of("x", of("y", to("a"), to("b")))])), "y(a* b*)");
  equal(drawn(condensed([of("x", of("y", to("a"), to("b")), to("c"))])), "x(y(a* b*) c*)");
});

/** Every tree of this size, each node with interest and without. */
function* trees(size: number): Generator<Node[]> {
  if (!size) { yield []; return; }
  for (let first = 1; first <= size; first += 1) {
    for (const children of trees(first - 1)) {
      for (const rest of trees(size - first)) {
        for (const wanted of [true, false]) yield [node("", wanted, ...children), ...rest];
      }
    }
  }
}

test("on every small tree the guarantees hold", () => {
  const stretch = (nodes: readonly Node[]): Node[] => nodes.map(({ name, wanted, children }) => {
    let long = node(name, wanted, ...stretch(children));
    for (let level = 0; level < 100; level += 1) long = of("empty", long);
    return long;
  });
  let checked = 0;
  for (let size = 1; size <= 6; size += 1) {
    for (const tree of trees(size)) {
      let id = 0;
      const name = (nodes: readonly Node[]): void => nodes.forEach((one) => {
        id += 1;
        one.name = String(id);
        name(one.children);
      });
      // Children are shared between the trees of one size, so each tree is a copy.
      const own = structuredClone(tree);
      name(own);
      const kept = condensed(own);
      const interesting = (nodes: readonly Node[]): number => nodes.reduce((sum, { wanted, children }) => sum + (wanted ? 1 : 0) + interesting(children), 0);
      const destinations = count(kept, ({ destination }) => destination);
      const branchPoints = count(kept, ({ destination }) => !destination);
      equal(destinations, interesting(own));
      if (branchPoints >= Math.max(destinations, 1)) throw new Error(`${branchPoints} branch points for ${destinations}: ${drawn(kept)}`);
      if (size <= 4) deepStrictEqual(drawn(condensed(stretch(own))), drawn(kept));
      checked += 1;
    }
  }
  equal(checked, 2 + 8 + 40 + 224 + 1344 + 8448);
});
