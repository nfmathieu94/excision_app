// Pure layout for the alignment view: one column per alignment step inside an allele window, ready to draw as
// monospace rows (allele / match marks / read / second-peak ratios). Indices are 0-based half-open; gpos is 1-based
// MSU7 (null for mPing bases and bases inserted by a parental variant).
//
// Column kinds:
// - match / mismatch: read base aligned to allele base;
// - insertion: read base absent from the allele (allele cell "-"); kept only when its insertion point lies strictly
//   inside the window (an insertion before the first or after the last window base is dropped);
// - deletion: allele base absent from the read (read cell "-");
// - uncovered: allele base inside the window that the local alignment does not reach (read cell " ").
import type { Alignment } from "./align";

export interface LayoutAllele {
  seq: string;
  gpos: (number | null)[];
  tsd: { start: number; end: number };
  element?: { start: number; end: number };
}

export interface LayoutRead {
  seq: string;
  /** Second-highest / highest peak ratio per read base (optional). */
  secondary?: number[];
}

export type ColumnKind = "match" | "mismatch" | "insertion" | "deletion" | "uncovered";

export interface AlignmentColumn {
  kind: ColumnKind;
  allele: string;
  read: string;
  alleleIndex: number | null;
  readIndex: number | null;
  gpos: number | null;
  inTsd: boolean;
  inElement: boolean;
  secondary: number | null;
}

export interface AlignmentLayout {
  columns: AlignmentColumn[];
  /** First / last genome coordinate shown (null when no column has one). */
  firstGpos: number | null;
  lastGpos: number | null;
  /** The read's aligned part begins / ends inside the window (bases beyond it are "uncovered"). */
  readStartsInside: boolean;
  readEndsInside: boolean;
}

type Win = { start: number; end: number };

const inSpan = (k: number, s?: Win) => s !== undefined && k >= s.start && k < s.end;

function alleleColumn(a: LayoutAllele, j: number, kind: ColumnKind, read: string, readIndex: number | null, sec: number | null): AlignmentColumn {
  return {
    kind, allele: a.seq[j] ?? "N", read, alleleIndex: j, readIndex, gpos: a.gpos[j] ?? null,
    inTsd: inSpan(j, a.tsd), inElement: inSpan(j, a.element), secondary: sec,
  };
}

export function alignmentRows(aln: Alignment, read: LayoutRead, allele: LayoutAllele, window: Win): AlignmentLayout {
  const lo = Math.max(0, window.start), hi = Math.min(allele.seq.length, window.end);
  const sec = (i: number) => read.secondary?.[i] ?? null;
  const cols: AlignmentColumn[] = [];
  for (let j = lo; j < Math.min(hi, aln.targetStart); j++) cols.push(alleleColumn(allele, j, "uncovered", " ", null, null));

  let i = aln.queryStart, j = aln.targetStart;
  for (const op of aln.ops) {
    if (op === "I") {
      if (j > lo && j < hi)
        cols.push({ kind: "insertion", allele: "-", read: read.seq[i] ?? "N", alleleIndex: null, readIndex: i, gpos: null,
          inTsd: false, inElement: false, secondary: sec(i) });
      i++;
      continue;
    }
    if (j >= lo && j < hi) {
      if (op === "M") {
        const r = read.seq[i] ?? "N";
        const same = r.toUpperCase() === (allele.seq[j] ?? "").toUpperCase();
        cols.push(alleleColumn(allele, j, same ? "match" : "mismatch", r, i, sec(i)));
      } else cols.push(alleleColumn(allele, j, "deletion", "-", null, null));
    }
    if (op === "M") i++;
    j++;
  }
  for (let k = Math.max(lo, aln.targetEnd); k < hi; k++) cols.push(alleleColumn(allele, k, "uncovered", " ", null, null));

  const g = cols.map((c) => c.gpos).filter((x): x is number => x !== null);
  return {
    columns: cols,
    firstGpos: g[0] ?? null,
    lastGpos: g[g.length - 1] ?? null,
    readStartsInside: aln.targetStart > lo,
    readEndsInside: aln.targetEnd < hi,
  };
}

/**
 * Allele window of ±flank bases around the junction. Empty allele (no element): around the TSD. Inserted allele:
 * around the left junction (TSD + element start), unless the alignment covers only the right element boundary.
 */
export function junctionWindow(allele: LayoutAllele, aln: Alignment | null, flank: number): Win {
  const L = allele.seq.length;
  const clamp = (s: number, e: number): Win => ({ start: Math.max(0, s), end: Math.min(L, e) });
  const left = clamp(allele.tsd.start - flank, allele.tsd.end + flank);
  const el = allele.element;
  if (!el || !aln) return left;
  const covers = (b: number) => aln.targetStart < b && aln.targetEnd > b;
  if (!covers(el.start) && covers(el.end)) return clamp(el.end - flank, el.end + flank);
  return left;
}

/** Trace base range (0-based half-open, forward trace) spanned by the read bases of the selected columns. */
export function traceRangeForColumns(
  columns: AlignmentColumn[],
  originalIndex: number[],
  pick: (c: AlignmentColumn) => boolean,
): { start: number; end: number } | null {
  let lo = Infinity, hi = -Infinity;
  for (const c of columns) {
    if (c.readIndex === null || !pick(c)) continue;
    const t = originalIndex[c.readIndex];
    if (t === undefined) continue;
    lo = Math.min(lo, t);
    hi = Math.max(hi, t);
  }
  return lo <= hi ? { start: lo, end: hi + 1 } : null;
}
