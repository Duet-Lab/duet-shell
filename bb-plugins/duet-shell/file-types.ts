// What a file is, judged by its first bytes and its name.

/** Text up to this size is edited. A longer one is read in parts. */
export const MAX_EDITABLE_BYTES = 10 * 1024 * 1024;
/** How much of a longer text is shown at once. */
export const PART_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Enough of a file to recognize it. */
export const HEAD_BYTES = 8192;

export interface FileType {
  name: string;
  /** What the name of the type rests on. */
  how: "content" | "name" | "unknown";
  /** What the extension promises, when the content is something else. */
  promised?: string;
}

export type Media = "video" | "audio" | "pdf";

export type FileClass =
  | { as: "text" }
  | { as: "image"; mime: string }
  | { as: "media"; media: Media; mime: string }
  | { as: "other"; type: FileType };

interface Format {
  name: string;
  extensions: readonly string[];
  image?: string;
  media?: Media;
  mime?: string;
}

const FORMATS = {
  png: { name: "PNG image", extensions: ["png"], image: "image/png" },
  jpeg: { name: "JPEG image", extensions: ["jpg", "jpeg", "jfif"], image: "image/jpeg" },
  gif: { name: "GIF image", extensions: ["gif"], image: "image/gif" },
  webp: { name: "WebP image", extensions: ["webp"], image: "image/webp" },
  ico: { name: "Icon", extensions: ["ico"], image: "image/x-icon" },
  bmp: { name: "BMP image", extensions: ["bmp"], image: "image/bmp" },
  avif: { name: "AVIF image", extensions: ["avif"], image: "image/avif" },
  tiff: { name: "TIFF image", extensions: ["tif", "tiff"] },
  heic: { name: "HEIC photo", extensions: ["heic", "heif"] },
  psd: { name: "Photoshop document", extensions: ["psd", "psb"] },
  pdf: { name: "PDF document", extensions: ["pdf"], media: "pdf", mime: "application/pdf" },
  mp4: { name: "MP4 video", extensions: ["mp4", "m4v"], media: "video", mime: "video/mp4" },
  mov: { name: "QuickTime video", extensions: ["mov", "qt"], media: "video", mime: "video/quicktime" },
  webm: { name: "WebM video", extensions: ["webm"], media: "video", mime: "video/webm" },
  mkv: { name: "Matroska video", extensions: ["mkv"], media: "video", mime: "video/x-matroska" },
  avi: { name: "AVI video", extensions: ["avi"] },
  wmv: { name: "Windows Media file", extensions: ["wmv", "wma", "asf"] },
  mpeg: { name: "MPEG video", extensions: ["mpg", "mpeg", "vob"] },
  m4a: { name: "M4A audio", extensions: ["m4a", "m4b", "aac"], media: "audio", mime: "audio/mp4" },
  mp3: { name: "MP3 audio", extensions: ["mp3"], media: "audio", mime: "audio/mpeg" },
  wav: { name: "WAV audio", extensions: ["wav"], media: "audio", mime: "audio/wav" },
  flac: { name: "FLAC audio", extensions: ["flac"], media: "audio", mime: "audio/flac" },
  ogg: { name: "Ogg audio", extensions: ["ogg", "oga", "opus"], media: "audio", mime: "audio/ogg" },
  ogv: { name: "Ogg video", extensions: ["ogv"], media: "video", mime: "video/ogg" },
  aiff: { name: "AIFF audio", extensions: ["aif", "aiff"] },
  midi: { name: "MIDI file", extensions: ["mid", "midi"] },
  docx: { name: "Word document", extensions: ["docx", "docm", "dotx"] },
  xlsx: { name: "Excel workbook", extensions: ["xlsx", "xlsm", "xltx"] },
  pptx: { name: "PowerPoint presentation", extensions: ["pptx", "pptm", "ppsx"] },
  odf: { name: "OpenDocument file", extensions: ["odt", "ods", "odp"] },
  epub: { name: "EPUB book", extensions: ["epub"] },
  iwork: { name: "Apple iWork document", extensions: ["pages", "numbers", "key"] },
  jar: { name: "Java or Android package", extensions: ["jar", "war", "aar", "apk"] },
  zip: { name: "ZIP archive", extensions: ["zip"] },
  doc: { name: "Word 97–2003 document", extensions: ["doc", "dot"] },
  xls: { name: "Excel 97–2003 workbook", extensions: ["xls", "xlt"] },
  ppt: { name: "PowerPoint 97–2003 presentation", extensions: ["ppt", "pps"] },
  msg: { name: "Outlook message", extensions: ["msg"] },
  ole: { name: "Microsoft Office 97–2003 file", extensions: [] },
  gzip: { name: "GZIP archive", extensions: ["gz", "tgz"] },
  sevenZip: { name: "7-Zip archive", extensions: ["7z"] },
  rar: { name: "RAR archive", extensions: ["rar"] },
  bzip2: { name: "BZIP2 archive", extensions: ["bz2"] },
  xz: { name: "XZ archive", extensions: ["xz"] },
  zstd: { name: "Zstandard archive", extensions: ["zst"] },
  tar: { name: "TAR archive", extensions: ["tar"] },
  sqlite: { name: "SQLite database", extensions: ["sqlite", "sqlite3", "db", "db3"] },
  exe: { name: "Windows program", extensions: ["exe", "dll", "msi"] },
  macho: { name: "macOS program", extensions: ["dylib"] },
  elf: { name: "Linux program", extensions: ["so"] },
  javaClass: { name: "Compiled Java class", extensions: ["class"] },
  wasm: { name: "WebAssembly module", extensions: ["wasm"] },
  font: { name: "Font", extensions: ["ttf", "otf", "woff", "woff2", "ttc"] },
  plist: { name: "Binary property list", extensions: ["plist"] },
  dmg: { name: "macOS disk image", extensions: ["dmg"] },
  pyc: { name: "Compiled Python file", extensions: ["pyc"] },
} as const satisfies Record<string, Format>;

type FormatId = keyof typeof FORMATS;
const format = (id: FormatId): Format => FORMATS[id];

const BY_EXTENSION = new Map<string, FormatId>(
  (Object.keys(FORMATS) as FormatId[]).flatMap((id) => format(id).extensions.map((extension) => [extension, id] as const)),
);

/** Formats that live inside another: a Word document is a ZIP archive, so its extension tells it apart. */
const INSIDE: Partial<Record<FormatId, readonly FormatId[]>> = {
  zip: ["docx", "xlsx", "pptx", "odf", "epub", "iwork", "jar"],
  ole: ["doc", "xls", "ppt", "msg", "exe"],
  mp4: ["mov", "m4a"],
  mkv: ["webm"],
  ogg: ["ogv"],
};

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function startsWith(bytes: Uint8Array, signature: string | readonly number[], at = 0): boolean {
  if (bytes.length < at + signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    const expected = typeof signature === "string" ? signature.charCodeAt(i) : signature[i];
    if (bytes[at + i] !== expected) return false;
  }
  return true;
}

function signatureOf(head: Uint8Array): FormatId | null {
  const is = (signature: string | readonly number[], at = 0) => startsWith(head, signature, at);
  if (is([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (is([0xff, 0xd8, 0xff])) return "jpeg";
  if (is("GIF87a") || is("GIF89a")) return "gif";
  if (is("RIFF")) return is("WEBP", 8) ? "webp" : is("WAVE", 8) ? "wav" : is("AVI ", 8) ? "avi" : null;
  if (is("%PDF-")) return "pdf";
  if (is("ftyp", 4)) {
    const brand = String.fromCharCode(...head.slice(8, 12));
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return "heic";
    if (/^avi[fs]$/.test(brand)) return "avif";
    if (/^M4[AB] $/.test(brand)) return "m4a";
    return brand === "qt  " ? "mov" : "mp4";
  }
  if (is([0x1a, 0x45, 0xdf, 0xa3])) return "mkv";
  if (is("OggS")) return "ogg";
  if (is("fLaC")) return "flac";
  if (is("ID3") || (head[0] === 0xff && [0xfb, 0xf3, 0xf2, 0xfa].includes(head[1] ?? 0))) return "mp3";
  if (is("FORM") && (is("AIFF", 8) || is("AIFC", 8))) return "aiff";
  if (is("MThd")) return "midi";
  if (is([0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) return "wmv";
  if (is([0x00, 0x00, 0x01, 0xba]) || is([0x00, 0x00, 0x01, 0xb3])) return "mpeg";
  if (is("PK\x03\x04") || is("PK\x05\x06")) return "zip";
  if (is([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "ole";
  if (is([0x1f, 0x8b])) return "gzip";
  if (is([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "sevenZip";
  if (is("Rar!\x1a\x07")) return "rar";
  if (is("BZh")) return head.subarray(4, 10).every((byte, i) => byte === [0x31, 0x41, 0x59, 0x26, 0x53, 0x59][i]) && head.length > 9 ? "bzip2" : null;
  if (is([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return "xz";
  if (is([0x28, 0xb5, 0x2f, 0xfd])) return "zstd";
  if (is("ustar", 257)) return "tar";
  if (is("SQLite format 3\0")) return "sqlite";
  if (is("\x7fELF")) return "elf";
  if (is([0xcf, 0xfa, 0xed, 0xfe]) || is([0xce, 0xfa, 0xed, 0xfe])) return "macho";
  // A universal macOS program and a Java class start alike; the class has its version next.
  if (is([0xca, 0xfe, 0xba, 0xbe])) return (head[6] ?? 0) * 256 + (head[7] ?? 0) >= 45 ? "javaClass" : "macho";
  if (is("\0asm")) return "wasm";
  if (is("wOFF") || is("wOF2") || is("OTTO") || is("ttcf") || is([0x00, 0x01, 0x00, 0x00, 0x00])) return "font";
  if (is("bplist00")) return "plist";
  if (is("8BPS")) return "psd";
  if (is([0x49, 0x49, 0x2a, 0x00]) || is([0x4d, 0x4d, 0x00, 0x2a])) return "tiff";
  if (is([0x00, 0x00, 0x01, 0x00])) return "ico";
  // "MZ" and "BM" may also begin a text, so the zero bytes of a binary header have to follow.
  if (is("MZ") && head.subarray(0, 64).includes(0)) return "exe";
  if (is("BM") && is([0, 0, 0, 0], 6)) return "bmp";
  return null;
}

export type Utf16 = "utf-16le" | "utf-16be";

/** UTF-16 told by its mark or, without one, by the zero half of its Latin letters, spaces and line breaks. */
export function utf16Of(head: Uint8Array): { encoding: Utf16; marked: boolean } | null {
  if (startsWith(head, [0xff, 0xfe])) return { encoding: "utf-16le", marked: true };
  if (startsWith(head, [0xfe, 0xff])) return { encoding: "utf-16be", marked: true };
  const pairs = head.length >> 1;
  if (pairs < 4) return null;
  let first = 0;
  let second = 0;
  for (let at = 0; at < pairs * 2; at += 2) {
    if (head[at] === 0) first++;
    if (head[at + 1] === 0) second++;
  }
  if (second > pairs * 0.1 && first === 0) return { encoding: "utf-16le", marked: false };
  if (first > pairs * 0.1 && second === 0) return { encoding: "utf-16be", marked: false };
  return null;
}

/** Bytes that no text has: more than a few control characters, or zeros in what isn't UTF-8. */
export function looksBinary(head: Uint8Array): boolean {
  let control = 0;
  let zeros = 0;
  for (const byte of head) {
    if (byte === 0) zeros++;
    // Tab, line breaks, form feed and the escape of terminal colors do occur in texts.
    if ((byte < 0x20 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13 && byte !== 27) || byte === 0x7f) control++;
  }
  if (control + zeros > head.length * 0.05) return true;
  if (zeros === 0) return false;
  try {
    // `stream` forgives a character cut by the end of the head.
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    return false;
  } catch {
    return true;
  }
}

/** Decide what to do with a file from its first bytes (`HEAD_BYTES` of them, or all), its size and its name. */
export function classifyFile(head: Uint8Array, size: number, name: string): FileClass {
  const extension = extensionOf(name);
  const promised = BY_EXTENSION.get(extension);
  if (size === 0) {
    if (extension === "svg") return { as: "other", type: { name: "Empty file", how: "content", promised: "SVG image" } };
    return promised ? { as: "other", type: { name: "Empty file", how: "content", promised: format(promised).name } } : { as: "text" };
  }
  if (extension === "svg") return { as: "image", mime: "image/svg+xml" };
  let found = signatureOf(head);
  // What starts like an MP3 frame or a font can also be UTF-16 or a text.
  const utf16 = utf16Of(head);
  if (utf16 && (utf16.marked || found === null)) return { as: "text" };
  if (found && promised && INSIDE[found]?.includes(promised)) found = promised;
  if (found === null) {
    if (!looksBinary(head)) return { as: "text" };
    if (promised) {
      const { image, media, mime, name: typeName } = format(promised);
      if (image) return { as: "image", mime: image };
      // A player says when it can't play. The PDF viewer doesn't, so it only gets what is a PDF.
      if (media && mime && media !== "pdf") return { as: "media", media, mime };
      return { as: "other", type: { name: typeName, how: "name" } };
    }
    return { as: "other", type: { name: extension ? `Unknown type (.${extension})` : "Unknown type", how: "unknown" } };
  }
  const { image, media, mime, name: typeName } = format(found);
  if (image) return { as: "image", mime: image };
  if (media && mime) return { as: "media", media, mime };
  const mismatch = promised !== undefined && promised !== found && !(found === "gzip" && extension === "tgz");
  return { as: "other", type: { name: typeName, how: "content", ...(mismatch ? { promised: format(promised).name } : {}) } };
}
