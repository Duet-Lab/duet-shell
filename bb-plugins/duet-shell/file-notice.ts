import { encodingName, type EncodingId, type EncodingSource } from "./text-encoding.ts";
import { MAX_EDITABLE_BYTES, MAX_IMAGE_BYTES, type FileType } from "./file-types.ts";
import type { Lock } from "./file-reader.ts";

// Why a file isn't edited or shown, in words for a person, and the same in words to paste to an agent.

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 2 : 0).replace(/\.00$/, "")} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface NoticeFile {
  /** The one alpha path of the file. */
  address: string;
  absolutePath: string;
  size: number;
}

export type Trouble =
  /** Nothing to show. */
  | { kind: "format"; type: FileType }
  | { kind: "image-too-large" }
  | { kind: "unplayable"; what: "video" | "audio" | "pdf" | "image" }
  /** The text is on screen, but can't be edited. */
  | { kind: "encoding"; encoding: EncodingId; source: EncodingSource | "chosen" }
  | { kind: "damaged"; places: number }
  | { kind: "long"; from: number; to: number; encoding?: EncodingId }
  | { kind: "locked"; lock: Lock | "bytes" };

export interface Notice {
  title: string;
  /** For the line above a text that is only read. */
  short: string;
  type: string;
  /** What the type rests on. */
  how: string;
  why: string;
  advice: string;
  /** Everything an agent needs to take over, with the request at the end. */
  forAgent: string;
}

const HOW: Record<FileType["how"], string> = {
  content: "Recognized by its content",
  name: "Judged by its extension only",
  unknown: "Neither its content nor its extension is familiar",
};

function describe(file: NoticeFile, trouble: Trouble): Omit<Notice, "forAgent"> & { request: string } {
  const text = { type: "Text", how: HOW.content };
  switch (trouble.kind) {
    case "format": {
      const { type } = trouble;
      const mismatch = type.promised
        ? `The extension says ${type.promised}, but inside it is something else: ${type.name}. `
        : "";
      if (file.size === 0) {
        return {
          title: "This file is empty", short: "Empty file", type: type.promised ?? type.name, how: HOW.name,
          why: "It has no bytes at all. A download or an export may have been cut short.",
          advice: "Ask an agent where the file comes from and whether there is a whole copy.",
          request: "Find out where this file comes from and whether there is a whole copy of it.",
        };
      }
      const advice = /archive|package|disk image/i.test(type.name)
        ? ["Ask an agent to list what is inside, without unpacking it over your files.", "List what is inside, without unpacking it next to my files."]
        : /program|compiled|module/i.test(type.name)
          ? ["It is meant for a computer, not for reading. Ask an agent what it belongs to.", "Tell me what this file belongs to and whether I need it. Don't run it."]
          : /database/i.test(type.name)
            ? ["Ask an agent to show its tables, or to export the part you need.", "Show me what tables it has, and offer to export what I need."]
            : /image|photo|icon/i.test(type.name)
              ? ["Ask an agent to make a PNG copy beside it. The original stays as it is.", "Make a PNG copy beside it."]
            : /document|workbook|presentation|book|Office|message/i.test(type.name)
              ? ["Ask an agent to extract the text to a Markdown file beside it. The original stays as it is.",
                "Extract its text to a Markdown file beside it, and tell me what the conversion loses."]
                : /video|audio|media|midi/i.test(type.name)
                  ? ["Ask an agent to make a copy in MP4 or MP3 beside it. The original stays as it is.",
                    "Make a copy beside it that a browser can play: MP4 for video, MP3 for sound."]
                  : ["Ask an agent to find out what it is and which program opens it.", "Find out what this file is and how I can read it."];
      return {
        title: "This file can't be opened here", short: "Not a text", type: type.name, how: HOW[type.how],
        why: `${mismatch}It isn't text, and there is no viewer for it here.`,
        advice: advice[0]!, request: advice[1]!,
      };
    }
    case "image-too-large":
      return {
        title: "This image is too large to show", short: "Too large", type: "Image", how: HOW.content,
        why: `It takes ${formatByteSize(file.size)}; images are shown up to ${formatByteSize(MAX_IMAGE_BYTES)}.`,
        advice: "Ask an agent to make a smaller copy beside it. The original stays as it is.",
        request: "Make a smaller copy beside it that is easy to look at.",
      };
    case "unplayable":
      if (trouble.what === "image" || trouble.what === "pdf") {
        const image = trouble.what === "image";
        return {
          title: image ? "The browser can't show this image" : "The browser can't show this PDF", short: "Can't be shown",
          type: image ? "Image" : "PDF document", how: HOW.name,
          why: image ? "The file is damaged, or it is of a kind this browser doesn't know." : "The file is damaged, or this browser has no viewer for PDF.",
          advice: image ? "Ask an agent to check it and to make a PNG copy beside it. The original stays as it is."
            : "Ask an agent to check it, or to extract its text to a Markdown file beside it.",
          request: image ? "Check whether this image is whole, and make a PNG copy beside it if you can read it."
            : "Check whether this PDF is whole, and extract its text to a Markdown file beside it.",
        };
      }
      return {
        title: "The browser can't play this file", short: "Can't be played", type: trouble.what === "video" ? "Video" : "Sound", how: HOW.content,
        why: "Its container is familiar, but the browser has no decoder for what is inside, or the file is damaged.",
        advice: "Ask an agent to make a copy in MP4 or MP3 beside it. The original stays as it is.",
        request: "Find out why a browser can't play it, and make a copy beside it that one can: MP4 (H.264, AAC) for video, MP3 for sound.",
      };
    case "encoding": {
      const name = encodingName(trouble.encoding);
      const known = trouble.source === "mark" || trouble.source === "declared";
      return {
        ...text, title: "This text is in another encoding", short: known ? name : `looks like ${name}`, type: `Text in ${name}`,
        how: {
          mark: "The file starts with a mark of this encoding",
          declared: "The file names this encoding itself",
          guess: "Guessed by its letters. If they read wrong, choose another one",
          chosen: "You chose this encoding",
        }[trouble.source],
        why: "Files are saved here in UTF-8 only. Saving this one would change how other programs read it.",
        advice: "Ask an agent to make a UTF-8 copy and compare it with the original.",
        request: `The encoding ${known ? "is" : trouble.source === "chosen" ? "is, by the look of the letters," : "looks like"} ${name}. ` +
          "Make a UTF-8 copy beside it, check that no character is lost, and tell me what still needs the original.",
      };
    }
    case "damaged":
      return {
        ...text, title: "This text is damaged",
        short: trouble.places === 1 ? "1 damaged place" : `${trouble.places} damaged places`,
        why: `It is UTF-8, but ${trouble.places === 1 ? "in one place" : `in ${trouble.places} places`} its bytes make no character. ` +
          "Saving would lose those bytes for good.",
        advice: "Ask an agent to find the places, suggest what was there, and make a repaired copy.",
        request: "Find the bytes that aren't valid UTF-8, suggest what was there from the text around them, and offer a repaired copy.",
      };
    case "long": {
      const part = trouble.from === 0 ? `the first ${formatByteSize(trouble.to)}` : `the last ${formatByteSize(trouble.to - trouble.from)}`;
      return {
        ...text, title: "This text is too long to edit here", short: `${formatByteSize(file.size)}, showing ${part}`,
        type: trouble.encoding ? `Text in ${encodingName(trouble.encoding)}` : text.type,
        why: `It takes ${formatByteSize(file.size)}; texts are edited up to ${formatByteSize(MAX_EDITABLE_BYTES)}. Only ${part} is on screen.`,
        advice: "Ask an agent to find the place you need, or to split the file.",
        request: "Help me find what I need in it without printing the whole file. I'm looking for: ",
      };
    }
    case "locked":
      return {
        ...text, title: "This text can't be edited here", short: {
          protected: "protected by the system", duet: "Duet keeps this file", bytes: "can't be kept exactly",
        }[trouble.lock],
        why: {
          protected: "The system doesn't allow writing to this file or to its folder.",
          duet: "Duet writes its own state here. An edit would change tabs and searches behind its back.",
          bytes: "The editor can't give the bytes of this file back exactly, so it doesn't touch them.",
        }[trouble.lock],
        advice: trouble.lock === "duet" ? "Change the tabs and searches themselves, and the file will follow."
          : "Ask an agent to check why, and what would be safe to change.",
        request: trouble.lock === "duet" ? "Explain what Duet keeps in this file and how to change it the proper way."
          : "Check why this file can't be written and what would be safe to change. Don't change permissions without asking me.",
      };
  }
}

export function noticeFor(file: NoticeFile, trouble: Trouble): Notice {
  const { request, ...notice } = describe(file, trouble);
  return {
    ...notice,
    forAgent: [
      `File: \`${file.address}\``,
      `Path: ${file.absolutePath}`,
      `Type: ${notice.type}, ${formatByteSize(file.size)} (${notice.how.charAt(0).toLowerCase()}${notice.how.slice(1)})`,
      `Duet Shell ${["format", "image-too-large", "unplayable"].includes(trouble.kind) ? "can't open it" : "shows it but can't edit it"}: ${notice.why}`,
      "",
      // An unfinished request comes last, so that the person goes on typing right there.
      ...(request.endsWith(" ") ? ["Don't change the file itself without my consent.", request] : [`${request} Don't change the file itself without my consent.`]),
    ].join("\n"),
  };
}
