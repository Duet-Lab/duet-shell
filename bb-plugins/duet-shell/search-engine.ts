// Text search over the folders a person chose. Nothing it leaves unread is hidden: every file or
// folder it doesn't read is reported with the reason, so "nothing found" means nothing was found.
// It runs in a worker thread (`search-worker.ts`): a pattern that backtracks for minutes must
// not stall the plugin, and stopping a search ends the thread.

import { lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { mayBeReport, REPORT_MARKER } from "./search-report.ts";
import { compileQuery, maskTest, matchLine, type SearchLine, type SearchQuery } from "./search-pattern.ts";

export { compileQuery, maskTest, matchLine, type SearchLine, type SearchQuery };

/** A place to search: its alpha path and where it is on this machine. */
export interface SearchRoot {
  address: string;
  path: string;
}

export interface FileHits {
  address: string;
  size: number;
  lines: SearchLine[];
}

export type SkipReason =
  | "mask" | "binary" | "unreadable" | "folder" | "link" | "special" | "longLine" | "settings" | "report" | "unresolved";

export interface Skipped {
  address: string;
  reason: SkipReason;
  /** Bytes, for a file. */
  size?: number;
  /** What went wrong, for a file or a folder that couldn't be read. */
  detail?: string;
  /** A folder: how many files are in it is unknown. */
  folder?: boolean;
}

export interface SearchTotals {
  filesRead: number;
  bytesRead: number;
  matches: number;
  filesWithMatches: number;
  /** Skipped entries by reason, all of them: the list itself is cut at `MAX_SKIPPED_LISTED` per reason. */
  skipped: Partial<Record<SkipReason, number>>;
}

export type SearchEvent =
  | { type: "hits"; file: FileHits }
  | { type: "skipped"; entry: Skipped };

export const MAX_MATCHES = 10_000;
export const MAX_SKIPPED_LISTED = 2_000;
export const MAX_LINE_BYTES = 1024 * 1024;
const BINARY_PROBE_BYTES = 8 * 1024;
const CHUNK_BYTES = 64 * 1024;
/** A ticket's open pages hold the phrase itself: every search would find it there. */
export const SETTINGS_FILE = "bb-open-pages.yaml";

const childAddress = (address: string, name: string) => `${address}/${name}`;
const describe = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? String(error);

/**
 * Search the roots and report each file with matches and each entry left unread, in the order
 * of names. Returns how it went. `stopped` is asked between files and between chunks.
 */
export async function searchRoots(
  roots: readonly SearchRoot[], query: SearchQuery, emit: (event: SearchEvent) => void, stopped: () => boolean,
): Promise<{ totals: SearchTotals; complete: boolean; limit: boolean } | { error: string }> {
  const compiled = compileQuery(query);
  if ("error" in compiled) return { error: compiled.error };
  const { pattern } = compiled;
  const includes = query.include.map(maskTest);
  const excludes = query.exclude.map(maskTest);
  const totals: SearchTotals = { filesRead: 0, bytesRead: 0, matches: 0, filesWithMatches: 0, skipped: {} };
  let limit = false;

  const skip = (entry: Skipped) => {
    const count = (totals.skipped[entry.reason] ?? 0) + 1;
    totals.skipped[entry.reason] = count;
    if (count <= MAX_SKIPPED_LISTED) emit({ type: "skipped", entry });
  };

  // A place reached twice, by two addresses or inside another root, is searched once.
  const real = await Promise.all(roots.map((root) => realpath(root.path).catch(() => null)));
  const unique: { root: SearchRoot; real: string }[] = [];
  roots.forEach((root, at) => {
    const path = real[at];
    if (!path) { skip({ address: root.address, reason: "unreadable", detail: "not found on this machine", folder: true }); return; }
    if (unique.some((other) => other.real === path)) return;
    unique.push({ root, real: path });
  });
  // Inside by the path's own rules, so that `\\` on Windows counts as much as `/`.
  const inside = (path: string, folder: string) => {
    const way = relative(folder, path);
    return way !== "" && way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way);
  };
  const kept = unique.filter(({ real: path }) => !unique.some((other) => other.real !== path && inside(path, other.real)));

  // `report`: the name says it may be the results of a search; its first bytes decide.
  const readFile = async (path: string, address: string, size: number, report = false) => {
    let handle;
    try {
      handle = await open(path, "r");
    } catch (error) {
      skip({ address, reason: "unreadable", size, detail: describe(error) });
      return;
    }
    try {
      const buffer = Buffer.alloc(CHUNK_BYTES);
      const decoder = new TextDecoder("utf-8");
      const lines: SearchLine[] = [];
      let pending = "";
      let pendingBytes = 0;
      let lineNumber = 0;
      let first = true;
      const take = (text: string) => {
        lineNumber++;
        if (limit) return;
        const hit = matchLine(pattern, text.endsWith("\r") ? text.slice(0, -1) : text, lineNumber);
        if (!hit) return;
        lines.push(hit);
        totals.matches += hit.count;
        if (totals.matches >= MAX_MATCHES) limit = true;
      };
      for (;;) {
        if (stopped() || limit) break;
        const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, null);
        if (bytesRead === 0) break;
        const chunk = buffer.subarray(0, bytesRead);
        if (first) {
          first = false;
          if (chunk.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
            skip({ address, reason: "binary", size });
            return;
          }
          // Results of searches would find the phrase again with every run, each run more of it.
          if (report && chunk.subarray(0, REPORT_MARKER.length).toString("utf8") === REPORT_MARKER) {
            skip({ address, reason: "report", size });
            return;
          }
          totals.filesRead++;
        }
        totals.bytesRead += bytesRead;
        const text = pending + decoder.decode(chunk, { stream: true });
        const parts = text.split("\n");
        pending = parts.pop() ?? "";
        pendingBytes = Buffer.byteLength(pending);
        for (const part of parts) take(part);
        if (pendingBytes > MAX_LINE_BYTES) {
          skip({ address, reason: "longLine", size, detail: `line ${lineNumber + 1}` });
          pending = "";
          break;
        }
      }
      if (first) totals.filesRead++;
      if (pending && !stopped()) take(pending + decoder.decode());
      if (lines.length) {
        totals.filesWithMatches++;
        emit({ type: "hits", file: { address, size, lines } });
      }
    } finally {
      await handle.close();
    }
  };

  const walk = async (path: string, address: string, relative: string): Promise<void> => {
    let names: string[];
    try {
      names = await readdir(path);
    } catch (error) {
      skip({ address, reason: "folder", detail: describe(error), folder: true });
      return;
    }
    // macOS hands out names in NFD; addresses are compared in NFC.
    const rows = names.map((name) => ({ name, shown: name.normalize("NFC") }))
      .sort((a, b) => a.shown.localeCompare(b.shown, undefined, { numeric: true, sensitivity: "base" }));
    for (const { name, shown } of rows) {
      if (stopped() || limit) return;
      const childPath = join(path, name);
      const child = childAddress(address, shown);
      const childRelative = relative ? `${relative}/${shown}` : shown;
      let info;
      try {
        info = await lstat(childPath);
      } catch (error) {
        skip({ address: child, reason: "unreadable", detail: describe(error) });
        continue;
      }
      if (info.isSymbolicLink()) { skip({ address: child, reason: "link" }); continue; }
      if (info.isDirectory()) {
        if (excludes.some((test) => test(childRelative, shown))) {
          skip({ address: child, reason: "mask", folder: true });
          continue;
        }
        await walk(childPath, child, childRelative);
        continue;
      }
      if (!info.isFile()) { skip({ address: child, reason: "special" }); continue; }
      const size = info.size;
      if (excludes.some((test) => test(childRelative, shown))
        || (includes.length > 0 && !includes.some((test) => test(childRelative, shown)))) {
        skip({ address: child, reason: "mask", size });
        continue;
      }
      if (shown === SETTINGS_FILE) { skip({ address: child, reason: "settings", size }); continue; }
      await readFile(childPath, child, size, mayBeReport(basename(path), name));
    }
  };

  for (const { root, real: path } of kept) {
    if (stopped() || limit) break;
    let info;
    try {
      info = await lstat(path);
    } catch (error) {
      skip({ address: root.address, reason: "unreadable", detail: describe(error), folder: true });
      continue;
    }
    if (info.isDirectory()) await walk(path, root.address, "");
    else if (info.isFile()) {
      const name = root.address.split("/").at(-1) ?? root.address;
      if (name === SETTINGS_FILE) skip({ address: root.address, reason: "settings", size: info.size });
      else await readFile(path, root.address, info.size);
    } else skip({ address: root.address, reason: "special" });
  }
  return { totals, complete: !stopped() && !limit, limit };
}
