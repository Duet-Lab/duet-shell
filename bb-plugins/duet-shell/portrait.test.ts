import { deepStrictEqual, equal, throws } from "node:assert/strict";
import { test } from "node:test";
import { isPixelArt, nearestTones, paintCells, quantize, toneRamp } from "./portrait.ts";
import { paints } from "./wardrobe.ts";

test("toneRamp runs from the tab's light ground through its Joy color to its Ink color", () => {
  const ramp = toneRamp("blue", 5);
  equal(ramp.length, 5);
  deepStrictEqual(ramp[0], [0xf0, 0xf4, 0xf9]); // paints.blue.joy.sidebar
  deepStrictEqual(ramp[2], [0x31, 0x6a, 0xb8]); // paints.blue.joy.tab
  deepStrictEqual(ramp[4], [0x06, 0x08, 0x21]); // paints.blue.ink.tab
  equal(paints.blue.joy.tab, "#316ab8");
});

test("toneRamp gives sepia to a tab without a known hue", () => {
  deepStrictEqual(toneRamp(null), toneRamp("no-such-hue"));
  const [r, g, b] = toneRamp(null)[3];
  equal(r > g && g > b, true);
});

test("quantize stretches contrast: the darkest cell is ink and the lightest is paper", () => {
  const size = 4;
  const cells = Array.from({ length: size * size }, (_, i) => 0.3 + 0.2 * (i / (size * size - 1)));
  const out = quantize(cells, size, 6);
  equal(out[0], 5);
  equal(out[size * size - 1], 0);
});

test("quantize keeps a flat picture flat and refuses a wrong size", () => {
  deepStrictEqual(Array.from(quantize(new Array(9).fill(1), 3, 4)), new Array(9).fill(0));
  throws(() => quantize([1, 1, 1], 2), /Expected 4 cells/);
});

test("nearestTones keeps pixel art as drawn: six even grays are the six tones", () => {
  const grays = [255, 204, 153, 102, 51, 0].map(v => v / 255);
  deepStrictEqual(Array.from(nearestTones(grays)), [0, 1, 2, 3, 4, 5]);
  // Neither the contrast nor the neighbors change a cell.
  deepStrictEqual(Array.from(nearestTones([0.6, 0.6, 0.4])), [2, 2, 3]);
});

test("only a picture of exactly the circle's size is pixel art", () => {
  equal(isPixelArt(56, 56), true);
  equal(isPixelArt(256, 256), false);
  equal(isPixelArt(56, 64), false);
});

test("paintCells writes opaque pixels of the ramp", () => {
  const ramp = toneRamp("green", 2);
  const px = paintCells(Uint8Array.from([0, 1]), ramp);
  deepStrictEqual(Array.from(px), [...ramp[0], 255, ...ramp[1], 255]);
});
