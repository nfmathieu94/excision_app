// Geometry for the mini genome browser (pure; no DOM). Coordinates are 1-based inclusive bp; a view [start, end]
// spans end - start + 1 bases across `width` pixels, and base p occupies [x(p), x(p + 1)).
//
// Layout: a ruler on top, then one track per gene (ordered by position). Within a track, transcripts are packed
// into rows (overlapping isoforms stack; isoforms that do not overlap share a row). CDS blocks are thick, UTRs
// and exons of non-coding transcripts medium, introns thin lines with chevrons pointing along the strand.
// Genes outside the view keep their track (the layout does not jump while panning) and say which side they are on.
//
// Nothing here says where the site lies relative to the genes: that is for students to work out.
import type { Region, RegionGene, Transcript } from "./schema";

export interface View {
  start: number;
  end: number;
}

/** Smallest view (bp) the zoom allows. */
export const MIN_SPAN = 100;
export const RULER_H = 30;
export const TRACK_LABEL_H = 16;
export const ROW_H = 20;
export const TRACK_GAP = 10;
export const CDS_H = 12;
export const UTR_H = 7;
const BOTTOM_PAD = 6;
const EMPTY_H = 44;
const CHEVRON_SPACING = 16;
const CHEVRON_MIN_PX = 12;

export type BlockType = "CDS" | "five_prime_UTR" | "three_prime_UTR" | "exon";

export interface Block {
  type: BlockType;
  start: number;
  end: number;
  x: number;
  w: number;
  /** Top edge. */
  y: number;
  h: number;
}
export interface IntronLine {
  start: number;
  end: number;
  x1: number;
  x2: number;
  y: number;
  /** x positions of strand chevrons (direction = the track's strand). */
  chevrons: number[];
}
export interface TranscriptLayout {
  id: string;
  start: number;
  end: number;
  blocks: Block[];
  introns: IntronLine[];
}
export interface RowLayout {
  /** Centre line of the row. */
  y: number;
  transcripts: TranscriptLayout[];
}
export interface TrackLayout {
  geneId: string;
  strand: "+" | "-";
  start: number;
  end: number;
  /** Top edge of the track (label row). */
  y: number;
  height: number;
  labelX: number;
  offside: "left" | "right" | null;
  rows: RowLayout[];
}
export interface Tick {
  pos: number;
  x: number;
  label: string;
}
export interface SiteMarker {
  /** Centre of the site span. */
  x: number;
  x1: number;
  x2: number;
  visible: boolean;
  label: string;
}
export interface GenomeLayout {
  width: number;
  height: number;
  ticks: Tick[];
  tracks: TrackLayout[];
  site: SiteMarker;
}

const span = (v: View) => v.end - v.start + 1;

/** Shift a view of `n` bases starting at `start` so it lies inside `bounds` (or return bounds if it cannot). */
function fit(start: number, n: number, bounds: View): View {
  if (n >= span(bounds)) return { ...bounds };
  let s = start;
  if (s < bounds.start) s = bounds.start;
  if (s + n - 1 > bounds.end) s = bounds.end - n + 1;
  return { start: s, end: s + n - 1 };
}

export function wholeView(region: Pick<Region, "regionStart" | "regionEnd">): View {
  return { start: region.regionStart, end: region.regionEnd };
}

/** A view of `n` bases centred on the site. */
export function siteView(region: Pick<Region, "regionStart" | "regionEnd" | "site">, n = 2000): View {
  const centre = (region.site.start + region.site.end) / 2;
  return fit(Math.round(centre - (n - 1) / 2), n, wholeView(region));
}

/** Zoom by `factor` (> 1 zooms in) keeping `anchor` (default: the centre) at the same screen position. */
export function zoomView(v: View, factor: number, bounds: View, anchor?: number): View {
  const n = span(v);
  const next = Math.min(span(bounds), Math.max(MIN_SPAN, Math.round(n / factor)));
  const a = anchor ?? (v.start + v.end) / 2;
  const frac = n > 1 ? (a - v.start) / (n - 1) : 0.5;
  return fit(Math.round(a - frac * (next - 1)), next, bounds);
}

export function panView(v: View, deltaBp: number, bounds: View): View {
  return fit(v.start + Math.round(deltaBp), span(v), bounds);
}

/** Tick step: 1, 2 or 5 × 10^k, the smallest giving at most `maxTicks` intervals across `n` bases. */
export function niceStep(n: number, maxTicks: number): number {
  const raw = n / Math.max(1, maxTicks);
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * pow >= raw) return Math.max(1, m * pow);
  return Math.max(1, 10 * pow);
}

export const formatBp = (n: number): string => Math.round(n).toLocaleString("en-US");

/** "Chr5:15,213,006" for one base, "Chr5:15,213,006–15,213,008" for a span. */
export function siteText(chrom: string, site: { start: number; end: number }): string {
  return site.start === site.end ? `${chrom}:${formatBp(site.start)}` : `${chrom}:${formatBp(site.start)}–${formatBp(site.end)}`;
}

export function formatTick(pos: number, step: number): string {
  return step % 1000 === 0 ? `${formatBp(pos / 1000)} kb` : formatBp(pos);
}

export function rulerTicks(v: View, width: number, minSpacingPx = 80): Tick[] {
  const n = span(v);
  const step = niceStep(n, Math.max(1, Math.floor(width / minSpacingPx)));
  const ticks: Tick[] = [];
  for (let pos = Math.ceil(v.start / step) * step; pos <= v.end; pos += step) {
    ticks.push({ pos, x: ((pos - v.start) * width) / n, label: formatTick(pos, step) });
  }
  return ticks;
}

/** Greedy interval packing in input order: row index per interval; an interval joins the first row whose last
 *  interval ends more than `gap` bases before it starts. */
export function packRows(items: { start: number; end: number }[], gap: number): number[] {
  const rowEnds: number[] = [];
  return items.map((it) => {
    let r = rowEnds.findIndex((end) => it.start > end + gap);
    if (r < 0) {
      r = rowEnds.length;
      rowEnds.push(it.end);
    } else rowEnds[r] = it.end;
    return r;
  });
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function genomeLayout(region: Pick<Region, "chrom" | "site" | "genes">, view: View, width: number): GenomeLayout {
  const n = span(view);
  const x = (p: number) => ((p - view.start) * width) / n;
  const clipped = (s: number, e: number): { x1: number; x2: number } | null =>
    e < view.start || s > view.end ? null : { x1: x(Math.max(s, view.start)), x2: x(Math.min(e, view.end) + 1) };

  const transcriptLayout = (t: Transcript, cy: number): TranscriptLayout => {
    // Coding transcripts: draw CDS + UTRs (their exons are exactly these pieces). Non-coding: draw exons. This
    // mirrors location.ts, where `exon` can only win for transcripts without CDS/UTR rows.
    const parts: [BlockType, [number, number][]][] =
      t.cds.length + t.fivePrimeUtr.length + t.threePrimeUtr.length > 0
        ? [["five_prime_UTR", t.fivePrimeUtr], ["CDS", t.cds], ["three_prime_UTR", t.threePrimeUtr]]
        : [["exon", t.exons]];
    const blocks: Block[] = [];
    for (const [type, ivs] of parts) {
      const h = type === "CDS" ? CDS_H : UTR_H;
      for (const [s, e] of ivs) {
        const c = clipped(s, e);
        if (c) blocks.push({ type, start: s, end: e, x: c.x1, w: Math.max(1, c.x2 - c.x1), y: cy - h / 2, h });
      }
    }
    blocks.sort((a, b) => a.start - b.start);
    const introns: IntronLine[] = [];
    for (const [s, e] of t.introns) {
      const c = clipped(s, e);
      if (!c) continue;
      const len = c.x2 - c.x1;
      const count = len >= CHEVRON_MIN_PX ? Math.max(1, Math.floor(len / CHEVRON_SPACING)) : 0;
      const chevrons = Array.from({ length: count }, (_, i) => c.x1 + ((i + 0.5) * len) / count);
      introns.push({ start: s, end: e, x1: c.x1, x2: c.x2, y: cy, chevrons });
    }
    return { id: t.id, start: t.start, end: t.end, blocks, introns };
  };

  const genes: RegionGene[] = [...region.genes].sort((a, b) => a.start - b.start || a.end - b.end || cmp(a.id, b.id));
  const tracks: TrackLayout[] = [];
  let y = RULER_H;
  for (const g of genes) {
    const txs = [...g.transcripts].sort((a, b) => a.start - b.start || cmp(a.id, b.id));
    const rowOf = packRows(txs, 0);
    const nRows = Math.max(1, ...rowOf.map((r) => r + 1));
    const rows: RowLayout[] = Array.from({ length: nRows }, (_, r) => ({ y: y + TRACK_LABEL_H + r * ROW_H + ROW_H / 2, transcripts: [] }));
    txs.forEach((t, i) => {
      const row = rows[rowOf[i]!]!;
      row.transcripts.push(transcriptLayout(t, row.y));
    });
    const height = TRACK_LABEL_H + nRows * ROW_H;
    tracks.push({
      geneId: g.id,
      strand: g.strand,
      start: g.start,
      end: g.end,
      y,
      height,
      labelX: Math.min(width, Math.max(0, x(g.start))),
      offside: g.end < view.start ? "left" : g.start > view.end ? "right" : null,
      rows,
    });
    y += height + TRACK_GAP;
  }
  const height = tracks.length ? y - TRACK_GAP + BOTTOM_PAD : RULER_H + EMPTY_H;

  const s = region.site;
  const site: SiteMarker = {
    x: x((s.start + s.end + 1) / 2),
    x1: x(s.start),
    x2: x(s.end + 1),
    visible: s.end >= view.start && s.start <= view.end,
    label: siteText(region.chrom, s),
  };
  return { width, height, ticks: rulerTicks(view, width), tracks, site };
}
