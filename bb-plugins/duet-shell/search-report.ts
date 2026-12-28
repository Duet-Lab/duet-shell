// The results of a search as a file in its ticket: `searches/<id>.md`. One Markdown file serves the
// person, an agent, and the page that shows the results again. Its form is strict and versioned:
// what the page needs and can't recompute (counts, highlights, sizes, reasons) rides along in an
// HTML comment at the end of each record, and every text from a searched file sits in a code span
// fenced longer than any run of backticks in it, so it never turns into Markdown.

import type { FileHits, Skipped, SkipReason } from "./search-engine.ts";
import type { SearchLine } from "./search-pattern.ts";
import type { SearchPage } from "./tabs.ts";

export const REPORT_FORMAT = "duet-search-results/1";
export const REPORTS_FOLDER = "searches";
/** The first bytes of every report: how a search knows one when it meets it. */
export const REPORT_MARKER = `---\nformat: ${JSON.stringify(REPORT_FORMAT)}\n`;
const REPORT_NAME = /^\.?s_[a-z0-9]{6,32}\.md(\.tmp)?$/;

/** Whether a file by this name in a folder by that name may be a report; its first bytes decide. */
export const mayBeReport = (folder: string, name: string) => folder === REPORTS_FOLDER && REPORT_NAME.test(name);

export const reportAddress = (ticket: string, id: string) => `@${ticket}/${REPORTS_FOLDER}/${id}.md`;

export type ReportState = "done" | "stopped" | "limit" | "failed";

/** A finished run, or what a stopped one had found: unknown totals stay unknown, never zero. */
export interface SearchReport {
  /** The search as it was when this run started. */
  page: SearchPage;
  started: string;
  finished: string;
  state: ReportState;
  /** Files read, when the run said so; a run that was stopped didn't. */
  filesRead: number | null;
  matches: number;
  /** Entries left unread by reason, all of them; the list itself may hold fewer. */
  skippedCounts: Partial<Record<SkipReason, number>>;
  error: string | null;
  hits: FileHits[];
  skipped: Skipped[];
}

export class ReportError extends Error {}

/** A code span that holds `text` exactly: fenced longer than any backtick run in it, padded by one space. */
function code(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence} ${text} ${fence}`;
}

/** Reads a code span at `at`; returns its text and where it ends. No run of backticks inside is as long as the fence. */
function readCode(line: string, at: number): { text: string; end: number } {
  let fence = 0;
  while (line[at + fence] === "`") fence++;
  if (fence === 0 || line[at + fence] !== " ") throw new ReportError(`expected a code span: ${line.slice(0, 80)}`);
  const start = at + fence + 1;
  const found = line.indexOf(` ${"`".repeat(fence)}`, start);
  if (found < 0) throw new ReportError(`unclosed code span: ${line.slice(0, 80)}`);
  return { text: line.slice(start, found), end: found + fence + 1 };
}

/**
 * Machine data in an HTML comment at the end of a record. `<` and `>` are escaped, so the last `<!--` of a
 * line always opens it, whatever the found text before it holds, and nothing in it can end it.
 */
const note = (data: unknown) => `<!-- ${JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e")} -->`;

function readNote<T>(line: string): T {
  const at = line.lastIndexOf("<!-- ");
  if (at < 0 || !line.endsWith(" -->")) throw new ReportError(`missing data: ${line.slice(0, 80)}`);
  try {
    return JSON.parse(line.slice(at + 5, -4)) as T;
  } catch {
    throw new ReportError(`unreadable data: ${line.slice(0, 80)}`);
  }
}

function size(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const REASON_TITLES: Record<SkipReason, string> = {
  mask: "Left out by a mask", binary: "Looks binary", settings: "Search page settings", report: "Search results",
  longLine: "A line over 1 MB", link: "Symbolic links", special: "Not a regular file", unreadable: "Couldn't be read",
  folder: "Folders that couldn't be read", unresolved: "Places not found",
};

const HEAD_KEYS = ["format", "search", "query", "in", "regex", "case", "word", "include", "exclude", "started", "finished",
  "state", "filesRead", "matches", "skipped", "error"] as const;

export function renderReport(report: SearchReport): string {
  const { page } = report;
  const head: Record<(typeof HEAD_KEYS)[number], unknown> = {
    format: REPORT_FORMAT, search: page.search, query: page.query, in: page.in, regex: page.regex, case: page.case,
    word: page.word, include: page.include, exclude: page.exclude, started: report.started, finished: report.finished,
    state: report.state, filesRead: report.filesRead, matches: report.matches, skipped: report.skippedCounts,
    error: report.error,
  };
  const lines = ["---", ...HEAD_KEYS.map((key) => `${key}: ${JSON.stringify(head[key])}`), "---", ""];
  const files = report.hits.length;
  const status = report.state === "done" ? "complete" : report.state === "limit" ? "incomplete: stopped at the limit of matches"
    : report.state === "stopped" ? "incomplete: stopped" : `failed: ${report.error ?? "unknown"}`;
  lines.push(`# Search: ${code(page.query)}`, "",
    `${report.matches} matches in ${files} files${report.filesRead === null ? "" : ` · ${report.filesRead} files read`} · ${status}`,
    `In: ${page.in.map(code).join(", ")}`, "", "## Found", "");
  for (const file of report.hits) {
    lines.push(`### ${code(file.address)} · ${size(file.size)} ${note({ size: file.size })}`, "");
    for (const hit of file.lines) {
      lines.push(`- ${code(`${file.address} # ${hit.line}`)}${hit.count > 1 ? ` ×${hit.count}` : ""} — ${code(hit.text)} ${note([hit.count, hit.ranges])}`);
    }
    lines.push("");
  }
  lines.push("## Not searched", "");
  const reasons = Object.keys(REASON_TITLES) as SkipReason[];
  for (const reason of reasons) {
    const count = report.skippedCounts[reason] ?? 0;
    const entries = report.skipped.filter((entry) => entry.reason === reason);
    if (count === 0 && entries.length === 0) continue;
    lines.push(`### ${REASON_TITLES[reason]} · ${count}${entries.length < count ? ` (${entries.length} listed)` : ""}`, "");
    for (const entry of entries) {
      const shown = [entry.folder ? "folder" : size(entry.size), entry.detail].filter(Boolean).join(" · ");
      const data = { reason, ...(entry.size === undefined ? {} : { size: entry.size }), ...(entry.detail ? { detail: entry.detail } : {}),
        ...(entry.folder ? { folder: true } : {}) };
      lines.push(`- ${code(entry.address)}${shown ? ` — ${shown}` : ""} ${note(data)}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** The report in `text`. Throws `ReportError` for a file of another format or one that was changed by hand. */
export function parseReport(text: string): SearchReport {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") throw new ReportError("not a search report");
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new ReportError("the head of the report doesn't end");
  const head: Record<string, unknown> = {};
  for (const line of lines.slice(1, end)) {
    const at = line.indexOf(": ");
    if (at < 0) throw new ReportError(`unreadable head line: ${line.slice(0, 80)}`);
    try {
      head[line.slice(0, at)] = JSON.parse(line.slice(at + 2));
    } catch {
      throw new ReportError(`unreadable head line: ${line.slice(0, 80)}`);
    }
  }
  if (head.format !== REPORT_FORMAT) throw new ReportError(`unknown report format ${JSON.stringify(head.format)}`);
  const page = {
    search: head.search, in: head.in, query: head.query, regex: head.regex, case: head.case, word: head.word,
    include: head.include, exclude: head.exclude,
  } as SearchPage;
  const hits: FileHits[] = [];
  const skipped: Skipped[] = [];
  let section: "found" | "skipped" | null = null;
  for (const line of lines.slice(end + 1)) {
    if (line === "## Found") { section = "found"; continue; }
    if (line === "## Not searched") { section = "skipped"; continue; }
    if (section === "found" && line.startsWith("### ")) {
      const { text: address } = readCode(line, 4);
      hits.push({ address, size: readNote<{ size: number }>(line).size, lines: [] });
    } else if (section === "found" && line.startsWith("- ")) {
      const file = hits.at(-1);
      if (!file) throw new ReportError("a found line before its file");
      const { text: place, end: after } = readCode(line, 2);
      const number = Number(place.slice(place.lastIndexOf(" # ") + 3));
      const textAt = line.indexOf(" — ", after);
      if (textAt < 0 || !Number.isInteger(number)) throw new ReportError(`unreadable found line: ${line.slice(0, 80)}`);
      const { text } = readCode(line, textAt + 3);
      const [count, ranges] = readNote<[number, [number, number][]]>(line);
      file.lines.push({ line: number, text, count, ranges } satisfies SearchLine);
    } else if (section === "skipped" && line.startsWith("- ")) {
      const { text: address } = readCode(line, 2);
      const data = readNote<{ reason: SkipReason; size?: number; detail?: string; folder?: boolean }>(line);
      skipped.push({ address, ...data });
    }
  }
  return {
    page, started: String(head.started), finished: String(head.finished), state: head.state as ReportState,
    filesRead: head.filesRead as number | null, matches: head.matches as number,
    skippedCounts: (head.skipped ?? {}) as Partial<Record<SkipReason, number>>, error: (head.error ?? null) as string | null,
    hits, skipped,
  };
}
