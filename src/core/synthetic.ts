import type { Base, Trace } from "./abif";

export interface SynthOptions {
  spacing?: number;
  sigma?: number;
  height?: number;
  qual?: number;
  mixedAt?: Record<number, string>;
  mixedFraction?: number;
  /** Samples to shift each mixed (secondary) peak from the called peak; default 0. */
  mixedOffset?: number;
  quals?: number[];
}

const INT16_MAX = 32767;
const isBase = (b: string): b is Base => b === "A" || b === "C" || b === "G" || b === "T";

/** Simulated chromatogram for tests and negative controls (never presented as real data). */
export function synthesizeTrace(seq: string, o: SynthOptions = {}): Trace {
  const spacing = o.spacing ?? 12;
  const sigma = o.sigma ?? 2.5;
  const height = o.height ?? 1000;
  const bases = seq.toUpperCase();
  const len = spacing * (bases.length + 1);
  const channels: Record<Base, Int16Array> = {
    A: new Int16Array(len),
    C: new Int16Array(len),
    G: new Int16Array(len),
    T: new Int16Array(len),
  };
  // Accumulate in floats, then clamp into Int16 once (summed mixed peaks would otherwise wrap negative).
  const acc: Record<Base, Float64Array> = {
    A: new Float64Array(len),
    C: new Float64Array(len),
    G: new Float64Array(len),
    T: new Float64Array(len),
  };
  const add = (b: string, center: number, amp: number) => {
    if (!isBase(b)) return; // IUPAC/N calls get no signal
    const ch = acc[b];
    const lo = Math.max(0, Math.ceil(center - 4 * sigma));
    const hi = Math.min(len, Math.ceil(center + 4 * sigma));
    for (let x = lo; x < hi; x++) ch[x] = (ch[x] ?? 0) + amp * Math.exp(-((x - center) ** 2) / (2 * sigma * sigma));
  };
  const peaks = Array.from(bases, (_, i) => spacing * (i + 1));
  Array.from(bases).forEach((b, i) => {
    const p = peaks[i] ?? 0;
    add(b, p, height);
    const m = o.mixedAt?.[i];
    if (m) add(m.toUpperCase(), p + (o.mixedOffset ?? 0), height * (o.mixedFraction ?? 0.5));
  });
  for (const b of ["A", "C", "G", "T"] as const) {
    const src = acc[b];
    const dst = channels[b];
    for (let x = 0; x < len; x++) dst[x] = Math.min(INT16_MAX, Math.max(0, Math.round(src[x] ?? 0)));
  }
  return {
    fileName: "synthetic",
    sampleName: "synthetic",
    bases,
    quals: o.quals ?? Array<number>(bases.length).fill(o.qual ?? 40),
    peaks,
    channels,
    baseOrder: "GATC",
  };
}
