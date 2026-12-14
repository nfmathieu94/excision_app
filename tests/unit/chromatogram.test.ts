import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";
import { mottTrim } from "@/core/trim";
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
  defaultView,
  traceScale,
  nudgeTrim,
  setTrimEdge,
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

const buf = readFileSync("tests/fixtures/abif/B_206_F_B07_061.ab1");
const fixture = parseAbif(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "B_206_F_B07_061.ab1");
const inkColumns = (pts: [number, number][], height: number) => pts.filter(([, y]) => y < height - 1).length;

describe("fractional view starts (regression: one Zoom + click blanked the traces)", () => {
  const t = synthesizeTrace("ACGT", { spacing: 10 });
  it("draws signal when view.start is fractional and zoomed out", () => {
    const g = chromatogramGeometry(t, { start: 0.5, end: 45.5 }, 20, 50);
    const all = g.paths.flatMap((p) => p.points);
    expect(inkColumns(all, 50)).toBeGreaterThan(0);
  });
  it("a zoomView of the fixture still has ink", () => {
    const v = zoomView({ start: 0, end: 2000 }, 1 / 1.5, viewExtent(fixture));
    expect(Number.isInteger(v.start)).toBe(false);
    const g = chromatogramGeometry(fixture, v, 1000, 160);
    for (const p of g.paths) expect(inkColumns(p.points, 160)).toBeGreaterThan(100);
  });
  it("zoomed-in interpolation reaches the top at a peak", () => {
    const g = chromatogramGeometry(t, { start: 5, end: 15 }, 100, 50);
    const a = g.paths.find((p) => p.base === "A")!.points;
    expect(a[50]![1]).toBeCloseTo(0, 5); // sample 10 = A peak
  });
});

describe("defaultView", () => {
  const trim = mottTrim(fixture.quals);
  for (const width of [1000, 375]) {
    it(`shows readable letters and the trim start at width ${width}`, () => {
      const v = defaultView(fixture, trim, width);
      const g = chromatogramGeometry(fixture, v, width, 160);
      expect(lettersFit(g.labels.length, width)).toBe(true);
      expect(g.labels.some((l) => l.index === trim.start)).toBe(true);
      expect(v.start).toBeGreaterThanOrEqual(0);
      expect(v.end).toBeLessThanOrEqual(viewExtent(fixture));
    });
  }
  it("caps the view at about 60 bases on very wide screens", () => {
    const g = chromatogramGeometry(fixture, defaultView(fixture, trim, 4000), 4000, 160);
    expect(g.labels.length).toBeLessThanOrEqual(62);
  });
});

describe("traceScale (stable vertical scale)", () => {
  const t = synthesizeTrace("ACGTACGT", { spacing: 10 });
  const trim = { start: 2, end: 6 };
  const withBlob = (() => {
    const A = Int16Array.from(t.channels.A);
    A[10] = 30000; // dye blob at base 0, outside the trim
    return { ...t, channels: { ...t.channels, A } };
  })();
  it("ignores a big blob outside the trimmed region", () => {
    expect(traceScale(withBlob, trim)).toBe(traceScale(t, trim));
    expect(traceScale(t, trim)).toBeCloseTo(1000, -1);
  });
  it("gives the same y for the same sample in two different views", () => {
    const scale = traceScale(withBlob, trim);
    const y = (start: number) => {
      const g = chromatogramGeometry(withBlob, { start, end: start + 40 }, 40, 50, scale);
      return g.paths.find((p) => p.base === "G")!.points[30 - start]![1]; // G peak at sample 30
    };
    expect(y(0)).toBeCloseTo(y(10), 5);
  });
  it("clips peaks taller than the scale at the top (y >= 0)", () => {
    const g = chromatogramGeometry(withBlob, { start: 0, end: 40 }, 40, 50, 1000);
    for (const p of g.paths) for (const [, yy] of p.points) expect(yy).toBeGreaterThanOrEqual(0);
  });
  it("falls back to all bases when the trim is empty", () => {
    expect(traceScale(t, { start: 0, end: 0 })).toBeGreaterThan(1);
  });
});

describe("trim editing", () => {
  it("nudgeTrim moves one edge and clamps to the read", () => {
    expect(nudgeTrim({ start: 3, end: 8 }, "start", -1, 10)).toEqual({ start: 2, end: 8 });
    expect(nudgeTrim({ start: 0, end: 8 }, "start", -1, 10)).toEqual({ start: 0, end: 8 });
    expect(nudgeTrim({ start: 3, end: 10 }, "end", 1, 10)).toEqual({ start: 3, end: 10 });
  });
  it("nudgeTrim keeps start < end", () => {
    expect(nudgeTrim({ start: 7, end: 8 }, "start", 1, 10)).toEqual({ start: 7, end: 8 });
    expect(nudgeTrim({ start: 7, end: 8 }, "end", -1, 10)).toEqual({ start: 7, end: 8 });
  });
  it("setTrimEdge places an edge at a boundary index, keeping start < end", () => {
    expect(setTrimEdge({ start: 3, end: 8 }, "start", 9, 10)).toEqual({ start: 7, end: 8 });
    expect(setTrimEdge({ start: 3, end: 8 }, "end", 1, 10)).toEqual({ start: 3, end: 4 });
    expect(setTrimEdge({ start: 3, end: 8 }, "end", 12, 10)).toEqual({ start: 3, end: 10 });
  });
  it("an empty trim can be opened by moving the end", () => {
    expect(nudgeTrim({ start: 0, end: 0 }, "end", 1, 10)).toEqual({ start: 0, end: 1 });
  });
});

describe("highlight span", () => {
  it("baseRangeToX works with a fractional, scrolled view", () => {
    const t = synthesizeTrace("ACGT", { spacing: 10 });
    expect(baseRangeToX(t, { start: 2, end: 3 }, { start: 10.5, end: 40.5 }, 60)).toEqual([29, 49]);
  });
});
