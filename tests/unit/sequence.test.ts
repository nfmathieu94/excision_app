import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";
import { orientRead, reverseComplement, SECONDARY_PEAK_WINDOW, secondaryPeakRatios } from "@/core/sequence";
import { synthesizeTrace } from "@/core/synthetic";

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
  it("uses a +/-2 sample window around each called peak", () => expect(SECONDARY_PEAK_WINDOW).toBe(2));
  it("detects a secondary peak offset by 2 samples from the primary", () => {
    const t = synthesizeTrace("ACGTACGT", { mixedAt: { 3: "A" }, mixedFraction: 0.5, mixedOffset: 2 });
    const r = secondaryPeakRatios(t);
    expect(r[3]).toBeCloseTo(0.5, 1);
    expect(r[2]).toBeLessThan(0.05);
  });
  it("clamps the window at the trace bounds", () => {
    const t = synthesizeTrace("AC", { spacing: 1, sigma: 0.3 });
    const r = secondaryPeakRatios(t);
    expect(r).toHaveLength(2);
    for (const v of r) expect(Number.isFinite(v)).toBe(true);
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
  });
  it("reverses per-base quals and secondary ratios with the bases", () => {
    const m = synthesizeTrace("AACCGGTTA", {
      quals: [10, 11, 12, 13, 14, 15, 16, 17, 18],
      mixedAt: { 2: "T" },
      mixedFraction: 0.5,
    });
    const r = orientRead(m, { start: 1, end: 5 }, "reverse");
    expect(r.originalIndex).toEqual([4, 3, 2, 1]);
    expect(r.quals).toEqual([14, 13, 12, 11]);
    // original index 2 (the mixed base) sits at reversed position 2
    expect(r.secondary[2]).toBeCloseTo(0.5, 1);
    for (const k of [0, 1, 3]) expect(r.secondary[k]).toBeLessThan(0.05);
    const f = orientRead(m, { start: 1, end: 5 }, "forward");
    expect(f.quals).toEqual([11, 12, 13, 14]);
    expect(f.secondary[1]).toBeCloseTo(0.5, 1);
  });
  it("normalises non-IUPAC characters to N on forward as on reverse", () => {
    const m = synthesizeTrace("AXrC");
    expect(orientRead(m, { start: 0, end: 4 }, "forward").seq).toBe("ANRC");
    expect(orientRead(m, { start: 0, end: 4 }, "reverse").seq).toBe("GYNT");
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

describe("secondaryPeakRatios on the real fixture", () => {
  const buf = readFileSync("tests/fixtures/abif/B_206_F_B07_061.ab1");
  const t = parseAbif(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "B_206_F_B07_061.ab1");
  it("secondary peak ratios: one per base, all in [0, 1]", () => {
    const r = secondaryPeakRatios(t);
    expect(r).toHaveLength(371);
    for (const v of r) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});
