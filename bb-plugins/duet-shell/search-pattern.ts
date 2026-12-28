// What a search looks for, as a pattern and as file masks. Pure, so the page can check a
// pattern as it is typed with the same rules the search uses.

/** What a search looks for: the part of a search page the engine needs. */
export interface SearchQuery {
  query: string;
  regex: boolean;
  case: boolean;
  word: boolean;
  include: readonly string[];
  exclude: readonly string[];
}

export interface SearchLine {
  /** 1-based. */
  line: number;
  /** The line, cut around the first match when it is long. */
  text: string;
  /** How many matches the whole line has. */
  count: number;
  /** Matches to highlight, as [start, end) offsets into `text`: those within the preview, the first ones at most. */
  ranges: [number, number][];
}

const PREVIEW_CHARS = 240;
const MAX_HIGHLIGHTS = 50;

/**
 * Masks written in one line, separated by commas: `*.md, *.{ts,tsx}`. A comma inside braces belongs to
 * the mask's alternatives, not between masks. Empty pieces are dropped, repeats kept once.
 */
export function splitMasks(text: string): string[] {
  const masks: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "{") depth++;
    else if (char === "}" && depth > 0) depth--;
    if (char === "," && depth === 0) { masks.push(current); current = ""; } else current += char;
  }
  masks.push(current);
  return [...new Set(masks.map((mask) => mask.trim()).filter(Boolean))];
}

/** The pattern of a search, or the reason it isn't one. */
export function compileQuery(query: SearchQuery): { pattern: RegExp } | { error: string } {
  if (!query.query) return { error: "Type what to look for." };
  let source = query.regex ? query.query : query.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // JavaScript's \b knows only Latin letters; a word here is letters and digits of any script.
  if (query.word) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  try {
    const pattern = new RegExp(source, `gu${query.case ? "" : "i"}`);
    if (pattern.test("")) return { error: "The pattern matches empty text; it would match every line." };
    return { pattern };
  } catch (error) {
    return { error: error instanceof Error ? error.message.replace(/^Invalid regular expression: /, "") : String(error) };
  }
}

/**
 * A file mask as a test of a path relative to a search root. A mask without `/` is matched
 * against the name alone; one with `/` against the whole relative path. `*` stays within a
 * folder, `**` crosses folders, `?` is one character, `{a,b}` is either.
 */
export function maskTest(mask: string): (relativePath: string, name: string) => boolean {
  const trimmed = mask.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  let source = "";
  for (let at = 0; at < trimmed.length; at++) {
    const char = trimmed[at]!;
    if (char === "*") {
      if (trimmed[at + 1] === "*") {
        at++;
        if (trimmed[at + 1] === "/") { at++; source += "(?:.*/)?"; } else source += ".*";
      } else source += "[^/]*";
    } else if (char === "?") source += "[^/]";
    else if (char === "{") {
      const end = trimmed.indexOf("}", at);
      if (end < 0) { source += "\\{"; continue; }
      source += `(?:${trimmed.slice(at + 1, end).split(",").map((part) => part.replace(/[.+^$()|[\]\\]/g, "\\$&")
        .replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")).join("|")})`;
      at = end;
    } else source += char.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  const pattern = new RegExp(`^${source}$`, "iu");
  return trimmed.includes("/") ? (path) => pattern.test(path) : (_, name) => pattern.test(name);
}

/** Where a line's matches are, with the line cut to a preview around the first one. */
export function matchLine(pattern: RegExp, text: string, line: number): SearchLine | null {
  pattern.lastIndex = 0;
  const ranges: [number, number][] = [];
  let count = 0;
  // Every match counts; only the first ones are kept for the preview's highlights.
  for (let found = pattern.exec(text); found; found = pattern.exec(text)) {
    count++;
    if (ranges.length < MAX_HIGHLIGHTS) ranges.push([found.index, found.index + found[0].length]);
    // An empty match moves on by one character: a whole code point, or `u` would stand still on an emoji.
    if (found[0].length === 0) pattern.lastIndex += (text.codePointAt(found.index) ?? 0) > 0xffff ? 2 : 1;
  }
  if (count === 0) return null;
  if (text.length <= PREVIEW_CHARS) return { line, text, count, ranges };
  const start = Math.max(0, ranges[0]![0] - 60);
  const end = Math.min(text.length, start + PREVIEW_CHARS);
  const prefix = start > 0 ? "…" : "";
  const shift = prefix.length - start;
  return {
    line,
    text: `${prefix}${text.slice(start, end)}${end < text.length ? "…" : ""}`,
    count,
    ranges: ranges.filter(([from]) => from < end).map(([from, to]) => [from + shift, Math.min(to, end) + shift]),
  };
}
