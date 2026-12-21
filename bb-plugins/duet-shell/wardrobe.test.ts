import { deepStrictEqual, equal, ok } from "node:assert/strict";
import test from "node:test";
import { paintFor, paints, readAppearance } from "./wardrobe.ts";

test("the number preference is independent of the mood, even in partial settings", () => {
  for (const mood of ["ink", "joy"]) {
    for (const numbers of [true, false]) {
      deepStrictEqual(readAppearance(JSON.stringify({ mood, numbers })), { mood, numbers });
    }
  }
  for (const broken of [null, "{", "null", '{"mood":"other","numbers":1}']) {
    deepStrictEqual(readAppearance(broken), { mood: "joy", numbers: true });
  }
  deepStrictEqual(readAppearance('{"numbers":false}'), { mood: "joy", numbers: false });
});

test("a missing or unknown hue has a neutral fallback, not another ticket's color", () => {
  for (const name of [null, "unknown", "constructor", "__proto__", "#123456"]) {
    equal(paintFor(name, "joy"), paintFor(null, "ink"));
    equal(paintFor(name, "joy").tab, "#525259");
  }
});

test("the same eleven keys have distinct pigments in both moods and readable active labels", () => {
  const keys = Object.keys(paints);
  equal(keys.length, 11);
  equal(paintFor("yellow", "joy").tab, "#fac62e");
  equal(paintFor("yellow", "ink").tab, "#231904");
  const luminance = (color: string) => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const mood of ["ink", "joy"] as const) {
    equal(new Set(keys.map(key => paintFor(key, mood).tab)).size, keys.length);
    for (const key of keys) {
      const { tab, text } = paintFor(key, mood);
      const [lo, hi] = [luminance(tab), luminance(text)].sort((a, b) => a - b);
      ok((hi + 0.05) / (lo + 0.05) >= 4.5, tab);
    }
  }
});
