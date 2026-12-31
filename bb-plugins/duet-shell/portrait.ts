import { classicPaint, paints } from "./wardrobe.ts";

/**
 * Every portrait is a circle PORTRAIT_SIZE CSS pixels wide in PORTRAIT_TONES
 * steps of the tab's hue. A photo, a drawing and an emoji are reduced to
 * PORTRAIT_GRID × PORTRAIT_GRID cells, so a new agent fits the shelf the moment
 * it has a picture or just an icon. Pixel art of exactly PORTRAIT_SIZE ×
 * PORTRAIT_SIZE pixels is already drawn for the circle: each of its pixels
 * stays a cell.
 */
export const PORTRAIT_SIZE = 56;
export const PORTRAIT_GRID = 28;
export const PORTRAIT_TONES = 6;

export const isPixelArt = (width: number, height: number): boolean =>
  width === PORTRAIT_SIZE && height === PORTRAIT_SIZE;

type Rgb = readonly [number, number, number];

const rgb = (hex: string): Rgb =>
  [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;

const mix = (a: Rgb, b: Rgb, t: number): Rgb =>
  [0, 1, 2].map(i => Math.round(a[i] + (b[i] - a[i]) * t)) as unknown as Rgb;

/**
 * The tones of a tab's hue from paper to ink: its light ground, its Joy color
 * in the middle and its Ink color at the dark end. A tab without a hue gets sepia.
 */
export function toneRamp(color: string | null, tones = PORTRAIT_TONES): Rgb[] {
  const paint = color && Object.hasOwn(paints, color) ? paints[color] : null;
  const light = rgb(paint ? paint.joy.sidebar : classicPaint.sidebar);
  const mid = rgb(paint ? paint.joy.tab : "#a5804c");
  const dark = rgb(paint ? paint.ink.tab : "#241a0c");
  return Array.from({ length: tones }, (_, i) => {
    const t = i / (tones - 1);
    return t <= 0.5 ? mix(light, mid, t * 2) : mix(mid, dark, (t - 0.5) * 2);
  });
}

/**
 * Turn the brightness of a square picture (0 black … 1 white, row by row)
 * into tone indices (0 paper … tones-1 ink): stretch the contrast, then
 * spread the rounding error to the neighbors (Floyd–Steinberg) so that
 * a few tones still carry a face.
 */
export function quantize(brightness: ArrayLike<number>, size: number, tones = PORTRAIT_TONES): Uint8Array {
  const n = size * size;
  if (brightness.length !== n) throw new Error(`Expected ${n} cells, got ${brightness.length}.`);
  const sorted = Array.from(brightness).sort((a, b) => a - b);
  const low = sorted[Math.floor(n * 0.02)];
  const high = sorted[Math.min(n - 1, Math.ceil(n * 0.98))];
  // A flat picture has no contrast to stretch: keep its own brightness.
  const [from, span] = high - low > 1e-3 ? [low, high - low] : [0, 1];
  const dark = Float32Array.from(brightness, v => 1 - Math.min(1, Math.max(0, (v - from) / span)));
  const out = new Uint8Array(n);
  const steps = tones - 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const q = Math.min(steps, Math.max(0, Math.round(dark[i] * steps)));
      out[i] = q;
      const error = dark[i] - q / steps;
      if (x + 1 < size) dark[i + 1] += error * 7 / 16;
      if (y + 1 < size) {
        if (x > 0) dark[i + size - 1] += error * 3 / 16;
        dark[i + size] += error * 5 / 16;
        if (x + 1 < size) dark[i + size + 1] += error / 16;
      }
    }
  }
  return out;
}

/**
 * The tone nearest to each cell's brightness, for pixel art. Its author placed
 * every pixel, so the contrast isn't stretched and no error is spread.
 */
export function nearestTones(brightness: ArrayLike<number>, tones = PORTRAIT_TONES): Uint8Array {
  return Uint8Array.from(brightness, v => Math.round((1 - Math.min(1, Math.max(0, v))) * (tones - 1)));
}

/** RGBA pixels of the tone indices in the given ramp, ready for `ImageData`. */
export function paintCells(cells: Uint8Array, ramp: readonly Rgb[]): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(cells.length * 4);
  cells.forEach((tone, i) => {
    const [r, g, b] = ramp[tone];
    out.set([r, g, b, 255], i * 4);
  });
  return out;
}
