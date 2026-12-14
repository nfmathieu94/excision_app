import { describe, expect, it } from "vitest";
import { extractEvents, leftNormalize, toSignature, readIntervalForTarget, signatureIsApproximate } from "@/core/events";
import { localAlign, type Alignment, type Op } from "@/core/align";

const allele = { seq: "ACGTTGCAAGCTTAAGGATCCATGCATGCAAGG", gpos: Array.from({ length: 33 }, (_, i) => 1001 + i) };

/** Hand-built alignment from an op string ("MMMDDMM"), for edge cases localAlign never produces. */
function aln(ops: string, queryStart = 0, targetStart = 0): Alignment {
  const o = Array.from(ops) as Op[];
  const q = o.filter((x) => x !== "D").length, t = o.filter((x) => x !== "I").length;
  return { score: 0, queryStart, queryEnd: queryStart + q, targetStart, targetEnd: targetStart + t, ops: o, cigar: "" };
}
const brief = (ev: { type: string; alleleStart: number; length: number; seq: string }[]) =>
  ev.map((e) => [e.type, e.alleleStart, e.length, e.seq]);

describe("extractEvents", () => {
  it("finds a deletion inside the window, in genomic coordinates", () => {
    const read = allele.seq.slice(0, 12) + allele.seq.slice(15);
    const a = localAlign(read, allele.seq);
    const ev = extractEvents(a, read, allele, { start: 8, end: 20 });
    expect(ev.map((e) => [e.type, e.genomicPos, e.length])).toEqual([["D", 1013, 3]]);
  });
  it("ignores events outside the window", () => {
    const read = allele.seq.slice(0, 3) + "A" + allele.seq.slice(4);
    const a = localAlign(read, allele.seq);
    expect(extractEvents(a, read, allele, { start: 10, end: 20 })).toEqual([]);
  });
  it("reports a substitution with the read base, its genomic position and read index", () => {
    const read = allele.seq.slice(0, 15) + "C" + allele.seq.slice(16); // allele[15] = G
    const ev = extractEvents(localAlign(read, allele.seq), read, allele, { start: 10, end: 20 });
    expect(ev).toEqual([expect.objectContaining({ type: "X", alleleStart: 15, length: 1, seq: "C", genomicPos: 1016, readStart: 15, readEnd: 16 })]);
  });
  it("ignores N in the read (no substitution called)", () => {
    const read = allele.seq.slice(0, 15) + "N" + allele.seq.slice(16);
    expect(extractEvents(localAlign(read, allele.seq), read, allele, { start: 10, end: 20 })).toEqual([]);
  });
  it("places an insertion at the genomic position of the base BEFORE it", () => {
    const read = allele.seq.slice(0, 16) + "CC" + allele.seq.slice(16); // between G(15) and G(16)
    const ev = extractEvents(localAlign(read, allele.seq), read, allele, { start: 10, end: 20 });
    expect(ev).toEqual([expect.objectContaining({ type: "I", alleleStart: 16, seq: "CC", genomicPos: 1016, readStart: 16, readEnd: 18 })]);
  });
  it("keeps a deletion immediately followed by an insertion as two events", () => {
    // allele 0..4 match, delete 5..6, insert 2 read bases, then match.
    const read = allele.seq.slice(0, 5) + "AA" + allele.seq.slice(7, 20);
    const ev = extractEvents(aln("MMMMMDDII" + "M".repeat(13)), read, allele, { start: 0, end: 20 });
    expect(brief(ev)).toEqual([["D", 5, 2, "GC"], ["I", 7, 2, "AA"]]);
    expect(ev.map((e) => e.genomicPos)).toEqual([1006, 1007]);
  });

  describe("window edges", () => {
    // Insertion "C" after allele index p; the allele has no C next to these points that would let it shift.
    const ref = "TTTTTTTTTTAGAGAGAGAGTTTTTTTTTT"; // no C anywhere
    const a2 = { seq: ref, gpos: Array.from({ length: ref.length }, (_, i) => 101 + i) };
    const win = { start: 10, end: 20 };
    const insAt = (p: number) => {
      const read = ref.slice(0, p) + "C" + ref.slice(p);
      return extractEvents(aln("M".repeat(p) + "I" + "M".repeat(ref.length - p)), read, a2, win);
    };
    it("counts insertions at win.start and win.end (just outside the first/last window base)", () => {
      expect(brief(insAt(10))).toEqual([["I", 10, 1, "C"]]);
      expect(brief(insAt(20))).toEqual([["I", 20, 1, "C"]]);
    });
    it("drops insertions one base further out", () => {
      expect(insAt(9)).toEqual([]);
      expect(insAt(21)).toEqual([]);
    });
    it("keeps deletions/substitutions that overlap the window by one base, drops ones that only touch it", () => {
      const del = (p: number, n: number) =>
        extractEvents(aln("M".repeat(p) + "D".repeat(n) + "M".repeat(ref.length - p - n)), ref.slice(0, p) + ref.slice(p + n), a2, win);
      expect(brief(del(18, 3))).toEqual([["D", 18, 3, "AGT"]]); // 18..21 overlaps the last window base (19)
      expect(del(20, 2)).toEqual([]);
      expect(brief(del(9, 2))).toEqual([["D", 9, 2, "TA"]]);
      expect(del(7, 2)).toEqual([]);
    });
  });

  describe("normalization inside extractEvents", () => {
    it("does not shift a deletion out of the window: reports the leftmost placement that still overlaps it", () => {
      const ref = "GGAAAAAACCGTCAGT";
      const a2 = { seq: ref, gpos: Array.from({ length: ref.length }, (_, i) => 1 + i) };
      const read = ref.slice(0, 6) + ref.slice(8); // delete AA at 6..8 (equivalent to 2..4 .. 6..8)
      const ev = extractEvents(aln("MMMMMMDD" + "M".repeat(8)), read, a2, { start: 5, end: 12 });
      expect(brief(ev)).toEqual([["D", 4, 2, "AA"]]);
      expect(ev[0]!.genomicPos).toBe(5);
      expect([ev[0]!.readStart, ev[0]!.readEnd]).toEqual([4, 4]);
    });
    it("keeps a repeat deletion aligned left of the window when an equivalent placement overlaps it", () => {
      const ref = "GCAAAAAACCGTCAGT"; // A run at 2..7
      const a2 = { seq: ref, gpos: Array.from({ length: ref.length }, (_, i) => 1 + i) };
      const read = ref.slice(0, 2) + ref.slice(4);
      const ev = extractEvents(aln("MMDD" + "M".repeat(12)), read, a2, { start: 7, end: 12 });
      expect(brief(ev)).toEqual([["D", 6, 2, "AA"]]);
    });
    it("fully left-normalizes inside the window and shifts read coordinates with it", () => {
      const ref = "GTCGTCAAAAGTCGTCAG";
      const a2 = { seq: ref, gpos: Array.from({ length: ref.length }, (_, i) => 1 + i) };
      const read = ref.slice(0, 8) + "A" + ref.slice(8); // A inserted mid-run, aligned at 8
      const ev = extractEvents(aln("M".repeat(8) + "I" + "M".repeat(10)), read, a2, { start: 0, end: 18 });
      expect(brief(ev)).toEqual([["I", 6, 1, "A"]]);
      expect([ev[0]!.readStart, ev[0]!.readEnd, ev[0]!.genomicPos]).toEqual([6, 7, 6]);
    });
    it("does not shift an indel through an adjacent substitution", () => {
      const ref = "GTCGTCAAAAGTCGTCAG";
      const a2 = { seq: ref, gpos: Array.from({ length: ref.length }, (_, i) => 1 + i) };
      // X at 7 (A->G), then delete A at 8: the deletion must not slide left past the substitution.
      const read = ref.slice(0, 7) + "G" + ref.slice(9);
      const ev = extractEvents(aln("M".repeat(8) + "D" + "M".repeat(9)), read, a2, { start: 0, end: 18 });
      expect(brief(ev)).toEqual([["X", 7, 1, "G"], ["D", 8, 1, "A"]]);
    });
  });

  describe("null gpos", () => {
    // Allele with two variant-inserted bases (gpos null) after index 9 (gpos 1010).
    const seq = "ACGTACGTCA" + "TT" + "GCATGCAGCA";
    const gpos = [...Array.from({ length: 10 }, (_, i) => 1001 + i), null, null, ...Array.from({ length: 10 }, (_, i) => 1011 + i)];
    const a2 = { seq, gpos };
    it("an event at a null-gpos base uses the nearest coordinate to the left plus an offset", () => {
      const read = seq.slice(0, 11) + "G" + seq.slice(12); // X at index 11 (null)
      const ev = extractEvents(aln("M".repeat(seq.length)), read, a2, { start: 5, end: 18 });
      expect(ev).toEqual([expect.objectContaining({ type: "X", alleleStart: 11, genomicPos: 1010, gposOffset: 2 })]);
    });
    it("a deletion spanning the null-gpos bases starts at the anchor base when it starts there", () => {
      const read = seq.slice(0, 9) + seq.slice(12); // delete "ATT" at 9..12
      const ev = extractEvents(aln("M".repeat(9) + "DDD" + "M".repeat(10)), read, a2, { start: 5, end: 18 });
      expect(ev).toEqual([expect.objectContaining({ type: "D", alleleStart: 9, length: 3, genomicPos: 1010, gposOffset: 0 })]);
    });
    it("a deletion starting on a null-gpos base keeps an offset from its anchor", () => {
      const read = seq.slice(0, 10) + seq.slice(12); // delete "TT" (both null)
      const ev = extractEvents(aln("M".repeat(10) + "DD" + "M".repeat(10)), read, a2, { start: 5, end: 18 });
      expect(ev).toEqual([expect.objectContaining({ type: "D", alleleStart: 10, length: 2, genomicPos: 1010, gposOffset: 1 })]);
    });
    it("an insertion at allele index 0 anchors on the first base with offset -1", () => {
      const read = "G" + allele.seq;
      const ev = extractEvents(aln("I" + "M".repeat(allele.seq.length)), read, allele, { start: 0, end: 5 });
      expect(ev).toEqual([expect.objectContaining({ type: "I", alleleStart: 0, genomicPos: 1001, gposOffset: -1 })]);
    });
    it("events in a repeated-coordinate TSD copy anchor on a base whose coordinate is unique to it", () => {
      // inserted-allele layout: TSD (gpos 11..13), 4 null element bases, TSD again (11..13), flank 14..
      const s = "GGGGGGGGGG" + "TAA" + "CCCC" + "TAA" + "GGGGG";
      const g = [...Array.from({ length: 13 }, (_, i) => 1 + i), null, null, null, null, 11, 12, 13, 14, 15, 16, 17, 18];
      const read = s.slice(0, 18) + "C" + s.slice(19); // X on the right TSD copy's middle base (gpos 12, index 18)
      const ev = extractEvents(aln("M".repeat(s.length)), read, { seq: s, gpos: g }, { start: 15, end: 22 });
      expect(ev).toEqual([expect.objectContaining({ alleleStart: 18, genomicPos: 13, gposOffset: 6 })]);
    });
  });

  describe("several indels in one repeat run (sequential placement)", () => {
    const ref = "GCGAAAAAACGTCG"; // A run at 3..8
    const a2 = { seq: ref, gpos: Array.from({ length: ref.length }, (_, i) => 1 + i) };
    it("two 1-bp deletions in a run merge into one 2-bp deletion instead of losing a base", () => {
      const read = ref.slice(0, 4) + ref.slice(5, 7) + ref.slice(8); // delete A4 and A7
      const ops = aln("MMMMDMMDMMMMMM");
      expect(brief(extractEvents(ops, read, a2, { start: 7, end: 12 }))).toEqual([["D", 6, 2, "AA"]]);
      expect(brief(extractEvents(ops, read, a2, { start: 0, end: 14 }))).toEqual([["D", 3, 2, "AA"]]);
    });
    it("two insertions in a run merge into one", () => {
      const read = ref.slice(0, 4) + "A" + ref.slice(4, 7) + "A" + ref.slice(7);
      const ev = extractEvents(aln("MMMMIMMMIMMMMMMM"), read, a2, { start: 0, end: 14 });
      expect(brief(ev)).toEqual([["I", 3, 2, "AA"]]);
      expect([ev[0]!.readStart, ev[0]!.readEnd]).toEqual([3, 5]);
    });
    it("a deletion then an insertion of the same base in a run: both kept at the aligner placement, marked coupled", () => {
      const read = ref.slice(0, 4) + ref.slice(5, 7) + "A" + ref.slice(7); // == ref
      const ops = aln("MMMMDMMIMMMMMMM");
      const ev = extractEvents(ops, read, a2, { start: 7, end: 12 });
      expect(brief(ev)).toEqual([["D", 4, 1, "A"], ["I", 7, 1, "A"]]);
      expect(ev.map((e) => e.coupled)).toEqual([true, true]);
      expect(brief(extractEvents(ops, read, a2, { start: 0, end: 14 }))).toEqual([["D", 4, 1, "A"], ["I", 7, 1, "A"]]);
    });
    it("an insertion then a deletion of the same base in a run: same rule", () => {
      const read = ref.slice(0, 4) + "A" + ref.slice(4, 7) + ref.slice(8);
      const ev = extractEvents(aln("MMMMIMMMDMMMMMM"), read, a2, { start: 0, end: 14 });
      expect(brief(ev)).toEqual([["I", 4, 1, "A"], ["D", 7, 1, "A"]]);
      expect(ev.map((e) => e.coupled)).toEqual([true, true]);
    });
    it("uncoupled events are not marked", () => {
      const read = ref.slice(0, 4) + ref.slice(5);
      expect(extractEvents(aln("MMMMDMMMMMMMMM"), read, a2, { start: 0, end: 14 })[0]!.coupled).toBe(false);
    });
  });

  describe("insertion right-shift is validated against the read", () => {
    const ref = "TTGCAAAAGCTT"; // A run at 4..7
    const a2 = { seq: ref, gpos: Array.from({ length: ref.length }, (_, i) => 1 + i) };
    const win = { start: 6, end: 12 };
    it("shifts an insertion right into the window through matching read bases", () => {
      const read = ref.slice(0, 4) + "A" + ref.slice(4);
      const ev = extractEvents(aln("MMMMI" + "M".repeat(8)), read, a2, win);
      expect(brief(ev)).toEqual([["I", 6, 1, "A"]]);
      expect([ev[0]!.readStart, ev[0]!.readEnd]).toEqual([6, 7]);
    });
    it("does not shift it through a read N (the read base there is unknown)", () => {
      const read = ref.slice(0, 4) + "A" + ref[4] + "N" + ref.slice(6);
      expect(extractEvents(aln("MMMMI" + "M".repeat(8)), read, a2, win)).toEqual([]);
    });
  });

  describe("pipeline representability", () => {
    const s = "GGGGGGGGGG" + "TAA" + "CCCC" + "TAA" + "GGGGG";
    const g = [...Array.from({ length: 13 }, (_, i) => 1 + i), null, null, null, null, 11, 12, 13, 14, 15, 16, 17, 18];
    it("a deletion on the right TSD copy is not representable; the signature is approximate", () => {
      const read = s.slice(0, 18) + s.slice(19); // delete the right TSD copy's middle base (index 18, gpos 12)
      const ev = extractEvents(aln("M".repeat(18) + "D" + "M".repeat(6)), read, { seq: s, gpos: g }, { start: 15, end: 22 });
      expect(ev).toEqual([expect.objectContaining({ type: "D", alleleStart: 18, genomicPos: 13, gposOffset: 6, pipelineRepresentable: false })]);
      expect(signatureIsApproximate(ev)).toBe(true);
    });
    it("ordinary events are representable", () => {
      const read = allele.seq.slice(0, 12) + allele.seq.slice(15);
      const ev = extractEvents(localAlign(read, allele.seq), read, allele, { start: 8, end: 20 });
      expect(ev[0]!.pipelineRepresentable).toBe(true);
      expect(signatureIsApproximate(ev)).toBe(false);
      expect(signatureIsApproximate([])).toBe(false);
    });
  });
});

describe("leftNormalize", () => {
  it("shifts a deletion left through a repeat", () => {
    expect(leftNormalize({ type: "D", alleleStart: 5, length: 2, seq: "AA" }, "CCCAAAAGG")).toMatchObject({ alleleStart: 3, seq: "AA" });
  });
  it("shifts an insertion left through a repeat", () => {
    expect(leftNormalize({ type: "I", alleleStart: 7, length: 2, seq: "AA" }, "CCCAAAAGG")).toMatchObject({ alleleStart: 3, seq: "AA" });
  });
  it("rotates an insertion's sequence through a dinucleotide repeat", () => {
    expect(leftNormalize({ type: "I", alleleStart: 7, length: 2, seq: "AG" }, "CCCAGAGTT")).toMatchObject({ alleleStart: 3, seq: "AG" });
  });
  it("stops at index 0", () => {
    expect(leftNormalize({ type: "D", alleleStart: 2, length: 1, seq: "A" }, "AAAAC")).toMatchObject({ alleleStart: 0 });
    expect(leftNormalize({ type: "I", alleleStart: 3, length: 1, seq: "A" }, "AAAC")).toMatchObject({ alleleStart: 0, seq: "A" });
  });
  it("stops at an explicit floor", () => {
    expect(leftNormalize({ type: "D", alleleStart: 5, length: 2, seq: "AA" }, "CCCAAAAGG", 4)).toMatchObject({ alleleStart: 4 });
  });
  it("leaves substitutions alone", () => {
    const x = { type: "X" as const, alleleStart: 4, length: 1, seq: "A" };
    expect(leftNormalize(x, "CCCCCC")).toEqual(x);
  });
});

describe("toSignature", () => {
  it("uses pipeline notation in genomic order", () => {
    expect(toSignature([
      { type: "I", genomicPos: 1020, length: 2, seq: "GT" },
      { type: "D", genomicPos: 1013, length: 3, seq: "TTA" },
    ] as never)).toBe("1013_D_3-1020_I_GT");
    expect(toSignature([])).toBe("Perfect");
  });
  it("keeps the input order for events at the same genomic position", () => {
    expect(toSignature([
      { type: "X", genomicPos: 5, length: 1, seq: "A" },
      { type: "I", genomicPos: 5, length: 1, seq: "C" },
    ] as never)).toBe("5_X_A-5_I_C");
  });
});

describe("readIntervalForTarget", () => {
  it("maps an allele window to read indices", () => {
    const a = localAlign(allele.seq.slice(5, 30), allele.seq);
    expect(readIntervalForTarget(a, { start: 10, end: 20 })).toEqual({ start: 5, end: 15 });
  });
  it("returns an empty interval at the gap when the whole window is deleted in the read", () => {
    // read = allele[0..10) + allele[20..33): window 10..20 deleted; gap sits at read index 10.
    expect(readIntervalForTarget(aln("M".repeat(10) + "D".repeat(10) + "M".repeat(13)), { start: 10, end: 20 }))
      .toEqual({ start: 10, end: 10 });
    // same, but alignment starts at read index 3
    expect(readIntervalForTarget(aln("M".repeat(10) + "D".repeat(10) + "M".repeat(13), 3), { start: 10, end: 20 }))
      .toEqual({ start: 13, end: 13 });
  });
  it("includes read bases inserted at either window edge", () => {
    expect(readIntervalForTarget(aln("M".repeat(10) + "II" + "M".repeat(10) + "III" + "M".repeat(13)), { start: 10, end: 20 }))
      .toEqual({ start: 10, end: 25 });
  });
  it("returns an empty interval at the alignment edge when the window is not covered", () => {
    expect(readIntervalForTarget(aln("M".repeat(10), 2, 0), { start: 15, end: 20 })).toEqual({ start: 12, end: 12 });
    expect(readIntervalForTarget(aln("M".repeat(10), 2, 20), { start: 5, end: 10 })).toEqual({ start: 2, end: 2 });
  });
});
