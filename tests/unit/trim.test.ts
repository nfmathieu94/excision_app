import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";
import { DEFAULT_TRIM_CUTOFF, mottTrim } from "@/core/trim";

describe("mottTrim", () => {
  it("defaults to the phred/Staden/Biopython error-probability cutoff 0.05", () =>
    expect(DEFAULT_TRIM_CUTOFF).toBe(0.05));
  it("keeps the high-quality core", () => {
    // cutoff 0.01: Q40 adds +0.0099 (x5 = 0.0495); Q12 adds -0.0531, so the best run is [3, 8).
    const q = [5, 8, 10, 40, 40, 40, 40, 40, 12, 6, 40, 3, 2];
    expect(mottTrim(q, 0.01)).toEqual({ start: 3, end: 8 });
  });
  it("returns empty range for all-bad reads", () => {
    expect(mottTrim([2, 3, 4], 0.01)).toEqual({ start: 0, end: 0 });
    expect(mottTrim([2, 3, 4])).toEqual({ start: 0, end: 0 });
  });
  it("returns empty range for an empty read", () => {
    expect(mottTrim([])).toEqual({ start: 0, end: 0 });
  });
  it("keeps the whole read when every base is good", () => {
    expect(mottTrim([30, 35, 40])).toEqual({ start: 0, end: 3 });
  });
  it("is more permissive at the default 0.05 than at 0.01", () => {
    // Q12 (p = 0.063) costs -0.013 at 0.05 instead of -0.053, so the run continues to the next Q40.
    const q = [5, 8, 10, 40, 40, 40, 40, 40, 12, 6, 40, 3, 2];
    expect(mottTrim(q)).toEqual({ start: 3, end: 8 });
    expect(mottTrim([40, 40, 40, 12, 40, 40, 40])).toEqual({ start: 0, end: 7 });
  });
});

describe("mottTrim on the real fixture (B_206_F_B07_061.ab1, 371 bases)", () => {
  const buf = readFileSync("tests/fixtures/abif/B_206_F_B07_061.ab1");
  const t = parseAbif(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "B_206_F_B07_061.ab1");
  it("cutoff 0.01 keeps [37, 138)", () => expect(mottTrim(t.quals, 0.01)).toEqual({ start: 37, end: 138 }));
  it("default cutoff 0.05 keeps [19, 229)", () => {
    // Cross-checked independently by the Task 11 reviewer (19-229).
    expect(mottTrim(t.quals)).toEqual({ start: 19, end: 229 });
  });
});
