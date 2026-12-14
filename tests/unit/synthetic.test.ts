import { describe, expect, it } from "vitest";
import { synthesizeTrace } from "@/core/synthetic";

describe("synthesizeTrace", () => {
  it("places one peak per base on the right channel", () => {
    const t = synthesizeTrace("ACG", { spacing: 10 });
    expect(t.peaks).toEqual([10, 20, 30]);
    expect(t.channels.A[10]!).toBeGreaterThan(t.channels.C[10]!);
    expect(t.channels.G[30]!).toBeGreaterThan(t.channels.A[30]!);
  });
  it("clamps summed intensities to the Int16 range instead of wrapping", () => {
    const t = synthesizeTrace("A", { height: 30000, mixedAt: { 0: "A" }, mixedFraction: 1 });
    expect(t.channels.A[t.peaks[0]!]).toBe(32767);
  });
  it("draws full peaks with a non-integer sigma", () => {
    const t = synthesizeTrace("A", { spacing: 12, sigma: 2.3 });
    expect(t.channels.A[12]).toBe(1000);
    expect(t.channels.A[11]!).toBeGreaterThan(0);
  });
  it("fills default qualities", () => {
    expect(synthesizeTrace("AC").quals).toEqual([40, 40]);
  });
});

describe("synthesizeTrace mixedOffset", () => {
  it("shifts the secondary peak by mixedOffset samples", () => {
    const t = synthesizeTrace("A", { spacing: 12, mixedAt: { 0: "C" }, mixedFraction: 0.5, mixedOffset: 2 });
    expect(t.channels.C[14]).toBe(500);
    expect(t.channels.C[12]!).toBeLessThan(500);
    expect(t.channels.A[12]).toBe(1000);
  });
});
