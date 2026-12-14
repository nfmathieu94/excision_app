import type { Base, Trace } from "./abif";

const COMP: Record<string, string> = {
  A: "T", C: "G", G: "C", T: "A", R: "Y", Y: "R", S: "S", W: "W", K: "M", M: "K",
  B: "V", V: "B", D: "H", H: "D", N: "N", "-": "-",
};
const complement = (c: string) => COMP[c.toUpperCase()] ?? "N";

/** Reverse complement; IUPAC-aware, case-insensitive, unknown characters become N. */
export const reverseComplement = (s: string) => Array.from(s).reverse().map(complement).join("");
export const isACGT = (c: string | undefined) => c === "A" || c === "C" || c === "G" || c === "T";

const BASES: readonly Base[] = ["A", "C", "G", "T"];

/** Second-highest / highest channel intensity at each called peak (0 = clean, ~1 = 50:50 mix; 1 if no signal). */
export function secondaryPeakRatios(t: Trace): number[] {
  return t.peaks.map((p) => {
    const v = BASES.map((b) => Math.max(0, t.channels[b][p] ?? 0)).sort((a, b) => b - a);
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
 * read; an empty or inverted range yields an empty read. Reverse = reverse complement with metadata reversed.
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
      const c = (t.bases[i] ?? "N").toUpperCase();
      return orientation === "forward" ? c : complement(c);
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
