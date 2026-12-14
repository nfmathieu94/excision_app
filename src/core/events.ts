// Footprint events: differences between a read and an expected allele, from a local alignment, reported in the
// pipeline's notation with MSU7 coordinates. Indices here are 0-based into allele/read strings; genomicPos is
// 1-based MSU7.
//
// Event conventions (allele = the expected allele the read was aligned to):
// - D: allele bases [alleleStart, alleleStart+length) missing from the read; seq = the deleted allele bases.
// - I: read bases inserted BEFORE allele index alleleStart (between alleleStart-1 and alleleStart); seq = read bases.
// - X: allele base alleleStart replaced by read base seq (N or other non-ACGT read bases are never called).
// - readStart/readEnd: read indices of the event ([readStart, readEnd) are inserted/substituted read bases; for D
//   both equal the read index at the gap).
//
// Genomic position (anchor + gposOffset, so that applyEvents can invert it exactly):
// - D/X: gpos of the first affected allele base; I: gpos of the base BEFORE the insertion (alleleStart-1).
// - If that base has no coordinate (null gpos: non-reference mPing bases, variant-inserted bases), or its coordinate
//   also appears earlier in the allele (right TSD copy of a non-reference inserted allele), the anchor is the nearest
//   base to the left whose coordinate is non-null and first-occurring; gposOffset = index - anchorIndex.
// - An insertion at allele index 0 has no base before it: it anchors on the first coordinate to the right with a
//   negative offset (-1 when gpos[0] is set). Local alignments never start with a gap, so this does not arise from
//   localAlign; it is defined for completeness.
// - gposOffset is not representable in the pipeline signature; toSignature writes genomicPos only.
//
// Normalization: indels are moved to their leftmost equivalent placement, but never through a neighbouring event
// (the stretch between neighbours is matches only) and never out of the junction window: the reported placement is
// the leftmost one that still overlaps the window. An event is kept when ANY equivalent placement overlaps the
// window (so a repeat indel the aligner put just left of the window is not lost).
// Window overlap: D/X overlap [win.start, win.end) by at least one base; I is kept when its insertion point lies in
// [win.start, win.end] (an insertion directly before the first or after the last window base counts).
import type { Alignment } from "./align";
import { isACGT } from "./sequence";

export interface RawEvent { type: "D" | "I" | "X"; alleleStart: number; length: number; seq: string; readStart?: number; readEnd?: number }
export interface FootprintEvent extends RawEvent { genomicPos: number; gposOffset: number; knownVariant?: boolean }
export type AlleleLike = { seq: string; gpos: (number | null)[] };
export type Window = { start: number; end: number };

/** One step left (null if it cannot move). Read-aware for I when `read` is given (inserted bases are read bases). */
function stepLeft(e: RawEvent, ref: string, floor: number, read?: string): RawEvent | null {
  const p = e.alleleStart;
  if (e.type === "X" || p - 1 < floor) return null;
  const shift = (x: RawEvent): RawEvent => ({
    ...x, ...(x.readStart !== undefined ? { readStart: x.readStart - 1 } : {}),
    ...(x.readEnd !== undefined ? { readEnd: x.readEnd - 1 } : {}),
  });
  if (e.type === "D") {
    if (ref[p - 1] !== ref[p + e.length - 1]) return null;
    return shift({ ...e, alleleStart: p - 1, seq: ref.slice(p - 1, p - 1 + e.length) });
  }
  const last = e.seq[e.seq.length - 1];
  if (ref[p - 1] !== last) return null;
  if (read !== undefined && e.readStart !== undefined && read[e.readStart - 1] !== last) return null;
  return shift({ ...e, alleleStart: p - 1, seq: last + e.seq.slice(0, -1) });
}

/** One step right (null if it cannot move); `ceil` = first allele index occupied by the next event (or ref.length). */
function stepRight(e: RawEvent, ref: string, ceil: number): RawEvent | null {
  const p = e.alleleStart;
  if (e.type === "X") return null;
  if (e.type === "D") {
    if (p + e.length >= ceil || ref[p] !== ref[p + e.length]) return null;
    return { ...e, alleleStart: p + 1, seq: ref.slice(p + 1, p + 1 + e.length) };
  }
  if (p >= ceil || ref[p] !== e.seq[0]) return null;
  return { ...e, alleleStart: p + 1, seq: e.seq.slice(1) + ref[p] };
}

/** Shift an indel to its leftmost equivalent placement, not below allele index `floor` (default 0). */
export function leftNormalize<T extends RawEvent>(e: T, ref: string, floor = 0, read?: string): T {
  let cur: RawEvent = e;
  for (let nxt = stepLeft(cur, ref, floor, read); nxt; nxt = stepLeft(cur, ref, floor, read)) cur = nxt;
  return { ...e, ...cur } as T;
}

/** First allele index whose coordinate is `g`, or -1. */
export function indexOfGenomic(gpos: (number | null)[], g: number): number {
  return gpos.indexOf(g);
}

/** Anchor allele index `idx` on a non-null, first-occurring coordinate (see header). */
export function genomicAnchor(a: AlleleLike, idx: number): { genomicPos: number; gposOffset: number } {
  const ok = (k: number) => a.gpos[k] != null && indexOfGenomic(a.gpos, a.gpos[k]!) === k;
  for (let k = Math.min(idx, a.gpos.length - 1); k >= 0; k--)
    if (ok(k)) return { genomicPos: a.gpos[k]!, gposOffset: idx - k };
  for (let k = Math.max(idx + 1, 0); k < a.gpos.length; k++)
    if (ok(k)) return { genomicPos: a.gpos[k]!, gposOffset: idx - k };
  throw new Error("Allele has no genomic coordinates");
}

/** Raw differences along the alignment, in alignment order (consecutive gap ops merged). */
function rawEvents(aln: Alignment, read: string, ref: string): RawEvent[] {
  const out: RawEvent[] = [];
  let i = aln.queryStart, j = aln.targetStart;
  for (let k = 0; k < aln.ops.length; k++) {
    const op = aln.ops[k];
    if (op === "M") {
      if (isACGT(read[i]) && read[i] !== ref[j])
        out.push({ type: "X", alleleStart: j, length: 1, seq: read[i]!, readStart: i, readEnd: i + 1 });
      i++; j++;
    } else if (op === "I") {
      const r0 = i;
      while (aln.ops[k] === "I") { i++; k++; }
      k--;
      out.push({ type: "I", alleleStart: j, length: i - r0, seq: read.slice(r0, i), readStart: r0, readEnd: i });
    } else {
      const j0 = j;
      while (aln.ops[k] === "D") { j++; k++; }
      k--;
      out.push({ type: "D", alleleStart: j0, length: j - j0, seq: ref.slice(j0, j), readStart: i, readEnd: i });
    }
  }
  return out;
}

const endOf = (e: RawEvent) => e.alleleStart + (e.type === "I" ? 0 : e.length);

/** Footprint events of `read` vs allele `a` inside junction window `win` (allele indices, half-open). */
export function extractEvents(aln: Alignment, read: string, a: AlleleLike, win: Window): FootprintEvent[] {
  const raw = rawEvents(aln, read, a.seq);
  const out: FootprintEvent[] = [];
  raw.forEach((e, n) => {
    const floor = n > 0 ? endOf(raw[n - 1]!) : 0;
    const ceil = n + 1 < raw.length ? raw[n + 1]!.alleleStart : a.seq.length;
    // Equivalent placements are the contiguous starts [L, R].
    const left = leftNormalize(e, a.seq, floor, read);
    let right: RawEvent = e;
    for (let nxt = stepRight(right, a.seq, ceil); nxt; nxt = stepRight(right, a.seq, ceil)) right = nxt;
    // Starts that overlap the window.
    const lo = e.type === "I" ? win.start : win.start - e.length + 1;
    const hi = e.type === "I" ? win.end : win.end - 1;
    const start = Math.max(left.alleleStart, lo);
    if (start > Math.min(right.alleleStart, hi)) return;
    let placed: RawEvent = left;
    while (placed.alleleStart < start) placed = stepRight(placed, a.seq, ceil)!;
    // stepRight does not track read indices; recompute them from the left placement.
    const d = placed.alleleStart - left.alleleStart;
    if (left.readStart !== undefined) placed = { ...placed, readStart: left.readStart + d, readEnd: left.readEnd! + d };
    const anchor = genomicAnchor(a, placed.type === "I" ? placed.alleleStart - 1 : placed.alleleStart);
    out.push({ ...placed, ...anchor });
  });
  return out;
}

/** Pipeline notation: `pos_D_n`, `pos_I_seq`, `pos_X_base` joined by "-" in genomic order (stable), or "Perfect". */
export function toSignature(events: Pick<FootprintEvent, "type" | "genomicPos" | "length" | "seq">[]): string {
  if (!events.length) return "Perfect";
  return [...events].sort((x, y) => x.genomicPos - y.genomicPos)
    .map((e) => e.type === "D" ? `${e.genomicPos}_D_${e.length}` : `${e.genomicPos}_${e.type}_${e.seq}`).join("-");
}

/**
 * Read indices [start, end) aligned to allele window [win.start, win.end), including read bases inserted at either
 * window edge (same rule as extractEvents). Never returns {0,0} as a "missing" marker. An EMPTY interval means no
 * read base aligns to the window, and sits where the window would be in the read:
 * - window wholly deleted in the read: start = end = read index at the gap (read bases [start-k, start) and
 *   [start, start+k) are the flanks on each side of the deletion — a quality guard should inspect those);
 * - window outside the aligned region: start = end = queryEnd (window after) or queryStart (window before).
 */
export function readIntervalForTarget(aln: Alignment, win: Window): { start: number; end: number } {
  let i = aln.queryStart, j = aln.targetStart, s = -1, e = -1, gap = -1;
  for (const op of aln.ops) {
    if (op === "M") {
      if (j >= win.start && j < win.end) { if (s < 0) s = i; e = i + 1; }
      i++; j++;
    } else if (op === "I") {
      if (j >= win.start && j <= win.end) { if (s < 0) s = i; e = i + 1; }
      i++;
    } else {
      if (j >= win.start && j < win.end && gap < 0) gap = i;
      j++;
    }
  }
  if (s >= 0) return { start: s, end: e };
  if (gap >= 0) return { start: gap, end: gap };
  return win.start >= aln.targetEnd ? { start: aln.queryEnd, end: aln.queryEnd } : { start: aln.queryStart, end: aln.queryStart };
}
