import { isMap, isScalar, isSeq, parseDocument, type Node } from "yaml";

export interface MarkdownDocument {
  frontmatter: ReadonlyArray<{ key: string; value: string }>;
  /** The whole frontmatter as written, when it isn't valid YAML and has no fields to show. */
  invalidFrontmatter?: string;
  body: string;
}

/** The source of a node. A block collection starts on its own line and loses its indentation. */
function sourceOf(node: Node, yaml: string): string {
  const [start, end] = node.range!;
  const indent = start - (yaml.lastIndexOf("\n", start - 1) + 1);
  const text = yaml.slice(start, end).trimEnd();
  const isBlock = (isMap(node) || isSeq(node)) && !node.flow;
  return isBlock ? text.replaceAll(`\n${" ".repeat(indent)}`, "\n") : text;
}

/** Values are shown the way they are written: `1.10` stays `1.10`, and `null` stays `null`. */
function show(node: Node | null, yaml: string): string {
  if (node === null) return "";
  if (isScalar(node)) return (node.source ?? "").trimEnd();
  if (isSeq(node) && !node.flow && node.items.every((item) => isScalar(item))) {
    return node.items.map((item) => show(item as Node, yaml)).filter(Boolean).join(", ");
  }
  return sourceOf(node, yaml);
}

/** Split a Markdown document into the fields of its frontmatter and its body. */
export function parseMarkdownDocument(raw: string): MarkdownDocument {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!match) return { frontmatter: [], body: raw };
  const yaml = match[1]!.replaceAll("\r\n", "\n");
  const body = raw.slice(match[0].length);
  const { contents, errors } = parseDocument(yaml);
  if (errors.length > 0) return { frontmatter: [], invalidFrontmatter: yaml, body };
  if (contents === null) return { frontmatter: [], body };
  // Text between two thematic breaks, not frontmatter.
  if (!isMap(contents)) return { frontmatter: [], body: raw };
  return {
    frontmatter: contents.items.map(({ key, value }) => ({
      key: show(key as Node, yaml),
      value: show(value as Node | null, yaml),
    })),
    body,
  };
}
