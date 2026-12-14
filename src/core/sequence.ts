import type { Base, Trace } from "./abif";

const COMP: Record<string, string> = {
  A: "T", C: "G", G: "C", T: "A", R: "Y", Y: "R", S: "S", W: "W", K: "M", M: "K",
  B: "V", V: "B", D: "H", H: "D", N: "N", "-": "-",
};
const complement = (c: string) => COMP[c.toUpperCase()] ?? "N";
/** Uppercase IUPAC code (or "-") as-is; anything else becomes N. */
const normalise = (c: string) => {
  const u = c.toUpperCase();
  return u in COMP ? u : "N";
};

/** Reverse complement; IUPAC-aware, case-insensitive, unknown characters become N. */
export const reverseComplement = (s: string) => Array.from(s).reverse().map(complement).join("");
export const isACGT = (c: string | undefined) => c === "A" || c === "C" || c === "G" || c === "T";

const BASES: readonly Base[] = ["A", "C", "G", "T"];

/** Half-width (in trace samples) of the window around each called peak used by secondaryPeakRatios. */
export const SECONDARY_PEAK_WINDOW = 2;

/**
 * Per called peak: second-highest / highest channel intensity, where each channel's intensity is its max over
 * [peak - SECONDARY_PEAK_WINDOW, peak + SECONDARY_PEAK_WINDOW] clamped to the trace (0 = clean, ~1 = 50:50 mix;
 * 1 if there is no signal). The window catches secondary peaks that sit slightly off the called position.
 */
export function secondaryPeakRatios(t: Trace): number[] {
  return t.peaks.map((p) => {
    const v = BASES.map((b) => {
      const ch = t.channels[b];
      const lo = Math.max(0, p - SECONDARY_PEAK_WINDOW);
      const hi = Math.min(ch.length - 1, p + SECONDARY_PEAK_WINDOW);
      let m = 0;
      for (let x = lo; x <= hi; x++) m = Math.max(m, ch[x] ?? 0);
      return m;
    }).sort((a, b) => b - a);
    const top = v[0] ?? 0;
    return top > 0 ? (v[1] ?? 0) / top : 1;
  });
}

export interface OrientedRead {
  orientation: "forward" | "reverse";
  seq: string;
  quals: number[];
  secondary: number[];
  /** index into the original (untrimmed, forward) trace for each base of `seq` */
  originalIndex: number[];
}

/**
 * Bases [trim.start, trim.end) of the trace in the requested orientation. The trim range is clamped to the
 * read; an empty or inverted range yields an empty read. Non-IUPAC characters become N in both orientations. Reverse = reverse complement with metadata reversed.
 */
export function orientRead(
  t: Trace,
  trim: { start: number; end: number },
  orientation: "forward" | "reverse",
): OrientedRead {
  const n = t.bases.length;
  const start = Math.min(Math.max(0, trim.start), n);
  const end = Math.min(Math.max(start, trim.end), n);
  const idx = Array.from({ length: end - start }, (_, k) => start + k);
  if (orientation === "reverse") idx.reverse();
  const sec = secondaryPeakRatios(t);
  const seq = idx
    .map((i) => {
      const c = t.bases[i] ?? "N";
      return orientation === "forward" ? normalise(c) : complement(c);
    })
    .join("");
  return {
    orientation,
    seq,
    quals: idx.map((i) => t.quals[i] ?? 0),
    secondary: idx.map((i) => sec[i] ?? 1),
    originalIndex: idx,
  };
}
