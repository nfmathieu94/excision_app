/**
 * Local pairwise alignment: Smith-Waterman with affine gaps (Gotoh).
 *
 * Read = query, expected allele = target. Coordinates are 0-based half-open.
 * Ops: M = aligned pair (match or mismatch), I = query (read) base absent from target,
 * D = target (allele) base absent from query. A gap of length k costs gapOpen + (k-1)*gapExtend.
 * Comparison is case-insensitive; any pair involving a non-ACGT character (N, IUPAC, "-") scores 0.
 *
 * Determinism / tie-breaking (all ties resolved the same way every run):
 * - Best cell: the first maximum in row-major order (smallest query end, then smallest target end).
 * - Cell value: stop (0) > diagonal > I-gap (E) > D-gap (F); a candidate replaces the current one only if
 *   strictly greater. Traceback walks from the end, so preferring the diagonal places gaps at their
 *   leftmost equivalent position (left-normalized indels in repeats/homopolymers).
 * - Gap open vs extend: open wins ties.
 *
 * Memory: scores use three rolling rows (O(m)); traceback uses one byte per cell ((n+1)*(m+1) bytes,
 * ~1.3 MB for a 900 x 1,436 alignment).
 */

export interface Scoring { match: number; mismatch: number; gapOpen: number; gapExtend: number }
export const DEFAULT_SCORING: Scoring = { match: 2, mismatch: -3, gapOpen: 5, gapExtend: 2 };
export type Op = "M" | "I" | "D";
export interface Alignment {
  score: number; queryStart: number; queryEnd: number; targetStart: number; targetEnd: number;
  ops: Op[]; cigar: string;
}

/** Largest DP matrix ((n+1)*(m+1) cells) localAlign accepts: 50 M cells = 50 MB of traceback bytes. */
export const MAX_ALIGN_CELLS = 50_000_000;

/** Throw RangeError unless match > 0, mismatch <= 0 and gapOpen >= gapExtend >= 0 (all finite). */
export function validateScoring(s: Scoring): void {
  const { match, mismatch, gapOpen, gapExtend } = s;
  if (![match, mismatch, gapOpen, gapExtend].every(Number.isFinite))
    throw new RangeError(`Scoring values must be finite numbers: ${JSON.stringify(s)}`);
  if (!(match > 0)) throw new RangeError(`Scoring.match must be > 0 (got ${match})`);
  if (!(mismatch <= 0)) throw new RangeError(`Scoring.mismatch must be <= 0 (got ${mismatch})`);
  if (!(gapExtend >= 0)) throw new RangeError(`Scoring.gapExtend must be >= 0 (got ${gapExtend})`);
  if (!(gapOpen >= gapExtend))
    throw new RangeError(`Scoring.gapOpen must be >= gapExtend (got ${gapOpen} < ${gapExtend})`);
}

const NEG = -1e15;
/** Traceback byte layout: bits 0-1 = H source (0 stop, 1 diag, 2 E, 3 F); bit 2 = E extends; bit 3 = F extends. */
const H_DIAG = 1, H_E = 2, H_F = 3, H_MASK = 3, E_EXT = 4, F_EXT = 8;

/** Encode a sequence as 0-3 for A/C/G/T (any case) and 4 for anything else. */
function encode(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i) | 0x20; // ASCII lowercase
    out[i] = c === 97 ? 0 : c === 99 ? 1 : c === 103 ? 2 : c === 116 ? 3 : 4;
  }
  return out;
}

export function localAlign(query: string, target: string, s: Scoring = DEFAULT_SCORING): Alignment {
  validateScoring(s);
  const n = query.length, m = target.length, W = m + 1;
  const cells = (n + 1) * W;
  if (cells > MAX_ALIGN_CELLS)
    throw new RangeError(
      `Alignment too large: ${n} x ${m} needs ${cells} cells (limit ${MAX_ALIGN_CELLS}); trim the read or target.`,
    );
  const q = encode(query), t = encode(target);
  const { match, mismatch, gapOpen, gapExtend } = s;

  // prevH/curH: H for rows i-1 and i. eCol[j]: E for column j at the most recent row (updated in place).
  let prevH = new Float64Array(W), curH = new Float64Array(W);
  const eCol = new Float64Array(W).fill(NEG);
  const tb = new Uint8Array(cells); // row 0 and column 0 stay 0 = stop

  let best = 0, bi = 0, bj = 0;
  for (let i = 1; i <= n; i++) {
    const qc = q[i - 1]!;
    let f = NEG; // F for the current cell's left neighbour in this row
    curH[0] = 0;
    const rowOff = i * W;
    for (let j = 1; j <= m; j++) {
      let ptr = 0;
      // E: gap in target (consumes query) — from the cell above.
      const eOpen = prevH[j]! - gapOpen, eExt = eCol[j]! - gapExtend;
      let e: number;
      if (eOpen >= eExt) e = eOpen; else { e = eExt; ptr |= E_EXT; }
      eCol[j] = e;
      // F: gap in query (consumes target) — from the cell to the left.
      const fOpen = curH[j - 1]! - gapOpen, fExt = f - gapExtend;
      if (fOpen >= fExt) f = fOpen; else { f = fExt; ptr |= F_EXT; }

      const tc = t[j - 1]!;
      const sub = qc > 3 || tc > 3 ? 0 : qc === tc ? match : mismatch;
      let h = 0, src = 0;
      const d = prevH[j - 1]! + sub;
      if (d > h) { h = d; src = H_DIAG; }
      if (e > h) { h = e; src = H_E; }
      if (f > h) { h = f; src = H_F; }
      curH[j] = h;
      tb[rowOff + j] = ptr | src;
      if (h > best) { best = h; bi = i; bj = j; }
    }
    const tmp = prevH; prevH = curH; curH = tmp;
  }

  // Traceback. Every cell with H > 0 has a non-zero source, and gap chains on an optimal path always start
  // from a cell with H > 0 (a gap opened from H = 0 is negative and cannot beat the 0 floor), so the walk
  // ends exactly at the first H-state cell whose source is "stop" (row 0 / column 0 cells are all stop).
  const ops: Op[] = [];
  let i = bi, j = bj;
  let state: 0 | 1 | 2 = 0; // 0 = H, 1 = E (emitting I), 2 = F (emitting D)
  while (i > 0 && j > 0) {
    const p = tb[i * W + j]!;
    if (state === 0) {
      const src = p & H_MASK;
      if (src === 0) break;
      if (src === H_DIAG) { ops.push("M"); i--; j--; }
      else state = src === H_E ? 1 : 2; // same cell, now in the gap matrix
    } else if (state === 1) {
      ops.push("I");
      if (!(p & E_EXT)) state = 0; // this cell's E opened from H of the cell above
      i--;
    } else {
      ops.push("D");
      if (!(p & F_EXT)) state = 0; // this cell's F opened from H of the cell to the left
      j--;
    }
  }
  ops.reverse();
  return { score: best, queryStart: i, queryEnd: bi, targetStart: j, targetEnd: bj, ops, cigar: toCigar(ops) };
}

export function toCigar(ops: readonly Op[]): string {
  let out = "", run = 0, prev: Op | null = null;
  for (const o of ops) {
    if (o === prev) run++;
    else { if (prev) out += `${run}${prev}`; prev = o; run = 1; }
  }
  return prev ? out + `${run}${prev}` : "";
}
