// What a text editor would change in a file without being asked: the byte order mark and the line breaks.

export type LineBreak = "\n" | "\r\n" | "\r";

export interface TextFormat {
  /** The file starts with a byte order mark. */
  mark: boolean;
  /** The line break of the file, or the most frequent one when it has several kinds. New lines get it. */
  lineBreak: LineBreak;
}

/** A line break of another kind than the usual one: `at` is where it stands in the lines joined with `\n`. */
export interface OddBreak {
  at: number;
  lineBreak: LineBreak;
}

/** Take a file's text apart into its lines and everything needed to put it back exactly. */
export function openText(content: string): { format: TextFormat; lines: string[]; odd: OddBreak[] } {
  const mark = content.startsWith("\ufeff");
  const lines: string[] = [];
  const breaks: LineBreak[] = [];
  const counts: Record<LineBreak, number> = { "\n": 0, "\r\n": 0, "\r": 0 };
  let from = mark ? 1 : 0;
  for (const match of content.matchAll(/\r\n|\r|\n/g)) {
    const kind = match[0] as LineBreak;
    lines.push(content.slice(from, match.index));
    breaks.push(kind);
    counts[kind]++;
    from = match.index + kind.length;
  }
  lines.push(content.slice(from));
  const lineBreak = (["\n", "\r\n", "\r"] as const).reduce((most, kind) => counts[kind] > counts[most] ? kind : most);
  const odd: OddBreak[] = [];
  if (counts[lineBreak] < breaks.length) {
    let at = 0;
    breaks.forEach((kind, index) => {
      at += lines[index]!.length;
      if (kind !== lineBreak) odd.push({ at, lineBreak: kind });
      at += 1;
    });
  }
  return { format: { mark, lineBreak }, lines, odd };
}

/** Put the file back together. `odd` comes in the order of the text. */
export function closeText({ mark, lineBreak }: TextFormat, lines: Iterable<string>, odd: readonly OddBreak[] = []): string {
  const start = mark ? "\ufeff" : "";
  if (odd.length === 0) return start + [...lines].join(lineBreak);
  const parts = [start];
  let at = 0;
  let next = 0;
  let first = true;
  let pending: LineBreak = lineBreak;
  for (const line of lines) {
    if (!first) parts.push(pending);
    first = false;
    parts.push(line);
    at += line.length;
    while (next < odd.length && odd[next]!.at < at) next++;
    pending = next < odd.length && odd[next]!.at === at ? odd[next]!.lineBreak : lineBreak;
    at += 1;
  }
  return parts.join("");
}
