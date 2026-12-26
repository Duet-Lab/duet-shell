// A complete inline-code span is the address boundary, including spaces in file names.
export function parseAlphaAddress(input: string) {
  const m = /^(@[^/#\n\r]+)\/([^\n\r]+?)(?:\s+#\s+(.+))?$/u.exec(input.trim());
  if (!m) return null;
  const path = m[2].trim();
  if (!path || /[\\\x00-\x1f]/u.test(path) ||
      path.split("/").some(part => !part || part === "." || part === "..")) return null;
  return { root: m[1], path, selector: m[3]?.trim() ?? "" };
}

/**
 * What an inline literal may lead to: an alpha path to a file or a folder, with a place in
 * the file if it names one, or the bare head of a workspace, a ticket, or a repo. Whether
 * anything is there is Duet's to say: `@property` has this form too.
 */
export function parseAlphaLink(input: string): { address: string; selector: string } | null {
  // A folder is often written with a slash at its end.
  const text = input.trim().replace(/\/+$/, "");
  const link = parseAlphaAddress(text);
  if (link) return { address: `${link.root}/${link.path}`, selector: link.selector };
  const head = text;
  return /^@[^\s/#\\\x00-\x1f]+$/u.test(head) && head !== "@." && head !== "@.." ? { address: head, selector: "" } : null;
}

export type Location = { kind: "line"; line: number; column: null } |
  { kind: "range"; startLine: number; endLine: number };

export function locate(selector: string, source: string): Location | null {
  if (!selector) return null;
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const n = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(selector);
  if (n) {
    const start = Number(n[1]), end = Number(n[2] ?? n[1]);
    if (start < 1 || end < start || end > lines.length)
      throw new Error("Line range is outside the current file: " + selector);
    return n[2] ? { kind: "range", startLine: start, endLine: end } :
      { kind: "line", line: start, column: null };
  }
  const found: number[] = [];
  let fence = "";
  let metadata = lines[0] === "---" && /^[\w-]+:/.test(lines[1] ?? "") && lines.slice(2).includes("---");
  lines.forEach((line, i) => {
    if (metadata) { if (i && line === "---") metadata = false; return; }
    const delim = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delim && !fence) { fence = delim[1]; return; }
    if (fence) {
      if (delim && delim[1][0] === fence[0] && delim[1].length >= fence.length && !delim[2].trim()) fence = "";
      return;
    }
    const h = /^ {0,3}#{1,6}[ \t]+(.+)$/.exec(line);
    if (h?.[1].replace(/[ \t]+#+[ \t]*$/, "").trim() === selector) found.push(i+1);
  });
  if (found.length !== 1) throw new Error(found.length ? "The heading appears more than once; use a line number." : "Heading not found: " + selector);
  return { kind: "line", line: found[0], column: null };
}
