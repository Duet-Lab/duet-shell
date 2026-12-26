// Alpha paths as a window walks them: `@<head>/<folder>/<file>`. Duet owns what
// an address means; this only takes one apart for the breadcrumb and builds the
// address of a row from the address of its folder.

/** The segments of an alpha path, head first without its `@`, or null for text that isn't one. */
export function addressSegments(address: string): string[] | null {
  const text = address.trim();
  if (!text.startsWith("@") || /[\\\x00-\x1f\x7f]/u.test(text)) return null;
  const segments = text.slice(1).split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) return null;
  return segments;
}

export function isAddress(address: string): boolean {
  return addressSegments(address) !== null;
}

export function childAddress(folder: string, name: string): string {
  return `${folder.replace(/\/+$/, "")}/${name}`;
}

/** The folder an address lies in, or null for a bare head. */
export function parentAddress(address: string): string | null {
  const segments = addressSegments(address);
  return segments && segments.length > 1 ? `@${segments.slice(0, -1).join("/")}` : null;
}

export function addressName(address: string): string {
  return addressSegments(address)?.at(-1) ?? address;
}

/** Every folder on the way to an address, the head first, each with the address that opens it. */
export function addressTrail(address: string): { name: string; address: string }[] {
  const segments = addressSegments(address) ?? [];
  return segments.map((name, index) => ({
    name: index === 0 ? `@${name}` : name,
    address: `@${segments.slice(0, index + 1).join("/")}`,
  }));
}

/** A row of the tree of what is open: a head, a folder on the way, or a pinned document or folder. */
export interface OpenNode {
  address: string;
  name: string;
  children: OpenNode[];
  /** The person pinned this very document or folder. A folder on the way to one is not pinned. */
  pinned: boolean;
  /** The ticket's own notepad, which is always open. */
  notepad: boolean;
}

/**
 * What is open, as a tree that starts at the heads of the alpha paths: nothing stands at
 * the top that isn't a head. The notepad always lies in its ticket; the rest is what is pinned.
 */
export function openTree(notepad: string, pinned: readonly string[]): OpenNode[] {
  const roots: OpenNode[] = [];
  const add = (address: string, mark: "pinned" | "notepad") => {
    const segments = addressSegments(address);
    if (!segments) return;
    let level = roots;
    let node: OpenNode | undefined;
    segments.forEach((name, at) => {
      const here = `@${segments.slice(0, at + 1).join("/")}`;
      node = level.find((row) => row.address === here);
      if (!node) {
        node = { address: here, name, children: [], pinned: false, notepad: false };
        level.push(node);
      }
      level = node.children;
    });
    if (node) node[mark] = true;
  };
  add(notepad, "notepad");
  for (const address of pinned) add(address, "pinned");
  return roots;
}

/** A name the system or a tool hides by convention: it starts with a dot. */
export function isDotName(name: string): boolean {
  return name.startsWith(".");
}

/**
 * The address a relative link in a document points to, or null when it leaves
 * the head or isn't relative at all.
 */
export function relativeAddress(document: string, target: string): string | null {
  const trimmed = target.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("/") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  const clean = trimmed.split(/[?#]/)[0] ?? "";
  const segments = addressSegments(document);
  if (!clean || !segments) return null;
  const [head, ...folders] = segments.slice(0, -1);
  if (head === undefined) return null;
  for (const part of clean.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (folders.length === 0) return null;
      folders.pop();
    } else folders.push(part);
  }
  return folders.length > 0 ? `@${[head, ...folders].join("/")}` : null;
}

/** What "Copy alpha path" puts on the clipboard: the address as inline code, as the VS Code extension does. */
export function copiedAddress(address: string): string {
  return `\`${address}\``;
}

const HIDDEN_NAMES = new Set([".DS_Store", ".git"]);

/** Names a folder listing leaves out: the system's own files and temporary ones. */
export function isHiddenName(name: string): boolean {
  return HIDDEN_NAMES.has(name) || /^\..*\.tmp$/.test(name);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Folders first, then files, each by name with numbers as numbers: `2_x` before `10_x`. */
export function compareEntries(
  a: { name: string; kind: "directory" | "file" }, b: { name: string; kind: "directory" | "file" },
): number {
  if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
  return collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
