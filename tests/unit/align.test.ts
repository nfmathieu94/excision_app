import { describe, expect, it } from "vitest";
import { localAlign, DEFAULT_SCORING, toCigar, type Alignment, type Scoring } from "@/core/align";
import { reverseComplement } from "@/core/sequence";
import { makeRng, mutate, randomDna, randomInt } from "../helpers/random-seq";

const isACGT = (c: string | undefined) => c === "A" || c === "C" || c === "G" || c === "T";

/** Re-score an alignment from its ops and coordinates (independent of the DP). */
function rescore(q: string, t: string, a: Alignment, s: Scoring = DEFAULT_SCORING): number {
  let i = a.queryStart, j = a.targetStart, score = 0, prev: string | null = null;
  for (const op of a.ops) {
    if (op === "M") {
      const qc = q[i++], tc = t[j++];
      score += !isACGT(qc) || !isACGT(tc) ? 0 : qc === tc ? s.match : s.mismatch;
    } else {
      score -= op === prev ? s.gapExtend : s.gapOpen;
      if (op === "I") i++;
      else j++;
    }
    prev = op;
  }
  expect(i).toBe(a.queryEnd);
  expect(j).toBe(a.targetEnd);
  return score;
}

/** Textbook full-matrix Gotoh local score (no traceback), used as an oracle for the optimal score. */
function referenceScore(q: string, t: string, s: Scoring = DEFAULT_SCORING): number {
  const n = q.length, m = t.length, NEG = -1e9;
  const H = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const E = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(NEG));
  const F = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(NEG));
  let best = 0;
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      E[i]![j] = Math.max(H[i - 1]![j]! - s.gapOpen, E[i - 1]![j]! - s.gapExtend);
      F[i]![j] = Math.max(H[i]![j - 1]! - s.gapOpen, F[i]![j - 1]! - s.gapExtend);
      const qc = q[i - 1], tc = t[j - 1];
      const sub = !isACGT(qc) || !isACGT(tc) ? 0 : qc === tc ? s.match : s.mismatch;
      H[i]![j] = Math.max(0, H[i - 1]![j - 1]! + sub, E[i]![j]!, F[i]![j]!);
      best = Math.max(best, H[i]![j]!);
    }
  return best;
}

describe("localAlign", () => {
  it("finds an exact substring", () => {
    const a = localAlign("GATTACA", "CCCCGATTACACCCC");
    expect(a).toMatchObject({ queryStart: 0, queryEnd: 7, targetStart: 4, targetEnd: 11, cigar: "7M" });
    expect(a.score).toBe(7 * DEFAULT_SCORING.match);
  });
  it("opens one gap for a 3-bp deletion in the query", () => {
    const t = "ACGTTGCAAGCTTACGGATCCATGCATGCAAGG";
    const q = t.slice(0, 15) + t.slice(18);
    const a = localAlign(q, t);
    expect(a.cigar).toBe("15M3D15M");
    expect(a.score).toBe(30 * 2 - DEFAULT_SCORING.gapOpen - 2 * DEFAULT_SCORING.gapExtend);
  });
  it("reports an insertion in the query", () => {
    const t = "ACGTTGCAAGCTTACGGATCCATGCATGCAAGG";
    const q = t.slice(0, 16) + "TTAC" + t.slice(16);
    expect(localAlign(q, t).cigar).toBe("16M4I17M");
  });
  it("scores N as neutral", () => {
    const a = localAlign("GATNACA", "GATTACA");
    expect(a.cigar).toBe("7M");
    expect(a.score).toBe(6 * DEFAULT_SCORING.match);
  });
  it("handles an insertion and a deletion in the same read", () => {
    const t = "ACGTTGCAAGCTTACGGATCCATGCATGCAAGGTCAGTCCGAATGCTAGC";
    // delete t[12..15) ("TAC") and insert "GG" after t[34]
    const q = t.slice(0, 12) + t.slice(15, 35) + "GG" + t.slice(35);
    const a = localAlign(q, t);
    expect(a.cigar).toBe("12M3D20M2I15M");
    expect(rescore(q, t, a)).toBe(a.score);
  });
  it("places a gap in a homopolymer at its leftmost position (left-normalized)", () => {
    const t = "ACGTCAGTGCAAAACGTAGCTGCATGC";
    const q = t.slice(0, 10) + t.slice(11); // one A removed from the AAAA run starting at t[10]
    expect(localAlign(q, t).cigar).toBe("10M1D16M");
  });
  it("does not align a reverse-complemented read well (orientation is the caller's job)", () => {
    const rng = makeRng(7);
    const t = randomDna(1000, rng);
    const read = t.slice(300, 700);
    const fwd = localAlign(read, t).score;
    const rc = localAlign(reverseComplement(read), t).score;
    expect(fwd).toBe(400 * DEFAULT_SCORING.match);
    expect(rc).toBeLessThan(0.1 * fwd);
  });
  it("returns score 0 and no ops for empty inputs", () => {
    for (const [q, t] of [["", "ACGT"], ["ACGT", ""], ["", ""]] as const) {
      const a = localAlign(q, t);
      expect(a).toMatchObject({ score: 0, ops: [], cigar: "", queryStart: 0, queryEnd: 0, targetStart: 0, targetEnd: 0 });
    }
  });
  it("returns score 0 and no ops when nothing matches", () => {
    expect(localAlign("AAAA", "CCCC")).toMatchObject({ score: 0, ops: [], cigar: "" });
    expect(localAlign("NNNN", "ACGT")).toMatchObject({ score: 0, ops: [], cigar: "" });
  });
  it("finds a single 26-bp deletion in a read against a 1-kb random target", () => {
    const rng = makeRng(2026);
    const t = randomDna(1000, rng);
    const q = t.slice(200, 500) + t.slice(526, 850);
    const a = localAlign(q, t);
    // t[499] === t[525], so the equivalent left-normalized placement starts the gap one base earlier.
    expect(a.cigar).toBe("299M26D325M");
    expect(a.ops.filter((o) => o === "D")).toHaveLength(26);
    expect(a).toMatchObject({ queryStart: 0, queryEnd: q.length, targetStart: 200, targetEnd: 850 });
  });
  it("is case-insensitive", () => {
    expect(localAlign("gattaca", "CCCCGATTACACCCC")).toMatchObject({ score: 14, cigar: "7M", targetStart: 4 });
  });
  it("score recomputed from ops equals aln.score and the optimal score (50 seeded random pairs)", () => {
    const rng = makeRng(42);
    for (let k = 0; k < 50; k++) {
      const t = randomDna(randomInt(40, 160, rng), rng);
      const start = randomInt(0, t.length - 20, rng);
      let q = mutate(t.slice(start, randomInt(start + 20, t.length, rng)), 0.08, rng);
      // random small indels
      const nIndels = randomInt(0, 3, rng);
      for (let x = 0; x < nIndels; x++) {
        const p = randomInt(0, q.length, rng);
        q = rng() < 0.5 ? q.slice(0, p) + randomDna(randomInt(1, 5, rng), rng) + q.slice(p) : q.slice(0, p) + q.slice(p + randomInt(1, 5, rng));
      }
      if (rng() < 0.2) q = randomDna(q.length, rng); // some unrelated pairs
      const a = localAlign(q, t);
      expect(rescore(q, t, a)).toBe(a.score);
      expect(a.score).toBe(referenceScore(q, t));
      expect(toCigar(a.ops)).toBe(a.cigar);
      if (a.ops.length > 0) {
        expect(a.ops[0]).toBe("M");
        expect(a.ops[a.ops.length - 1]).toBe("M");
      }
    }
  });
  it("aligns a 900-bp read to a 1,436-bp allele in < 500 ms", () => {
    const rng = makeRng(1);
    const t = randomDna(1436, rng);
    const q = mutate(t.slice(300, 1200), 0.02, rng);
    localAlign(q, t); // warm up JIT
    const t0 = performance.now();
    const a = localAlign(q, t);
    const ms = performance.now() - t0;
    expect(a.queryEnd - a.queryStart).toBeGreaterThan(850);
    expect(ms).toBeLessThan(500);
  });
});
