import assert from "node:assert/strict";
import test from "node:test";
import { classifyFile } from "./file-types.ts";

const bytes = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap((part) => typeof part === "string" ? [...Buffer.from(part)] : part));
const kind = (head: Uint8Array, name: string) => classifyFile(head, head.length, name);
const zeros = (count: number) => Array<number>(count).fill(0);

test("text is text whatever its name is", () => {
  for (const name of ["Note.md", "script.gd", "data.unknown", "Makefile", "movie.ts", "picture.png"]) {
    assert.deepEqual(kind(bytes("hello\nмир\n"), name), { as: "text" });
  }
  assert.deepEqual(kind(bytes(""), "empty.md"), { as: "text" });
  assert.deepEqual(kind(bytes("BMW and MZ\n"), "cars.txt"), { as: "text" });
});

test("a log with colors, a text with a stray zero and UTF-16 are texts too", () => {
  assert.equal(kind(bytes("\x1b[31mred\x1b[0m\n"), "build.log").as, "text");
  assert.equal(kind(bytes("a long enough line of output ".repeat(5), [0], "мир"), "out.md").as, "text");
  assert.equal(kind(bytes([0xff, 0xfe], [0x3f, 0x04, 0x40, 0x04]), "a.txt").as, "text");
  assert.equal(kind(Uint8Array.from(Buffer.from("plain words", "utf16le")), "a.txt").as, "text");
});

test("a file goes by what is inside, not by what it is called", () => {
  assert.deepEqual(kind(bytes("PK\x03\x04", zeros(40)), "report.pdf"), {
    as: "other", type: { name: "ZIP archive", how: "content", promised: "PDF document" },
  });
  assert.deepEqual(kind(bytes([0x89], "PNG\r\n\x1a\n", zeros(20)), "photo.bin"), { as: "image", mime: "image/png" });
  assert.deepEqual(kind(bytes("%PDF-1.7\n"), "scan"), { as: "media", media: "pdf", mime: "application/pdf" });
});

test("formats that live in a container are told apart by the extension", () => {
  const zip = bytes("PK\x03\x04", zeros(40));
  assert.deepEqual(kind(zip, "letter.docx"), { as: "other", type: { name: "Word document", how: "content" } });
  const ole = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], zeros(40));
  assert.deepEqual(kind(ole, "letter.doc"), { as: "other", type: { name: "Word 97–2003 document", how: "content" } });
  const mp4 = bytes(zeros(4), "ftypisom", zeros(20));
  assert.deepEqual(kind(mp4, "clip.mp4"), { as: "media", media: "video", mime: "video/mp4" });
  assert.deepEqual(kind(mp4, "voice.m4a"), { as: "media", media: "audio", mime: "audio/mp4" });
});

test("says how sure it is", () => {
  const noise = bytes([1, 2, 0, 200, 3, 0, 255, 7], zeros(30));
  assert.deepEqual(kind(noise, "old.dmg"), { as: "other", type: { name: "macOS disk image", how: "name" } });
  assert.deepEqual(kind(noise, "scan.pdf"), { as: "other", type: { name: "PDF document", how: "name" } });
  assert.deepEqual(kind(noise, "thing.xyz"), { as: "other", type: { name: "Unknown type (.xyz)", how: "unknown" } });
  assert.deepEqual(kind(noise, "thing"), { as: "other", type: { name: "Unknown type", how: "unknown" } });
  assert.deepEqual(kind(bytes(""), "report.pdf"), { as: "other", type: { name: "Empty file", how: "content", promised: "PDF document" } });
});
