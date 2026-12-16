// WCAG contrast of every theme × mode (tokens from src/core/theme.ts, the source of src/theme.generated.css),
// and colour-vision-deficiency separation of the High Contrast base colours.
import { describe, expect, it } from "vitest";
import { THEMES, TOKENS, type Mode, type ThemeTokens } from "@/core/theme";

/** sRGB channel 0-255 → linear. */
const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not an opaque #rrggbb colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)) as [number, number, number];
}
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map(lin) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (x: string, y: string) => {
  const [a, b] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (a! + 0.05) / (b! + 0.05);
};

type K = keyof ThemeTokens;
/** [text, background, minimum ratio, what it is]. 4.5:1 for text, 3:1 for large text and graphics. */
const PAIRS: [K, K, number, string][] = [
  ["foreground", "background", 4.5, "body text on the page"],
  ["foreground", "card", 4.5, "body text on cards"],
  ["popoverForeground", "popover", 4.5, "tooltip text"],
  ["foreground", "muted", 4.5, "text on muted panels"],
  ["mutedForeground", "background", 4.5, "muted text on the page"],
  ["mutedForeground", "card", 4.5, "muted text on cards"],
  ["mutedForeground", "muted", 4.5, "muted text on muted panels"],
  ["primaryForeground", "primary", 4.5, "button text"],
  ["primary", "card", 4.5, "accent-coloured text and links on cards"],
  ["primary", "background", 4.5, "accent-coloured text and links on the page"],
  ["secondaryForeground", "secondary", 4.5, "text on secondary panels"],
  ["accentForeground", "accent", 4.5, "text on accent panels"],
  ["destructive", "card", 4.5, "error text"],
  ["warn", "card", 4.5, "warning text"],
  ["ok", "card", 4.5, "‘ok’ text"],
  ["bad", "card", 4.5, "‘below the limit’ text"],
  ["element", "card", 4.5, "mPing element bases"],
  ["num", "card", 4.5, "step and read numbers"],
  ["tsdForeground", "tsd", 4.5, "TSD flag text"],
  ["foreground", "tsd", 4.5, "alignment bases on the TSD highlight"],
  ["foreground", "mismatch", 4.5, "bases on a mismatch"],
  ["foreground", "ins", 4.5, "bases on an insertion"],
  ["foreground", "del", 4.5, "bases on a deletion"],
  ["tsdEdge", "card", 3, "the amber site line in the genome browser"],
  ["ring", "background", 3, "focus ring on the page"],
  ["ring", "card", 3, "focus ring on cards"],
  ["baseA", "chromSurface", 4.5, "A glyphs on the chromatogram"],
  ["baseC", "chromSurface", 4.5, "C glyphs on the chromatogram"],
  ["baseG", "chromSurface", 4.5, "G glyphs on the chromatogram"],
  ["baseT", "chromSurface", 4.5, "T glyphs on the chromatogram"],
  ["baseA", "card", 4.5, "A in the legend"],
  ["baseC", "card", 4.5, "C in the legend"],
  ["baseG", "card", 4.5, "G in the legend"],
  ["baseT", "card", 4.5, "T in the legend"],
  ["chromMuted", "chromSurface", 4.5, "unknown bases and position numbers on the chromatogram"],
  ["chromQual", "chromSurface", 3, "quality bars"],
  ["chromHandle", "chromSurface", 3, "trim handles"],
];

const COMBOS = THEMES.flatMap((t) => (["light", "dark"] as Mode[]).map((m) => [t.id, m] as const));

describe("theme contrast", () => {
  it("luminance helper matches known colours", () => {
    expect(luminance("#ffffff")).toBeCloseTo(1, 6);
    expect(luminance("#000000")).toBeCloseTo(0, 6);
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 6);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  describe.each(COMBOS)("%s / %s", (theme, mode) => {
    const k = TOKENS[theme][mode];
    it.each(PAIRS)("%s on %s ≥ %d:1 (%s)", (fg, bg, min) => {
      expect(contrast(k[fg], k[bg])).toBeGreaterThanOrEqual(min);
    });
    it("light mode is light and dark mode is dark", () => {
      if (mode === "light") expect(luminance(k.background)).toBeGreaterThan(0.6);
      else expect(luminance(k.background)).toBeLessThan(0.05);
    });
  });

  it("High Contrast keeps body text at AAA (≥ 7:1)", () => {
    for (const m of ["light", "dark"] as const) {
      const k = TOKENS.contrast[m];
      expect(contrast(k.foreground, k.background)).toBeGreaterThanOrEqual(7);
      expect(contrast(k.mutedForeground, k.background)).toBeGreaterThanOrEqual(7);
      expect(contrast(k.primaryForeground, k.primary)).toBeGreaterThanOrEqual(7);
      expect(contrast(k.border, k.background)).toBeGreaterThanOrEqual(3);
    }
  });
});

// Machado, Oliveira & Fernandes (2009) full-severity simulation matrices (linear RGB).
const CVD: Record<string, number[][]> = {
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
/** OKLab of a linear-RGB triple. */
function oklab([r, g, b]: number[]): [number, number, number] {
  const c = (x: number) => Math.cbrt(Math.max(0, x));
  const l = c(0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!);
  const m = c(0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!);
  const s = c(0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function seen(hex: string, matrix?: number[][]): [number, number, number] {
  const v = rgb(hex).map(lin);
  return oklab(matrix ? matrix.map((row) => row.reduce((acc, x, i) => acc + x * v[i]!, 0)) : v);
}
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
/** Smallest OKLab distance between any two of A, C, G, T as seen with `matrix`. */
function minSeparation(k: ThemeTokens, matrix?: number[][]): number {
  const cols = [k.baseA, k.baseC, k.baseG, k.baseT].map((c) => seen(c, matrix));
  let min = Infinity;
  for (let i = 0; i < cols.length; i++) for (let j = i + 1; j < cols.length; j++) min = Math.min(min, dist(cols[i]!, cols[j]!));
  return min;
}

describe("colour-blind-safe bases (High Contrast)", () => {
  it.each(["light", "dark"] as const)("A, C, G and T stay distinct under protanopia, deuteranopia and tritanopia (%s)", (mode) => {
    for (const [name, mx] of Object.entries(CVD)) {
      expect(minSeparation(TOKENS.contrast[mode], mx), name).toBeGreaterThan(0.1);
    }
  });
  it("the check has teeth: the default red/green palette does not pass it for deuteranopia", () => {
    expect(minSeparation(TOKENS.notebook.light, CVD.deuteranopia)).toBeLessThan(0.1);
  });
});
