import type { Base, Trace } from "./abif";

/** A window onto the trace in sample (scan) coordinates, half-open: [start, end). */
export interface View {
  start: number;
  end: number;
}

/** A 0-based half-open range of base indices. */
export interface BaseRange {
  start: number;
  end: number;
}

export interface ChromatogramGeometry {
  /** One polyline per channel, one [x, y] point per pixel column; y = 0 is the top. */
  paths: { base: Base; points: [number, number][] }[];
  /** Bases whose peak lies inside the view. qualFrac is the quality bar height as a fraction of full. */
  labels: { index: number; base: string; qual: number; qualFrac: number; x: number }[];
}

const BASES: readonly Base[] = ["A", "C", "G", "T"];
/** Quality at which the grey bar is full height (KB basecaller tops out around Q60). */
export const QUAL_FULL = 60;

export const BASE_COLORS: Record<Base, string> = { A: "#15803d", C: "#1d4ed8", G: "#111827", T: "#b91c1c" };

export const traceLength = (t: Trace): number => t.channels.A.length;

export const sampleToX = (view: View, width: number, sample: number): number =>
  ((sample - view.start) / Math.max(1e-9, view.end - view.start)) * width;

export const xToSample = (view: View, width: number, x: number): number =>
  view.start + (x / Math.max(1, width)) * (view.end - view.start);

/**
 * Pure layout: trace samples [view.start, view.end) → pixel polylines + base labels.
 * Zoomed out (≥ 1 sample per pixel): each column takes the max over its samples so peaks are never lost.
 * Zoomed in (< 1 sample per pixel): linear interpolation, so curves stay smooth rather than stair-stepped.
 * Heights are scaled to `scale` (signal value drawn at full height; taller peaks are clipped at the top).
 * Pass traceScale(t, trim) for a scale that stays put while scrolling; without it, the tallest point in view.
 */
export function chromatogramGeometry(
  t: Trace,
  view: View,
  width: number,
  height: number,
  scale?: number,
): ChromatogramGeometry {
  const span = Math.max(1, view.end - view.start);
  const w = Math.max(0, Math.floor(width));
  const cols = BASES.map((b) => {
    const ch = t.channels[b];
    const at = (s: number) => ch[s] ?? 0;
    const out = new Float64Array(w);
    for (let x = 0; x < w; x++) {
      if (span < w) {
        const s = view.start + (x * span) / w;
        const s0 = Math.floor(s);
        const f = s - s0;
        out[x] = at(s0) * (1 - f) + at(s0 + 1) * f;
      } else {
        // Floor *after* adding view.start: zoom/scroll can make view.start fractional, and ch[372.5] is undefined.
        const s0 = Math.floor(view.start + (x * span) / w);
        const s1 = Math.max(s0 + 1, Math.floor(view.start + ((x + 1) * span) / w));
        let m = 0;
        for (let s = s0; s < s1; s++) m = Math.max(m, at(s));
        out[x] = m;
      }
    }
    return out;
  });
  let max = 1;
  if (scale !== undefined) max = Math.max(1, scale);
  else for (const c of cols) for (const v of c) if (v > max) max = v;
  return {
    paths: BASES.map((b, k) => ({
      base: b,
      points: Array.from(cols[k]!, (v, x) => [x, Math.max(0, height - (v / max) * height)] as [number, number]),
    })),
    labels: t.peaks.flatMap((p, i) => {
      if (p < view.start || p >= view.end) return [];
      const qual = t.quals[i] ?? 0;
      return [
        {
          index: i,
          base: t.bases[i] ?? "N",
          qual,
          qualFrac: Math.min(1, Math.max(0, qual / QUAL_FULL)),
          x: ((p - view.start) / span) * width,
        },
      ];
    }),
  };
}

/**
 * Sample position of the boundary *before* base i (0 ≤ i ≤ n): midway between neighbouring peaks. The outer
 * boundaries (i = 0 and i = n) sit half a peak spacing beyond the first/last peak, clamped to the trace
 * (0 / trace end when there is only one base). A half-open base range [s, e) is drawn from
 * baseBoundary(s) to baseBoundary(e).
 */
export function baseBoundary(t: Trace, i: number): number {
  const n = t.peaks.length;
  const len = traceLength(t);
  const p = (k: number) => t.peaks[k] ?? 0;
  if (i <= 0) return n < 2 ? 0 : Math.max(0, p(0) - (p(1) - p(0)) / 2);
  if (i >= n) return n < 2 ? len : Math.min(len, p(n - 1) + (p(n - 1) - p(n - 2)) / 2);
  return (p(i - 1) + p(i)) / 2;
}

/** Mean distance between neighbouring peaks (samples per base); 0 with fewer than two bases. */
export function meanSpacing(t: Trace): number {
  const n = t.peaks.length;
  return n < 2 ? 0 : ((t.peaks[n - 1] ?? 0) - (t.peaks[0] ?? 0)) / (n - 1);
}

/**
 * Right edge for scrolling/zooming: one spacing past the last base boundary, never past the trace end.
 * Real traces often carry thousands of empty samples after the last called base.
 */
export function viewExtent(t: Trace): number {
  return Math.min(traceLength(t), Math.ceil(baseBoundary(t, t.peaks.length) + meanSpacing(t)));
}

/** Whether `count` base letters fit across `width` px without overlapping (≥ minPx each). */
export const lettersFit = (count: number, width: number, minPx = 9): boolean => count * minPx <= width;

/** Index (0..n) of the base boundary closest to a sample position — used to snap trim handles. */
export function nearestBoundary(t: Trace, sample: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i <= t.peaks.length; i++) {
    const d = Math.abs(baseBoundary(t, i) - sample);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Pixel span [x0, x1] of a half-open base range in the current view. */
export function baseRangeToX(t: Trace, r: BaseRange, view: View, width: number): [number, number] {
  return [sampleToX(view, width, baseBoundary(t, r.start)), sampleToX(view, width, baseBoundary(t, r.end))];
}

/** Which trim handle (if any) is under pointer x; the closer one wins when both are within tolerance. */
export function pickHandle(x: number, startX: number, endX: number, tolerance: number): "start" | "end" | null {
  const ds = Math.abs(x - startX);
  const de = Math.abs(x - endX);
  if (Math.min(ds, de) > tolerance) return null;
  if (ds < de) return "start";
  if (de < ds) return "end";
  return x >= endX ? "end" : "start";
}

/** Keep the view span but slide it inside [0, length]; show everything if the span exceeds the trace. */
export function clampView(view: View, length: number): View {
  const span = view.end - view.start;
  if (span >= length) return { start: 0, end: length };
  const start = Math.min(Math.max(0, view.start), length - span);
  return { start, end: start + span };
}

/** Zoom about the view centre; factor < 1 zooms in. The span never drops below minSpan samples. */
export function zoomView(view: View, factor: number, length: number, minSpan = 10): View {
  const centre = (view.start + view.end) / 2;
  const span = Math.max(minSpan, (view.end - view.start) * factor);
  return clampView({ start: centre - span / 2, end: centre + span / 2 }, length);
}

/**
 * Vertical scale that does not jump while scrolling: the 99th percentile of called-peak heights (tallest
 * channel at each peak) inside the kept region, so dye blobs in the trimmed-off ends don't flatten the rest.
 * Falls back to all bases when the trim is empty.
 */
export function traceScale(t: Trace, trim: BaseRange): number {
  const n = t.peaks.length;
  const [lo, hi] = trim.end > trim.start ? [Math.max(0, trim.start), Math.min(n, trim.end)] : [0, n];
  const heights: number[] = [];
  for (let i = lo; i < hi; i++) {
    const p = t.peaks[i] ?? 0;
    heights.push(Math.max(...BASES.map((b) => t.channels[b][p] ?? 0)));
  }
  if (heights.length === 0) return 1;
  heights.sort((a, b) => a - b);
  return Math.max(1, heights[Math.floor(0.99 * (heights.length - 1))] ?? 1);
}

/**
 * Starting view: about two bases before the trim start, wide enough that base letters are readable
 * (minPx * 1.5 px per base), at most 60 bases.
 */
export function defaultView(t: Trace, trim: BaseRange, width: number, minPx = 9): View {
  const sp = meanSpacing(t) || 1;
  const bases = Math.min(60, Math.max(1, Math.floor(width / (minPx * 1.5))));
  const start = baseBoundary(t, trim.start) - 2 * sp;
  return clampView({ start, end: start + bases * sp }, viewExtent(t));
}

/** Put one trim edge at boundary index `index` (0..n), keeping 0 ≤ start < end ≤ n where possible. */
export function setTrimEdge(trim: BaseRange, which: "start" | "end", index: number, n: number): BaseRange {
  if (which === "start") {
    const start = Math.min(Math.max(0, index), trim.end - 1);
    return start < 0 ? trim : { start, end: trim.end };
  }
  const end = Math.max(Math.min(n, index), trim.start + 1);
  return end > n ? trim : { start: trim.start, end };
}

/** Move one trim edge by `delta` bases (keyboard/touch control). */
export const nudgeTrim = (trim: BaseRange, which: "start" | "end", delta: number, n: number): BaseRange =>
  setTrimEdge(trim, which, trim[which] + delta, n);
