import { describe, expect, it } from "vitest";
import {
  baseBoundary,
  baseRangeToX,
  chromatogramGeometry,
  clampView,
  nearestBoundary,
  pickHandle,
  sampleToX,
  traceLength,
  viewExtent,
  lettersFit,
  xToSample,
  zoomView,
} from "@/core/chromatogram";
import { synthesizeTrace } from "@/core/synthetic";

describe("chromatogramGeometry", () => {
  const t = synthesizeTrace("ACGT", { spacing: 10 }); // peaks 10,20,30,40; length 50
  const g = chromatogramGeometry(t, { start: 0, end: 50 }, 100, 50);
  it("has one path per channel with one point per pixel column", () => {
    expect(g.paths.map((p) => p.base).sort()).toEqual(["A", "C", "G", "T"]);
    expect(g.paths[0]!.points).toHaveLength(100);
  });
  it("puts the tallest peak at the top", () => {
    const a = g.paths.find((p) => p.base === "A")!;
    expect(Math.min(...a.points.map(([, y]) => y))).toBeCloseTo(0, 0);
  });
  it("positions base labels at peak x", () => {
    expect(g.labels.map((l) => [l.base, l.x])).toEqual([
      ["A", 20],
      ["C", 40],
      ["G", 60],
      ["T", 80],
    ]);
  });
  it("only labels bases inside the view", () => {
    expect(chromatogramGeometry(t, { start: 15, end: 35 }, 40, 50).labels.map((l) => l.base)).toEqual(["C", "G"]);
  });
  it("gives each label a quality fraction in [0, 1] for the grey bars", () => {
    const q = synthesizeTrace("ACGT", { spacing: 10, quals: [0, 30, 60, 90] });
    const labels = chromatogramGeometry(q, { start: 0, end: 50 }, 100, 50).labels;
    expect(labels.map((l) => l.qualFrac)).toEqual([0, 0.5, 1, 1]);
  });
  it("interpolates smoothly when zoomed in past one sample per pixel (no staircase)", () => {
    // 10 samples over 100 px: neighbouring columns inside one sample must differ on a slope.
    const z = chromatogramGeometry(t, { start: 5, end: 15 }, 100, 50);
    const a = z.paths.find((p) => p.base === "A")!.points;
    expect(a[10]![1]).not.toBe(a[11]![1]);
  });
  it("handles a zero-width canvas without throwing", () => {
    expect(chromatogramGeometry(t, { start: 0, end: 50 }, 0, 50).paths[0]!.points).toEqual([]);
  });
  it("handles very wide canvases without exceeding the call stack", () => {
    const big = chromatogramGeometry(t, { start: 0, end: 50 }, 200_000, 50);
    expect(big.paths[0]!.points).toHaveLength(200_000);
  });
});

describe("coordinate helpers", () => {
  const t = synthesizeTrace("ACGT", { spacing: 10 }); // peaks 10,20,30,40; length 50
  it("traceLength is the channel length", () => {
    expect(traceLength(t)).toBe(50);
  });
  it("sampleToX / xToSample are inverses", () => {
    const view = { start: 10, end: 30 };
    expect(sampleToX(view, 200, 20)).toBe(100);
    expect(xToSample(view, 200, 100)).toBe(20);
  });
  it("baseBoundary sits midway between peaks; the outer boundaries are half a spacing beyond the end peaks", () => {
    expect([0, 1, 2, 3, 4].map((i) => baseBoundary(t, i))).toEqual([5, 15, 25, 35, 45]);
  });
  it("outer boundaries are clamped to the trace", () => {
    const one = synthesizeTrace("A", { spacing: 10 }); // single peak at 10, length 20
    expect([baseBoundary(one, 0), baseBoundary(one, 1)]).toEqual([0, 20]);
  });
  it("viewExtent stops shortly after the last base instead of at the (often empty) trace end", () => {
    const padded = { ...t, channels: { A: new Int16Array(5000), C: new Int16Array(5000), G: new Int16Array(5000), T: new Int16Array(5000) } };
    expect(viewExtent(padded)).toBe(55); // last boundary 45 + one spacing
    expect(viewExtent(t)).toBe(50); // never past the trace end
  });
  it("nearestBoundary snaps a sample position to the closest base boundary index", () => {
    expect(nearestBoundary(t, 3)).toBe(0);
    expect(nearestBoundary(t, 14)).toBe(1);
    expect(nearestBoundary(t, 27)).toBe(2);
    expect(nearestBoundary(t, 49)).toBe(4);
  });
  it("baseRangeToX converts a half-open base range to a pixel span", () => {
    expect(baseRangeToX(t, { start: 1, end: 3 }, { start: 0, end: 50 }, 100)).toEqual([30, 70]);
  });
  it("lettersFit is false when base letters would overlap", () => {
    expect(lettersFit(10, 100, 9)).toBe(true);
    expect(lettersFit(12, 100, 9)).toBe(false);
  });
  it("pickHandle returns the handle under the pointer within tolerance", () => {
    expect(pickHandle(52, 50, 120, 6)).toBe("start");
    expect(pickHandle(117, 50, 120, 6)).toBe("end");
    expect(pickHandle(85, 50, 120, 6)).toBeNull();
  });
  it("pickHandle picks the closer handle when both are in range", () => {
    expect(pickHandle(53, 50, 54, 6)).toBe("end");
  });
});

describe("view helpers", () => {
  it("clampView keeps the span and stays inside the trace", () => {
    expect(clampView({ start: -20, end: 80 }, 500)).toEqual({ start: 0, end: 100 });
    expect(clampView({ start: 450, end: 550 }, 500)).toEqual({ start: 400, end: 500 });
  });
  it("clampView shows the whole trace when the span is larger than it", () => {
    expect(clampView({ start: 10, end: 900 }, 500)).toEqual({ start: 0, end: 500 });
  });
  it("zoomView zooms about the centre and clamps", () => {
    expect(zoomView({ start: 100, end: 300 }, 0.5, 1000)).toEqual({ start: 150, end: 250 });
    expect(zoomView({ start: 0, end: 200 }, 2, 1000)).toEqual({ start: 0, end: 400 });
  });
  it("zoomView never zooms in below a minimum span", () => {
    const v = zoomView({ start: 100, end: 110 }, 0.1, 1000, 8);
    expect(v.end - v.start).toBe(8);
  });
});
