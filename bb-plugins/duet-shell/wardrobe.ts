export type Mood = "ink" | "joy";

export interface Appearance {
  mood: Mood;
  numbers: boolean;
}

export function readAppearance(raw: string | null): Appearance {
  // Appearance belongs to the client, not to any of the shared tickets.
  let value: Partial<Appearance> | null = null;
  try {
    if (raw) value = JSON.parse(raw);
  } catch {
    // A malformed preference must not break the tab strip.
  }
  return { mood: value?.mood === "ink" ? "ink" : "joy", numbers: value?.numbers !== false };
}

export interface Paint {
  tab: string;
  text: string;
  ground: string;
  header: string;
  sidebar: string;
  selected: string;
}

function paint(tab: string, text: string, ground: string, header: string, sidebar: string, selected: string): Paint {
  return { tab, text, ground, header, sidebar, selected };
}

// The server owns the hue name. Each client chooses how to render it.
// For each tab, the neutral swatches use its hue and OKLCH lightness of
// 93%, 92.5%, 96.5% and 90.5% respectively. Keep the Joy tab colors in sync
// with the server's reference for distance calculations (services/tabs/colors.py).
export const paints: Readonly<Record<string, Record<Mood, Paint>>> = {
  red: {
    ink: paint("#210508", "#ffffff", "#efe5e5", "#eee3e3", "#f7f2f2", "#e9dcdc"),
    joy: paint("#8d232c", "#ffffff", "#efe5e5", "#eee3e3", "#f7f2f2", "#e9dcdb"),
  },
  orange: {
    ink: paint("#261005", "#ffffff", "#f0e5e0", "#f0e3dd", "#f8f2ef", "#ecdcd4"),
    joy: paint("#ca6e30", "#191922", "#f1e5df", "#f0e3dc", "#f8f2ef", "#ecdcd3"),
  },
  yellow: {
    ink: paint("#231904", "#ffffff", "#f0e6d9", "#f0e4d6", "#f8f3ec", "#ecddca"),
    joy: paint("#fac62e", "#191922", "#f0e6d9", "#efe5d5", "#f7f3ec", "#ebdeca"),
  },
  green: {
    ink: paint("#02170c", "#ffffff", "#e1eae5", "#dfe9e3", "#f0f5f2", "#d6e3db"),
    joy: paint("#22814b", "#ffffff", "#e2eae4", "#e0e9e2", "#f0f5f1", "#d7e3da"),
  },
  teal: {
    ink: paint("#00151b", "#ffffff", "#dfeaee", "#dce9ed", "#eff5f6", "#d2e3e8"),
    joy: paint("#105458", "#ffffff", "#dfeaeb", "#dce9ea", "#eff5f5", "#d3e3e4"),
  },
  blue: {
    ink: paint("#060821", "#ffffff", "#e4e7f5", "#e1e6f5", "#f1f3fa", "#dadff3"),
    joy: paint("#316ab8", "#ffffff", "#e1e9f3", "#dfe7f3", "#f0f4f9", "#d6e1f0"),
  },
  purple: {
    ink: paint("#170520", "#ffffff", "#ece5f1", "#ebe3f0", "#f6f2f8", "#e6dbec"),
    joy: paint("#502572", "#ffffff", "#ebe5f2", "#eae3f2", "#f5f2f9", "#e4dbef"),
  },
  pink: {
    ink: paint("#23061a", "#ffffff", "#eee5ea", "#ede3e9", "#f6f2f4", "#e8dbe3"),
    joy: paint("#b2447b", "#ffffff", "#eee5e8", "#ede3e7", "#f7f2f4", "#e9dce1"),
  },
  // Reserve colors.
  lilac: {
    ink: paint("#23162e", "#ffffff", "#ebe5f2", "#eae3f2", "#f5f2f9", "#e5dbee"),
    joy: paint("#b397db", "#191922", "#eae5f4", "#e9e3f3", "#f5f2f9", "#e3dbf0"),
  },
  navy: {
    ink: paint("#020318", "#ffffff", "#e3e7f5", "#e1e6f5", "#f1f3fa", "#d9dff2"),
    joy: paint("#0c1371", "#ffffff", "#e2e8f5", "#e0e6f4", "#f1f3fa", "#d8e0f2"),
  },
  forest: {
    ink: paint("#001005", "#ffffff", "#e2eae4", "#dfe9e2", "#f0f5f2", "#d7e3da"),
    joy: paint("#003c0d", "#ffffff", "#e3eae3", "#e1e9e1", "#f1f5f1", "#d9e3d9"),
  },
};

// The home tab is not a ticket and never consumes a palette entry. Apply
// the same matte-light recipe to the neutral swatch from the prototype.
export const classicPaint = {
  ...paint("#5d5d5d", "#ffffff", "#f0e7d8", "#efe5d5", "#f7f3ec", "#ebdec9"),
  rail: "#ede3d3",
  current: "#e4d3a8",
};

const neutral = paint("#525259", "#ffffff", "#e7e7ea", "#e5e5e8", "#f4f4f6", "#e0e0e4");

export function paintFor(key: string | null, mood: Mood): Paint {
  return key && Object.hasOwn(paints, key) ? paints[key][mood] : neutral;
}
