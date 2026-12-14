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
// - gposOffset is not representable in the pipeline signature; toSignature writes genomicPos only, so
//   pipelineRepresentable = (gposOffset === 0) and signatureIsApproximate(events) flags such signatures.
//
// Normalization (events placed left to right, so each event's floor is the PREVIOUS event's FINAL end):
// - Each indel moves to its leftmost equivalent placement, never through the previous (already placed) event; the
//   stretch between neighbours is matches only. Insertion shifts are checked against the read in both directions
//   (an N in the read blocks them).
// - Same-type indels that end up touching are merged (two 1-bp deletions in one A run become one 2-bp deletion;
//   insertions at one point are concatenated) and the merge is re-normalized. This keeps every base: without it a
//   window could see only one of two deletions that are interchangeable within the run.
// - A deletion and an insertion that would end up touching (e.g. delete one A, insert one A in the same run) are
//   NOT normalized: both stay at the aligner placement and are marked coupled (the pair is kept or dropped
//   together; it is kept when either member overlaps the window, so one member may lie outside it). When the
//   earlier member is itself a merge, it keeps its normalized placement.
// - Window: the reported placement of an uncoupled event is the leftmost equivalent placement that still overlaps
//   the window (right shifts are bounded by the next event's placement). An event is kept when ANY equivalent
//   placement overlaps (so a repeat indel the aligner put just left of the window is not lost).
// Window overlap: D/X overlap [win.start, win.end) by at least one base; I is kept when its insertion point lies in
// [win.start, win.end] (an insertion directly before the first or after the last window base counts).
import type { Alignment } from "./align";
import { isACGT } from "./sequence";

export interface RawEvent { type: "D" | "I" | "X"; alleleStart: number; length: number; seq: string; readStart?: number; readEnd?: number }
export interface FootprintEvent extends RawEvent {
  genomicPos: number;
  gposOffset: number;
  /** gposOffset === 0: genomicPos alone locates the event, so the pipeline notation is exact. */
  pipelineRepresentable: boolean;
  /** Deletion/insertion pair left at the aligner placement because normalization would make them touch. */
  coupled: boolean;
  knownVariant?: boolean;
}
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

/**
 * One step right (null if it cannot move); `ceil` = first allele index occupied by the next event (or ref.length).
 * Read-aware for I when `read` is given, like stepLeft.
 */
function stepRight(e: RawEvent, ref: string, ceil: number, read?: string): RawEvent | null {
  const p = e.alleleStart;
  if (e.type === "X") return null;
  const shift = (x: RawEvent): RawEvent => ({
    ...x, ...(x.readStart !== undefined ? { readStart: x.readStart + 1 } : {}),
    ...(x.readEnd !== undefined ? { readEnd: x.readEnd + 1 } : {}),
  });
  if (e.type === "D") {
    if (p + e.length >= ceil || ref[p] !== ref[p + e.length]) return null;
    return shift({ ...e, alleleStart: p + 1, seq: ref.slice(p + 1, p + 1 + e.length) });
  }
  if (p >= ceil || ref[p] !== e.seq[0]) return null;
  if (read !== undefined && e.readEnd !== undefined && read[e.readEnd] !== ref[p]) return null;
  return shift({ ...e, alleleStart: p + 1, seq: e.seq.slice(1) + ref[p] });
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
const isGap = (e: RawEvent) => e.type !== "X";

type Placed = RawEvent & { coupled: boolean; orig?: RawEvent };

/** Sequential left placement with same-type merging and D/I coupling (see header). */
function place(raw: RawEvent[], ref: string, read: string): Placed[] {
  const placed: Placed[] = [];
  for (const e of raw) {
    let cur: Placed = { ...e, coupled: false, orig: e };
    for (;;) {
      const prev = placed[placed.length - 1];
      cur = leftNormalize(cur, ref, prev ? endOf(prev) : 0, read);
      if (!prev || !isGap(prev) || !isGap(cur) || cur.alleleStart !== endOf(prev)) break;
      if (prev.type === cur.type && !prev.coupled) {
        placed.pop();
        cur = prev.type === "D"
          ? { type: "D", alleleStart: prev.alleleStart, length: prev.length + cur.length,
              seq: ref.slice(prev.alleleStart, prev.alleleStart + prev.length + cur.length),
              readStart: prev.readStart, readEnd: prev.readEnd, coupled: false }
          : { type: "I", alleleStart: prev.alleleStart, length: prev.length + cur.length, seq: prev.seq + cur.seq,
              readStart: prev.readStart, readEnd: cur.readEnd, coupled: false };
        continue; // re-normalize the merge against the event before it
      }
      if (prev.type !== cur.type) {
        if (prev.orig) placed[placed.length - 1] = { ...prev.orig, coupled: true, orig: prev.orig };
        else placed[placed.length - 1] = { ...prev, coupled: true };
        cur = cur.orig ? { ...cur.orig, coupled: true, orig: cur.orig } : { ...cur, coupled: true };
      }
      break;
    }
    placed.push(cur);
  }
  return placed;
}

const overlapsWindow = (e: RawEvent, win: Window) =>
  e.type === "I" ? e.alleleStart >= win.start && e.alleleStart <= win.end
                 : e.alleleStart < win.end && e.alleleStart + e.length > win.start;

/** Footprint events of `read` vs allele `a` inside junction window `win` (allele indices, half-open). */
export function extractEvents(aln: Alignment, read: string, a: AlleleLike, win: Window): FootprintEvent[] {
  const placed = place(rawEvents(aln, read, a.seq), a.seq, read);
  const out: FootprintEvent[] = [];
  const emit = (e: RawEvent, coupled: boolean) => {
    const anchor = genomicAnchor(a, e.type === "I" ? e.alleleStart - 1 : e.alleleStart);
    const { type, alleleStart, length, seq, readStart, readEnd } = e;
    out.push({ type, alleleStart, length, seq, readStart, readEnd, ...anchor,
      pipelineRepresentable: anchor.gposOffset === 0, coupled });
  };
  placed.forEach((e, n) => {
    if (e.coupled) {
      const partnerIn = [placed[n - 1], placed[n + 1]].some((q) => q?.coupled && overlapsWindow(q, win));
      if (overlapsWindow(e, win) || partnerIn) emit(e, true);
      return;
    }
    const ceil = n + 1 < placed.length ? placed[n + 1]!.alleleStart : a.seq.length;
    // Equivalent placements are the contiguous starts [e.alleleStart, R]; pick the leftmost that overlaps.
    const lo = e.type === "I" ? win.start : win.start - e.length + 1;
    const hi = e.type === "I" ? win.end : win.end - 1;
    let cur: RawEvent = e;
    while (cur.alleleStart < lo) {
      const nxt = stepRight(cur, a.seq, ceil, read);
      if (!nxt) return;
      cur = nxt;
    }
    if (cur.alleleStart > hi) return;
    emit(cur, false);
  });
  return out;
}

/**
 * Read bases supporting an event over EVERY equivalent placement (an indel in a repeat can sit anywhere in it, so a
 * quality check on one placement alone could miss the bad base). Uses the same read-aware stepping as
 * normalization: walk left to the leftmost placement, then right until it stops (not past allele index `ceil`,
 * default ref.length). Insertion/substitution: [leftmost.readStart, rightmost.readEnd); deletion: the read bases
 * flanking the gap at every placement, [leftmost.readStart − 1, rightmost.readStart + 1). Unclamped.
 */
export function equivalentReadSpan(e: RawEvent, ref: string, read: string, ceil = ref.length): { start: number; end: number } {
  const rs = e.readStart ?? 0;
  if (e.type === "X") return { start: rs, end: e.readEnd ?? rs + 1 };
  const left = leftNormalize(e, ref, 0, read);
  let right: RawEvent = left;
  for (let nxt = stepRight(right, ref, ceil, read); nxt; nxt = stepRight(right, ref, ceil, read)) right = nxt;
  const l0 = left.readStart ?? rs, r0 = right.readStart ?? rs;
  return e.type === "D" ? { start: l0 - 1, end: r0 + 1 } : { start: l0, end: right.readEnd ?? r0 + e.length };
}

/** True when some event's position is not exactly expressible in the pipeline notation (gposOffset != 0). */
export const signatureIsApproximate = (events: Pick<FootprintEvent, "pipelineRepresentable">[]) =>
  events.some((e) => !e.pipelineRepresentable);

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
