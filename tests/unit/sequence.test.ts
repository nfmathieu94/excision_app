import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";
import { orientRead, reverseComplement, secondaryPeakRatios } from "@/core/sequence";
import { synthesizeTrace } from "@/core/synthetic";
import { mottTrim } from "@/core/trim";

describe("reverseComplement", () => {
  it("handles IUPAC and N", () => expect(reverseComplement("ACGTRYN")).toBe("NRYACGT"));
  it("uppercases and maps unknown characters to N", () => expect(reverseComplement("acgx")).toBe("NCGT"));
});

describe("secondaryPeakRatios", () => {
  it("is ~0 for clean peaks and ~fraction for mixed peaks", () => {
    const t = synthesizeTrace("ACGTACGT", { mixedAt: { 3: "A" }, mixedFraction: 0.5 });
    const r = secondaryPeakRatios(t);
    expect(r[0]).toBeLessThan(0.05);
    expect(r[3]).toBeCloseTo(0.5, 1);
  });
});

describe("orientRead", () => {
  const t = synthesizeTrace("AACCGGTTA", { qual: 30 });
  it("forward keeps order within trim", () => {
    const r = orientRead(t, { start: 1, end: 5 }, "forward");
    expect(r.seq).toBe("ACCG");
    expect(r.originalIndex).toEqual([1, 2, 3, 4]);
  });
  it("reverse complements and reverses metadata", () => {
    const r = orientRead(t, { start: 1, end: 5 }, "reverse");
    expect(r.seq).toBe("CGGT");
    expect(r.originalIndex).toEqual([4, 3, 2, 1]);
    expect(r.quals).toEqual([30, 30, 30, 30]);
    expect(r.secondary).toHaveLength(4);
  });
  it("complements IUPAC base calls on reverse", () => {
    const m = synthesizeTrace("ARKN");
    expect(orientRead(m, { start: 0, end: 4 }, "reverse").seq).toBe("NMYT");
  });
  it("returns an empty read for an empty trim range", () => {
    const r = orientRead(t, { start: 0, end: 0 }, "reverse");
    expect(r.seq).toBe("");
    expect(r.originalIndex).toEqual([]);
  });
  it("clamps an out-of-range trim to the read", () => {
    const r = orientRead(t, { start: 7, end: 99 }, "forward");
    expect(r.seq).toBe("TA");
    expect(r.originalIndex).toEqual([7, 8]);
  });
});

describe("read helpers on the real fixture", () => {
  const buf = readFileSync("tests/fixtures/abif/B_206_F_B07_061.ab1");
  const t = parseAbif(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "B_206_F_B07_061.ab1");
  it("Mott trim keeps a non-empty range inside the read", () => {
    const { start, end } = mottTrim(t.quals);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeLessThanOrEqual(371);
    expect(end).toBeGreaterThan(start);
  });
  it("secondary peak ratios: one per base, all in [0, 1]", () => {
    const r = secondaryPeakRatios(t);
    expect(r).toHaveLength(371);
    for (const v of r) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});
