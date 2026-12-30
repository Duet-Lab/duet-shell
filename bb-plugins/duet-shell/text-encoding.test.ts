import assert from "node:assert/strict";
import test from "node:test";
import { decodeAs, decodeUtf8, decodeUtf8Part, type EncodingId, readOddText } from "./text-encoding.ts";
import { closeText, openText } from "./text-format.ts";

/** Encode with a one-byte encoding by looking its decoder up backwards. */
function encode(text: string, encoding: EncodingId): Uint8Array {
  const table = new Map<string, number>();
  for (let byte = 255; byte >= 0; byte--) table.set(new TextDecoder(encoding).decode(Uint8Array.of(byte)), byte);
  return Uint8Array.from([...text].map((char) => table.get(char) ?? assert.fail(`${char} isn't in ${encoding}`)));
}

test("recognizes Cyrillic encodings by their letters", () => {
  const text = "Глава третья\r\nПоезд пришёл в сумерках, и никто его не встретил. // comment\r\n";
  for (const encoding of ["windows-1251", "koi8-r", "ibm866", "iso-8859-5"] as const) {
    const bytes = encode(text, encoding);
    assert.equal(decodeUtf8(bytes), null);
    assert.deepEqual(readOddText(bytes), { kind: "encoding", encoding, source: "guess" });
    assert.equal(decodeAs(bytes, encoding), text);
  }
});

test("takes accented Latin letters for a Western text, not for Cyrillic", () => {
  assert.deepEqual(readOddText(encode("Die Ärzte: für Schäfer, größer als überall, naïve café", "windows-1252")),
    { kind: "encoding", encoding: "windows-1252", source: "guess" });
  assert.deepEqual(readOddText(encode("Copyright © 2009", "windows-1252")), { kind: "encoding", encoding: "windows-1252", source: "guess" });
});

test("believes a mark and what an HTML file says about itself", () => {
  const html = "<html><head><meta charset=\"windows-1251\"></head>Да</html>";
  assert.deepEqual(readOddText(encode(html, "windows-1251")), { kind: "encoding", encoding: "windows-1251", source: "declared" });
  const marked = Uint8Array.from([0xff, 0xfe, ...Buffer.from("Да", "utf16le")]);
  assert.deepEqual(readOddText(marked), { kind: "encoding", encoding: "utf-16le", source: "mark" });
  assert.equal(decodeAs(marked, "utf-16le"), "Да");
});

test("tells damaged UTF-8 from another encoding and points at the places", () => {
  const good = Buffer.from("Поезд пришёл ");
  const bytes = Uint8Array.from([...good, 0xd0, ...good, 0xff, 0xfe, ...good]);
  const odd = readOddText(bytes);
  assert.ok(odd.kind === "damaged");
  assert.equal(odd.text, new TextDecoder().decode(bytes));
  assert.deepEqual(odd.places.map((at) => odd.text[at]), ["\ufffd", "\ufffd", "\ufffd"]);
});

test("a part of a text may be cut in the middle of a character", () => {
  const bytes = Uint8Array.from(Buffer.from("Да нет"));
  assert.equal(decodeUtf8Part(bytes.subarray(1, bytes.length - 1)), "а не");
  assert.equal(decodeUtf8Part(Uint8Array.from([0x41, 0xff, 0x41])), null);
});

test("a text goes back to its bytes whatever its line breaks are", () => {
  const breaks = ["\n", "\r\n", "\r", "a", "", "\ufeff", "б\u2028"];
  let seed = 7;
  const next = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
  for (let round = 0; round < 5_000; round++) {
    const content = Array.from({ length: next(14) }, () => breaks[next(breaks.length)]).join("");
    const { format, lines, odd } = openText(content);
    assert.ok(lines.every((line) => !/[\r\n]/.test(line)));
    assert.equal(closeText(format, lines, odd), content);
  }
});
