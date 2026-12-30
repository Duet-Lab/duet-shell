import { dirname } from "node:path";
import { lockOf } from "./file-reader.ts";
import type { SaveAnswer } from "./document-session.ts";

/** What BB writes in one go. */
const MAX_SAVE_BYTES = 25 * 1024 * 1024;

export type WriteFile = (request: {
  path: string; rootPath: string; content: string; expectedSha256: string; createParents: false;
}) => Promise<{ outcome: "written"; sha256: string } | { outcome: "conflict"; currentSha256: string | null }>;

/**
 * Replace a text file, but only the version the editor has seen. BB compares it, writes a new file
 * beside the old one and renames it over: a reader never sees half of a document.
 */
export async function saveDocument(
  absolutePath: string, content: string, expectedSha256: string, write: WriteFile,
): Promise<SaveAnswer> {
  const lock = await lockOf(absolutePath);
  if (lock === "duet") throw new Error("Duet keeps its own state in this file, so it can't be edited here.");
  if (lock === "protected") throw new Error("The system doesn't allow writing to this file or its folder.");
  if (Buffer.byteLength(content) > MAX_SAVE_BYTES) throw new Error("The text is larger than 25 MB, more than BB can write.");
  // Half of a character pair would be written as a replacement character.
  if (Buffer.from(content).toString() !== content) throw new Error("The text has a broken character that UTF-8 can't hold.");
  const answer = await write({
    path: absolutePath,
    // The path is already real, so its folder isn't a symlink, which BB would refuse. A link put in
    // the file's place meanwhile can't lead the save out of this folder.
    rootPath: dirname(absolutePath),
    content,
    expectedSha256,
    createParents: false,
  });
  if (answer.outcome === "written") return { outcome: "written", sha256: answer.sha256 };
  return { outcome: answer.currentSha256 === null ? "gone" : "conflict" };
}
