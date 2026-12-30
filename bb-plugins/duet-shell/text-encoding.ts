// Reading text that isn't plain UTF-8. Nothing here is ever written back to a file.

import { utf16Of } from "./file-types.ts";

/** The text of valid UTF-8, its byte order mark included, or null. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The same for a part of a longer text, which may begin or end in the middle of a character. */
export function decodeUtf8Part(bytes: Uint8Array): string | null {
  let from = 0;
  while (from < 3 && (bytes[from] ?? 0) >> 6 === 2) from++;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(from), { stream: true });
  } catch {
    return null;
  }
}

export const ENCODINGS = [
  { id: "windows-1251", name: "Windows-1251 (Cyrillic)" },
  { id: "koi8-r", name: "KOI8-R (Cyrillic)" },
  { id: "ibm866", name: "DOS 866 (Cyrillic)" },
  { id: "x-mac-cyrillic", name: "Mac Cyrillic" },
  { id: "iso-8859-5", name: "ISO 8859-5 (Cyrillic)" },
  { id: "windows-1252", name: "Windows-1252 (Western)" },
  { id: "windows-1250", name: "Windows-1250 (Central European)" },
  { id: "windows-1253", name: "Windows-1253 (Greek)" },
  { id: "windows-1254", name: "Windows-1254 (Turkish)" },
  { id: "windows-1255", name: "Windows-1255 (Hebrew)" },
  { id: "windows-1256", name: "Windows-1256 (Arabic)" },
  { id: "utf-16le", name: "UTF-16 LE" },
  { id: "utf-16be", name: "UTF-16 BE" },
  { id: "gb18030", name: "GB 18030 (Chinese)" },
  { id: "big5", name: "Big5 (Chinese)" },
  { id: "shift_jis", name: "Shift JIS (Japanese)" },
  { id: "euc-kr", name: "EUC-KR (Korean)" },
] as const;

export type EncodingId = (typeof ENCODINGS)[number]["id"];
export const encodingName = (id: EncodingId): string => ENCODINGS.find((row) => row.id === id)!.name;

/** How the encoding is known: by a mark in the file, by what the file says about itself, or by its letters. */
export type EncodingSource = "mark" | "declared" | "guess";

export type OddText =
  | { kind: "encoding"; encoding: EncodingId; source: EncodingSource }
  /** UTF-8 with broken bytes: `places` are offsets of their replacement characters in the text. */
  | { kind: "damaged"; text: string; places: number[] };

/** The length of the valid UTF-8 character at `at`, or minus the number of broken bytes to replace as one. */
function utf8Step(bytes: Uint8Array, at: number): number {
  const lead = bytes[at]!;
  if (lead < 0x80) return 1;
  const length = lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
  if (length === 0) return -1;
  for (let i = 1; i < length; i++) {
    const byte = bytes[at + i];
    const low = i > 1 ? 0x80 : lead === 0xe0 ? 0xa0 : lead === 0xf0 ? 0x90 : 0x80;
    const high = i > 1 ? 0xbf : lead === 0xed ? 0x9f : lead === 0xf4 ? 0x8f : 0xbf;
    if (byte === undefined || byte < low || byte > high) return -i;
  }
  return length;
}

/** Bytes that are mostly UTF-8, with a replacement character for each broken place; null for another encoding. */
function readDamagedUtf8(bytes: Uint8Array): { text: string; places: number[] } | null {
  let whole = 0;
  let broken = 0;
  for (let at = 0; at < bytes.length;) {
    const step = utf8Step(bytes, at);
    if (step > 1) whole++;
    else if (step < 0) broken++;
    at += Math.abs(step);
  }
  // In a one-byte encoding letters hardly ever make valid UTF-8 pairs.
  if (whole <= broken * 2) return null;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const places: number[] = [];
  const parts: string[] = [];
  let length = 0;
  let from = 0;
  for (let at = 0; at < bytes.length;) {
    const step = utf8Step(bytes, at);
    if (step < 0) {
      const text = decoder.decode(bytes.subarray(from, at));
      parts.push(text, "\ufffd");
      length += text.length;
      places.push(length);
      length += 1;
      from = at - step;
    }
    at += Math.abs(step);
  }
  parts.push(decoder.decode(bytes.subarray(from)));
  return { text: parts.join(""), places };
}

/** What an HTML or XML file says about its own encoding. */
function declaredEncoding(bytes: Uint8Array): EncodingId | null {
  const start = String.fromCharCode(...bytes.subarray(0, 2048));
  if (!/^\s*(?:<|\ufeff<)/.test(start) && !/<meta/i.test(start)) return null;
  const label = /(?:charset|encoding)\s*=\s*["']?\s*([a-z0-9_:.-]+)/i.exec(start)?.[1];
  if (!label) return null;
  try {
    const id = new TextDecoder(label).encoding;
    return ENCODINGS.find((row) => row.id === id)?.id ?? null;
  } catch {
    return null;
  }
}

const CYRILLIC: readonly EncodingId[] = ["windows-1251", "koi8-r", "ibm866", "x-mac-cyrillic", "iso-8859-5"];
// Share of each letter in Russian, in percent.
const LETTERS = new Map(Object.entries({
  о: 11, е: 8.5, а: 8, и: 7.4, н: 6.7, т: 6.3, с: 5.5, р: 4.7, в: 4.5, л: 4.4, к: 3.5, м: 3.2, д: 3, п: 2.8, у: 2.6, я: 2,
  ы: 1.9, ь: 1.7, г: 1.7, з: 1.7, б: 1.6, ч: 1.4, й: 1.2, х: 1, ж: 0.9, ш: 0.7, ю: 0.6, ц: 0.5, щ: 0.4, э: 0.3, ф: 0.3, ъ: 0.1, ё: 0.1,
  і: 1, ї: 0.5, є: 0.5, ў: 0.5, ґ: 0.1,
}));

/** How much a decoding of these bytes reads like Russian, Ukrainian or Belarusian, per character outside ASCII. */
function cyrillicScore(text: string): number {
  let score = 0;
  let count = 0;
  let previousLower = false;
  let previousLatin = false;
  for (const char of text) {
    if (char < "\x80") {
      // Latin and Cyrillic letters don't share a word: `Schдpers` is German in the wrong encoding.
      const latin = /[a-z]/i.test(char);
      if (latin && previousLower) score -= 8;
      previousLatin = latin;
      previousLower = false;
      continue;
    }
    count++;
    if (previousLatin && LETTERS.has(char.toLowerCase())) score -= 8;
    previousLatin = false;
    const lower = char.toLowerCase();
    const share = LETTERS.get(lower);
    if (share === undefined) {
      score -= /[«»—–…№“”„’\u00a0•·°§©]/u.test(char) ? 0 : 6;
      previousLower = false;
    } else {
      const isUpper = char !== lower;
      // A capital in the middle of a word gives a wrong encoding away.
      score += isUpper && previousLower ? -8 : isUpper ? share * 0.6 : share;
      previousLower = !isUpper;
    }
  }
  // A couple of characters are a sign or a stray accent, not a language.
  return count < 3 ? 0 : score / count;
}

const ASIAN: readonly EncodingId[] = ["shift_jis", "euc-kr", "big5", "gb18030"];

function guessEncoding(bytes: Uint8Array): EncodingId {
  // The start may be plain ASCII, so the sample is taken where other letters are.
  const from = Math.max(0, bytes.findIndex((byte) => byte >= 0x80) - 64);
  const sample = bytes.subarray(from, from + 65_536);
  let best: { id: EncodingId; score: number } = { id: "windows-1252", score: 2 };
  for (const id of CYRILLIC) {
    const score = cyrillicScore(new TextDecoder(id).decode(sample));
    if (score > best.score) best = { id, score };
  }
  if (best.id !== "windows-1252") return best.id;
  // Asian texts are long runs of high bytes; accented Latin letters stand alone among ASCII ones.
  let high = 0;
  let paired = 0;
  for (let at = 0; at < sample.length; at++) {
    if (sample[at]! < 0x80) continue;
    high++;
    if ((sample[at + 1] ?? 0) >= 0x80 || (sample[at - 1] ?? 0) >= 0x80) paired++;
  }
  if (paired > high * 0.8 && high > 8) {
    // A cut of the sample may split the last character.
    const whole = sample.length < 65_536 ? sample : sample.subarray(0, sample.lastIndexOf(0x0a) + 1 || sample.length);
    for (const id of ASIAN) {
      try {
        new TextDecoder(id, { fatal: true }).decode(whole);
        return id;
      } catch {
        // Not this one.
      }
    }
  }
  return "windows-1252";
}

/** Work out how to read bytes that aren't valid UTF-8. */
export function readOddText(bytes: Uint8Array): OddText {
  const utf16 = utf16Of(bytes.subarray(0, 8192));
  if (utf16) return { kind: "encoding", encoding: utf16.encoding, source: utf16.marked ? "mark" : "guess" };
  const damaged = readDamagedUtf8(bytes);
  if (damaged) return { kind: "damaged", ...damaged };
  const declared = declaredEncoding(bytes);
  if (declared) return { kind: "encoding", encoding: declared, source: "declared" };
  return { kind: "encoding", encoding: guessEncoding(bytes), source: "guess" };
}

export function decodeAs(bytes: Uint8Array, encoding: EncodingId): string {
  return new TextDecoder(encoding).decode(bytes);
}
