import assert from "node:assert/strict";
import test from "node:test";
import { formatByteSize, noticeFor, type Trouble } from "./file-notice.ts";

const file = { address: "@ABC001/old/Chapter.doc", absolutePath: "/lab/old/Chapter.doc", size: 188_416 };
const troubles: Trouble[] = [
  { kind: "format", type: { name: "Word 97–2003 document", how: "content" } },
  { kind: "format", type: { name: "ZIP archive", how: "content", promised: "PDF document" } },
  { kind: "format", type: { name: "Unknown type (.xyz)", how: "unknown" } },
  { kind: "image-too-large" },
  { kind: "unplayable", what: "video" },
  { kind: "unplayable", what: "image" },
  { kind: "unplayable", what: "pdf" },
  { kind: "encoding", encoding: "windows-1251", source: "guess" },
  { kind: "encoding", encoding: "koi8-r", source: "chosen" },
  { kind: "damaged", places: 3 },
  { kind: "long", from: 0, to: 2_097_152 },
  { kind: "locked", lock: "protected" },
  { kind: "locked", lock: "duet" },
];

test("every explanation says where the file is, what it is, why and what to do, and protects it from the agent", () => {
  for (const trouble of troubles) {
    const notice = noticeFor(file, trouble);
    for (const part of [notice.title, notice.short, notice.type, notice.how, notice.why, notice.advice]) assert.ok(part.length > 3, JSON.stringify(trouble));
    assert.ok(notice.forAgent.includes("`@ABC001/old/Chapter.doc`"));
    assert.ok(notice.forAgent.includes("/lab/old/Chapter.doc"));
    assert.ok(notice.forAgent.includes("Don't change the file itself without my consent."));
  }
});

test("a wrong extension is named first, and a guess is called a guess", () => {
  assert.match(noticeFor(file, troubles[1]!).why, /^The extension says PDF document, but inside it is something else: ZIP archive\./);
  assert.match(noticeFor(file, troubles[7]!).short, /^looks like Windows-1251/);
  assert.match(noticeFor(file, troubles[8]!).forAgent, /is, by the look of the letters, KOI8-R/);
});

test("the advice fits what the file is", () => {
  const advice = (trouble: Trouble) => noticeFor(file, trouble).forAgent;
  assert.match(advice({ kind: "unplayable", what: "image" }), /PNG copy/);
  assert.doesNotMatch(advice({ kind: "unplayable", what: "pdf" }), /MP4|MP3/);
  assert.match(advice({ kind: "format", type: { name: "Photoshop document", how: "content" } }), /PNG copy/);
  assert.match(advice({ kind: "format", type: { name: "Word document", how: "content" } }), /Markdown/);
});

test("sizes read short", () => {
  assert.deepEqual([12, 1_333, 2_097_152, 9_437_273, 50_331_685].map(formatByteSize), ["12 B", "1.3 KB", "2 MB", "9 MB", "48 MB"]);
});
