import { describe, expect, it } from "vitest";
import { localAlign, type Alignment } from "@/core/align";
import { alignmentRows, junctionTraceRange, junctionWindow, traceRangeForColumns, type LayoutAllele } from "@/core/alignmentLayout";

// Allele: 10 bases, TSD at [4, 7), genome positions 101..110.
const allele = (seq = "ACGTTAAGCA"): LayoutAllele => ({
  seq,
  gpos: Array.from(seq, (_, i) => 101 + i),
  tsd: { start: 4, end: 7 },
});
const aln = (p: Partial<Alignment> & Pick<Alignment, "ops">): Alignment => ({
  score: 0, queryStart: 0, queryEnd: 0, targetStart: 0, targetEnd: 0, cigar: "", ...p,
});

describe("alignmentRows", () => {
  it("lays out matches, mismatches, insertions and deletions column by column", () => {
    // allele ACGTTAAGCA; read has G for allele G at index 2 -> C, an inserted G before allele index 6, and lacks allele index 8 (C)
    const a = allele();
    const read = "ACCTTAGAGA";
    const ops = ["M", "M", "M", "M", "M", "M", "I", "M", "M", "D", "M"] as const;
    const layout = alignmentRows(
      aln({ queryStart: 0, queryEnd: 10, targetStart: 0, targetEnd: 10, ops: [...ops] }),
      { seq: read, secondary: Array.from(read, (_, i) => i / 10) },
      a,
      { start: 0, end: 10 },
    );
    const kinds = layout.columns.map((c) => c.kind);
    expect(kinds).toEqual(["match", "match", "mismatch", "match", "match", "match", "insertion", "match", "match", "deletion", "match"]);
    expect(layout.columns.map((c) => c.read).join("")).toBe("ACCTTAGAG-A");
    expect(layout.columns.map((c) => c.allele).join("")).toBe("ACGTTA-AGCA");
    const ins = layout.columns[6]!;
    expect(ins).toMatchObject({ allele: "-", read: "G", alleleIndex: null, readIndex: 6, gpos: null, secondary: 0.6 });
    const del = layout.columns[9]!;
    expect(del).toMatchObject({ read: "-", allele: "C", readIndex: null, alleleIndex: 8, gpos: 109 });
    expect(layout.columns.filter((c) => c.inTsd).map((c) => c.alleleIndex)).toEqual([4, 5, 6]);
    expect(layout).toMatchObject({ firstGpos: 101, lastGpos: 110 });
  });

  it("restricts to the window and marks allele bases the read does not reach", () => {
    const a = allele();
    // read covers allele [2, 8) only
    const layout = alignmentRows(
      aln({ queryStart: 0, queryEnd: 6, targetStart: 2, targetEnd: 8, ops: Array(6).fill("M") }),
      { seq: "GTTAAG" },
      a,
      { start: 1, end: 9 },
    );
    expect(layout.columns.map((c) => c.alleleIndex)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(layout.columns[0]).toMatchObject({ kind: "uncovered", read: " ", readIndex: null });
    expect(layout.columns[7]).toMatchObject({ kind: "uncovered" });
    expect(layout.columns.slice(1, 7).every((c) => c.kind === "match")).toBe(true);
    expect(layout).toMatchObject({ firstGpos: 102, lastGpos: 109, readStartsInside: true, readEndsInside: true });
  });

  it("drops insertions at the window edges and clamps the window to the allele", () => {
    const a = allele();
    const read = "TACGTTAAGCA"; // extra T before allele index 0 would be clipped by a local alignment anyway
    const layout = alignmentRows(
      aln({ queryStart: 0, queryEnd: 11, targetStart: 0, targetEnd: 10, ops: ["M", "M", "I", ...Array(8).fill("M")] }),
      { seq: read },
      a,
      { start: 2, end: 50 },
    );
    expect(layout.columns.every((c) => c.kind !== "insertion")).toBe(true);
    expect(layout.columns.map((c) => c.alleleIndex)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("marks element bases and agrees with a real alignment", () => {
    const seq = "GATTACAGGCTTAACCGGTTAAGG";
    const a: LayoutAllele = { seq, gpos: Array.from(seq, (_, i) => (i >= 10 && i < 14 ? null : 1000 + i)), tsd: { start: 7, end: 10 }, element: { start: 10, end: 14 } };
    const read = "TTACAGGCTTAACCGGTTAA";
    const r = localAlign(read, seq);
    const layout = alignmentRows(r, { seq: read }, a, { start: 0, end: seq.length });
    const covered = layout.columns.filter((c) => c.kind !== "uncovered");
    expect(covered.every((c) => c.kind === "match")).toBe(true);
    expect(layout.columns.filter((c) => c.inElement).map((c) => c.alleleIndex)).toEqual([10, 11, 12, 13]);
    expect(layout.columns.find((c) => c.alleleIndex === 10)!.gpos).toBeNull();
    // Both TSD copies are marked: the left one (allele.tsd) and the one right after the element.
    expect(layout.columns.filter((c) => c.inTsd).map((c) => c.alleleIndex)).toEqual([7, 8, 9, 14, 15, 16]);
  });
});

describe("junctionWindow", () => {
  it("centres on the TSD of an empty allele", () => {
    const a = allele("A".repeat(200));
    expect(junctionWindow({ ...a, tsd: { start: 100, end: 103 } }, null, 60)).toEqual({ start: 40, end: 163 });
  });

  it("clamps at the allele ends", () => {
    expect(junctionWindow(allele(), null, 60)).toEqual({ start: 0, end: 10 });
  });

  it("uses the element boundary the alignment covers on an inserted allele", () => {
    const seq = "C".repeat(1000);
    const a: LayoutAllele = { seq, gpos: Array(1000).fill(null), tsd: { start: 297, end: 300 }, element: { start: 300, end: 730 } };
    const right = aln({ targetStart: 650, targetEnd: 900, ops: [] });
    expect(junctionWindow(a, right, 60)).toEqual({ start: 670, end: 790 });
    const left = aln({ targetStart: 200, targetEnd: 400, ops: [] });
    expect(junctionWindow(a, left, 60)).toEqual({ start: 237, end: 360 });
    // Nothing covers either boundary: left junction (TSD-centred).
    expect(junctionWindow(a, aln({ targetStart: 400, targetEnd: 600, ops: [] }), 60)).toEqual({ start: 237, end: 360 });
    // Only the flank beyond the right boundary is aligned: show the right junction (nearest boundary).
    expect(junctionWindow(a, aln({ targetStart: 750, targetEnd: 950, ops: [] }), 60)).toEqual({ start: 670, end: 790 });
    expect(junctionWindow(a, aln({ targetStart: 0, targetEnd: 280, ops: [] }), 60)).toEqual({ start: 237, end: 360 });
  });
});

describe("traceRangeForColumns", () => {
  it("maps read indices of selected columns to a trace base range", () => {
    const layout = alignmentRows(
      aln({ queryStart: 0, queryEnd: 10, targetStart: 0, targetEnd: 10, ops: Array(10).fill("M") }),
      { seq: "ACGTTAAGCA" },
      allele(),
      { start: 0, end: 10 },
    );
    // Reverse read: read index k came from trace base 50 - k.
    const originalIndex = Array.from({ length: 10 }, (_, k) => 50 - k);
    expect(traceRangeForColumns(layout.columns, originalIndex, (c) => c.inTsd)).toEqual({ start: 44, end: 47 });
    expect(traceRangeForColumns(layout.columns, originalIndex, () => false)).toBeNull();
  });
});

describe("junctionTraceRange", () => {
  const big = (): LayoutAllele => {
    const seq = "ACGTACGTACGTAAACGTACGTACGT"; // 26 bases, TSD at [12, 15)
    return { seq, gpos: Array.from(seq, (_, i) => 1 + i), tsd: { start: 12, end: 15 } };
  };
  const identity = Array.from({ length: 40 }, (_, k) => k);

  it("covers the TSD read bases plus pad bases each side", () => {
    const a = big();
    const layout = alignmentRows(aln({ queryStart: 0, queryEnd: 26, targetStart: 0, targetEnd: 26, ops: Array(26).fill("M") }), { seq: a.seq }, a, { start: 0, end: 26 });
    expect(junctionTraceRange(layout.columns, identity, 2)).toEqual({ start: 10, end: 17 });
  });

  it("reaches past a deletion that removes the TSD and its neighbours", () => {
    const a = big();
    // read lacks allele [9, 18): 9 M, 9 D, 8 M
    const ops = [...Array(9).fill("M"), ...Array(9).fill("D"), ...Array(8).fill("M")];
    const read = a.seq.slice(0, 9) + a.seq.slice(18);
    const layout = alignmentRows(aln({ queryStart: 0, queryEnd: 17, targetStart: 0, targetEnd: 26, ops }), { seq: read }, a, { start: 0, end: 26 });
    expect(junctionTraceRange(layout.columns, identity, 2)).toEqual({ start: 7, end: 11 });
  });

  it("is null when the read does not reach the TSD", () => {
    const a = big();
    const layout = alignmentRows(aln({ queryStart: 0, queryEnd: 8, targetStart: 0, targetEnd: 8, ops: Array(8).fill("M") }), { seq: a.seq.slice(0, 8) }, a, { start: 0, end: 26 });
    expect(junctionTraceRange(layout.columns, identity, 2)).toBeNull();
  });
});
