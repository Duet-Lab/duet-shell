// Search results as a tree of folders, the way the explorer shows them: folders first, then
// files, by name. A chain of folders that doesn't branch is one row: `DUE117 / 02_Design / designs`.

import { addressSegments, compareEntries } from "./addresses.ts";

export interface TreeLeaf<T> {
  name: string;
  address: string;
  /** A folder that is itself an entry, such as one the search couldn't read. */
  folder: boolean;
  value: T;
}

export interface TreeFolder<T> {
  /** The address of the last folder of the row. */
  address: string;
  /** The names of the folders the row stands for, joined. */
  label: string;
  folders: TreeFolder<T>[];
  leaves: TreeLeaf<T>[];
}

/** The folders and entries of `entries`, from the heads of their addresses, each chain without branches as one row. */
export function resultTree<T>(entries: readonly { address: string; folder?: boolean; value: T }[]): TreeFolder<T>[] {
  const top: TreeFolder<T> = { address: "", label: "", folders: [], leaves: [] };
  for (const entry of entries) {
    const segments = addressSegments(entry.address);
    if (!segments) continue;
    let node = top;
    segments.slice(0, -1).forEach((name, at) => {
      const address = `@${segments.slice(0, at + 1).join("/")}`;
      let next = node.folders.find((folder) => folder.address === address);
      if (!next) {
        next = { address, label: at === 0 ? `@${name}` : name, folders: [], leaves: [] };
        node.folders.push(next);
      }
      node = next;
    });
    const name = segments.length === 1 ? `@${segments[0]}` : segments.at(-1)!;
    node.leaves.push({ name, address: entry.address, folder: entry.folder === true, value: entry.value });
  }
  const finish = (folder: TreeFolder<T>): TreeFolder<T> => {
    let row = folder;
    // A folder with one folder in it and nothing else shares its row.
    while (row.leaves.length === 0 && row.folders.length === 1) {
      const only = row.folders[0]!;
      row = { ...only, label: `${row.label} / ${only.label}` };
    }
    const folders = row.folders.map(finish)
      .sort((a, b) => compareEntries({ name: a.label, kind: "directory" }, { name: b.label, kind: "directory" }));
    const leaves = [...row.leaves].sort((a, b) => compareEntries(
      { name: a.name, kind: a.folder ? "directory" : "file" }, { name: b.name, kind: b.folder ? "directory" : "file" }));
    return { ...row, folders, leaves };
  };
  const byLabel = (a: TreeFolder<T>, b: TreeFolder<T>) =>
    compareEntries({ name: a.label, kind: "directory" }, { name: b.label, kind: "directory" });
  const roots = top.folders.map(finish).sort(byLabel);
  // An entry that is a bare head, such as a place not found on this machine, stands in a row without a label.
  return top.leaves.length ? [...roots, { address: "", label: "", folders: [], leaves: top.leaves }] : roots;
}

/** Everything under a row, for counts. */
export function leavesOf<T>(folder: TreeFolder<T>): TreeLeaf<T>[] {
  return [...folder.leaves, ...folder.folders.flatMap(leavesOf)];
}
