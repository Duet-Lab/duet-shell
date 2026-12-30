// The least of a tree that still says how the interesting nodes in it are related: the destinations
// and the forks between them. It knows nothing about what the nodes are or how they are drawn.
//
//   here  branches below   role
//   no    none             Inactive      left out
//   no    one              PassThrough   left out, what is below takes its place
//   no    two or more      BranchPoint   kept: it relates its branches
//   yes   none             Destination   kept
//   yes   one or more      Anchor        kept: a destination that also holds others
//
// Branches count, not the nodes in them. So any number of levels without interest can be put between
// two nodes and nothing changes, and there are always fewer branch points than destinations: the
// result grows with what is of interest, not with the tree.

export interface Condensed<Node> {
  node: Node;
  /** Of interest itself. If not, it is a BranchPoint. */
  destination: boolean;
  children: Condensed<Node>[];
}

/** What is kept stands in the order of the tree. */
export function condense<Node>(
  nodes: readonly Node[], childrenOf: (node: Node) => readonly Node[], isDestination: (node: Node) => boolean,
): Condensed<Node>[] {
  return nodes.flatMap((node) => {
    const children = condense(childrenOf(node), childrenOf, isDestination);
    const destination = isDestination(node);
    return destination || children.length > 1 ? [{ node, destination, children }] : children;
  });
}
