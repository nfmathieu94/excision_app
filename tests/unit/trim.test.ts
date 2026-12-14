import { describe, expect, it } from "vitest";
import { mottTrim } from "@/core/trim";

describe("mottTrim", () => {
  it("keeps the high-quality core", () => {
    // cutoff 0.01: Q40 adds +0.0099 (x5 = 0.0495); Q12 adds -0.0531, so the best run is [3, 8).
    const q = [5, 8, 10, 40, 40, 40, 40, 40, 12, 6, 40, 3, 2];
    expect(mottTrim(q, 20)).toEqual({ start: 3, end: 8 });
  });
  it("returns empty range for all-bad reads", () => {
    expect(mottTrim([2, 3, 4], 20)).toEqual({ start: 0, end: 0 });
  });
  it("returns empty range for an empty read", () => {
    expect(mottTrim([])).toEqual({ start: 0, end: 0 });
  });
  it("keeps the whole read when every base is good", () => {
    expect(mottTrim([30, 35, 40])).toEqual({ start: 0, end: 3 });
  });
});
