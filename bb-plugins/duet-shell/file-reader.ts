import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, open, type FileHandle } from "node:fs/promises";
import { basename, dirname, relative, sep } from "node:path";
import {
  classifyFile, HEAD_BYTES, looksBinary, MAX_EDITABLE_BYTES, MAX_IMAGE_BYTES, PART_BYTES, type FileType, type Media, utf16Of,
} from "./file-types.ts";
import { decodeUtf8, decodeUtf8Part } from "./text-encoding.ts";

/** Why a text that could be edited is only shown: the system protects it, or Duet itself writes it. */
export type Lock = "protected" | "duet";
export type Part = "start" | "end";

/**
 * What a file is on screen. `path` is the alpha path it was asked for with, `absolutePath` where it
 * lies. `version` changes with the file.
 */
export type FileView = { path: string; name: string; size: number; absolutePath: string; version: string } & (
  /** The whole text, valid UTF-8. `sha256` names these very bytes: a save replaces only them. */
  | { kind: "text"; content: string; sha256: string; lock: Lock | null }
  /** Text the window has to decode: in another encoding, damaged, or the part of a long one between `from` and `to`. */
  | { kind: "bytes"; base64: string; from: number; to: number }
  | { kind: "image"; dataUrl: string }
  /** Played or shown by the browser from the `media` route. */
  | { kind: "media"; media: Media }
  | { kind: "other"; type: FileType; reason: "format" | "image-too-large" }
);

export const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Files the Duet server keeps its own state in. Another writer would change tabs and searches behind its back. */
export function isDuetState(absolutePath: string): boolean {
  const name = basename(absolutePath);
  return name === "bb-open-pages.yaml" || name === "tabs.yaml" || name === "tab.yaml" ||
    (basename(dirname(absolutePath)) === "searches" && /^s_[a-z0-9]+\.md$/i.test(name));
}

/** A save replaces the file, so both the file and its folder have to allow writing. */
export async function lockOf(absolutePath: string): Promise<Lock | null> {
  if (isDuetState(absolutePath)) return "duet";
  try {
    await access(absolutePath, constants.W_OK);
    await access(dirname(absolutePath), constants.W_OK);
    return null;
  } catch {
    return "protected";
  }
}

async function readRange(file: FileHandle, from: number, to: number): Promise<Buffer> {
  const buffer = Buffer.alloc(to - from);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, from + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

/** A part is trimmed to whole lines only when that costs little: some files are one endless line. */
const TRIM_BYTES = 64 * 1024;

/** The first or the last part of a long text, cut between lines where there is a line break near the cut. */
async function readPart(file: FileHandle, size: number, part: Part): Promise<{ bytes: Buffer; from: number; to: number }> {
  // An even offset keeps the two-byte characters of UTF-16 whole.
  const from = part === "start" ? 0 : (size - PART_BYTES) & ~1;
  const bytes = await readRange(file, from, part === "start" ? PART_BYTES : size);
  const utf16 = bytes.subarray(0, HEAD_BYTES).includes(0);
  if (utf16) return { bytes, from, to: from + bytes.length };
  if (part === "start") {
    const last = bytes.lastIndexOf(0x0a) + 1;
    const end = bytes.length - last <= TRIM_BYTES ? last : bytes.length;
    return { bytes: bytes.subarray(0, end), from: 0, to: end };
  }
  const first = bytes.indexOf(0x0a) + 1;
  const start = first <= TRIM_BYTES ? first : 0;
  return { bytes: bytes.subarray(start), from: from + start, to: from + bytes.length };
}

/** Read a file for the screen. `address` is the alpha path it was asked for with. */
export async function readFileView(
  absolutePath: string, info: Stats, address: string, name: string, part: Part = "start",
): Promise<FileView> {
  const file = await open(absolutePath, "r");
  try {
    const { size } = info;
    const about = { path: address, name, size, absolutePath, version: `${size}-${Math.trunc(info.mtimeMs)}` };
    const binary = { ...about, kind: "other" as const, type: { name: "Text with binary data inside", how: "content" as const }, reason: "format" as const };
    const readLong = async (whole: number): Promise<FileView> => {
      const { bytes, from, to } = await readPart(file, whole, part);
      if (decodeUtf8Part(bytes) === null && !utf16Of(bytes.subarray(0, HEAD_BYTES)) && looksBinary(bytes)) return binary;
      return { ...about, size: whole, kind: "bytes", base64: bytes.toString("base64"), from, to };
    };
    const head = await readRange(file, 0, Math.min(size, HEAD_BYTES));
    const kind = classifyFile(head, size, name);
    if (kind.as === "other") return { ...about, kind: "other", type: kind.type, reason: "format" };
    if (kind.as === "media") return { ...about, kind: "media", media: kind.media };
    if (kind.as === "image") {
      if (size > MAX_IMAGE_BYTES) {
        return { ...about, kind: "other", type: { name: "Image", how: "content" }, reason: "image-too-large" };
      }
      const bytes = await readRange(file, 0, size);
      return { ...about, kind: "image", dataUrl: `data:${kind.mime};base64,${bytes.toString("base64")}` };
    }
    if (size > MAX_EDITABLE_BYTES) return readLong(size);
    // The file may have grown since it was looked at: one more byte than the limit tells.
    const bytes = await readRange(file, 0, MAX_EDITABLE_BYTES + 1);
    if (bytes.length > MAX_EDITABLE_BYTES) return readLong((await file.stat()).size);
    const content = decodeUtf8(bytes);
    if (content === null) {
      // A script may carry a program after its first lines.
      if (!utf16Of(head) && looksBinary(bytes)) return binary;
      return { ...about, size: bytes.length, kind: "bytes", base64: bytes.toString("base64"), from: 0, to: bytes.length };
    }
    return { ...about, size: bytes.length, kind: "text", content, sha256: sha256Of(bytes), lock: await lockOf(absolutePath) };
  } finally {
    await file.close();
  }
}

/** The single byte range a player asks for: null for the whole file, "none" when it lies outside. */
export function byteRange(header: string | null, size: number): { start: number; end: number } | "none" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start < size && start <= end ? { start, end } : "none";
}

/** What the browser plays or shows of a file, judged by its bytes; null for anything else. */
export async function mediaOf(absolutePath: string, size: number, name: string): Promise<{ media: Media; mime: string } | null> {
  const file = await open(absolutePath, "r");
  try {
    const kind = classifyFile(await readRange(file, 0, Math.min(size, HEAD_BYTES)), size, name);
    return kind.as === "media" ? { media: kind.media, mime: kind.mime } : null;
  } finally {
    await file.close();
  }
}

/**
 * The folder an HTML page is shown from: its own, or the one above that it names in its links, but
 * never above `limit`. The page can load everything inside, so it gets no more than it asks for.
 */
export async function pageRoot(absolutePath: string, limit: string): Promise<string> {
  const file = await open(absolutePath, "r");
  let text: string;
  try {
    text = (await readRange(file, 0, 2 * 1024 * 1024)).toString("latin1");
  } finally {
    await file.close();
  }
  let up = 0;
  for (const match of text.matchAll(/(?:src|href|url)\s*[=(]\s*["']?((?:\.\.\/)+)/gi)) up = Math.max(up, match[1]!.length / 3);
  const folders = relative(limit, dirname(absolutePath)).split(sep).filter(Boolean).length;
  let root = dirname(absolutePath);
  for (let step = 0; step < Math.min(up, folders); step++) root = dirname(root);
  return root;
}
