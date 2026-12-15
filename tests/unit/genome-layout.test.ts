import { describe, expect, it } from "vitest";
import {
  formatBp,
  formatTick,
  genomeLayout,
  MIN_SPAN,
  niceStep,
  packRows,
  panView,
  rulerTicks,
  siteView,
  wholeView,
  zoomView,
  type View,
} from "@/core/genomeLayout";
import type { Region, RegionGene, Transcript } from "@/core/schema";

type Iv = [number, number];
function tx(id: string, parts: Partial<Omit<Transcript, "id">> = {}): Transcript {
  const exons = parts.exons ?? [];
  return {
    id,
    start: parts.start ?? exons[0]?.[0] ?? 1,
    end: parts.end ?? exons.at(-1)?.[1] ?? 1,
    exons,
    cds: parts.cds ?? [],
    fivePrimeUtr: parts.fivePrimeUtr ?? [],
    threePrimeUtr: parts.threePrimeUtr ?? [],
    introns: parts.introns ?? [],
  };
}
const EX: Iv[] = [[10000, 10500], [15000, 20000]];
const coding = (id: string) =>
  tx(id, { exons: EX, cds: [[10100, 10500], [15000, 19800]], fivePrimeUtr: [[10000, 10099]], threePrimeUtr: [[19801, 20000]], introns: [[10501, 14999]] });
const plus: RegionGene = { id: "LOC_P", strand: "+", start: 10000, end: 20000, transcripts: [coding("LOC_P.1"), coding("LOC_P.2")] };
const ncrna: RegionGene = {
  id: "LOC_N",
  strand: "-",
  start: 30000,
  end: 31000,
  transcripts: [tx("LOC_N.1", { exons: [[30000, 30300], [30800, 31000]], introns: [[30301, 30799]] })],
};
const region: Region = {
  locusId: "Chr1:25000-25002",
  chrom: "Chr1",
  assembly: "MSU7",
  regionStart: 15000,
  regionEnd: 35002,
  site: { start: 25000, end: 25002 },
  genes: [plus, ncrna],
};
const BOUNDS: View = { start: region.regionStart, end: region.regionEnd };

describe("view helpers", () => {
  it("whole region and site views", () => {
    expect(wholeView(region)).toEqual(BOUNDS);
    const v = siteView(region, 2000);
    expect(v.end - v.start + 1).toBe(2000);
    expect(v.start <= 25000 && v.end >= 25002).toBe(true);
  });

  it("zoom in halves the span around the centre and never goes below MIN_SPAN", () => {
    const v = zoomView({ start: 20001, end: 24000 }, 2, BOUNDS);
    expect(v.end - v.start + 1).toBe(2000);
    expect(Math.abs((v.start + v.end) / 2 - 22000.5)).toBeLessThanOrEqual(1);
    let z: View = BOUNDS;
    for (let i = 0; i < 30; i++) z = zoomView(z, 2, BOUNDS);
    expect(z.end - z.start + 1).toBe(MIN_SPAN);
  });

  it("zoom out is clamped to the region", () => {
    expect(zoomView({ start: 15000, end: 16000 }, 0.5, BOUNDS).start).toBe(15000);
    expect(zoomView(BOUNDS, 0.5, BOUNDS)).toEqual(BOUNDS);
  });

  it("zoom keeps a given anchor position fixed", () => {
    const v = zoomView({ start: 20001, end: 24000 }, 2, BOUNDS, 21000);
    expect(v.start).toBeLessThan(21000);
    expect(v.end).toBeGreaterThan(21000);
    expect(v.end - v.start + 1).toBe(2000);
  });

  it("pan shifts the view and stops at the region edges", () => {
    expect(panView({ start: 20000, end: 21000 }, 500, BOUNDS)).toEqual({ start: 20500, end: 21500 });
    expect(panView({ start: 20000, end: 21000 }, -99999, BOUNDS)).toEqual({ start: 15000, end: 16000 });
    expect(panView({ start: 20000, end: 21000 }, 99999, BOUNDS)).toEqual({ start: 34002, end: 35002 });
  });
});

describe("ruler", () => {
  it("nice steps are 1, 2 or 5 times a power of ten", () => {
    expect(niceStep(20000, 5)).toBe(5000);
    expect(niceStep(20000, 10)).toBe(2000);
    expect(niceStep(1000, 4)).toBe(500);
    expect(niceStep(100, 10)).toBe(10);
    expect(niceStep(7, 10)).toBe(1);
  });

  it("formats coordinates in bp or kb", () => {
    expect(formatBp(27685185)).toBe("27,685,185");
    expect(formatTick(15212000, 1000)).toBe("15,212 kb");
    expect(formatTick(15212500, 500)).toBe("15,212,500");
  });

  it("ticks lie inside the view, on multiples of the step, at least the minimum spacing apart", () => {
    const ticks = rulerTicks({ start: 15000, end: 35002 }, 800, 80);
    expect(ticks.length).toBeGreaterThanOrEqual(4);
    expect(ticks.length).toBeLessThanOrEqual(10);
    const step = ticks[1]!.pos - ticks[0]!.pos;
    for (const t of ticks) {
      expect(t.pos % step).toBe(0);
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x).toBeLessThanOrEqual(800);
    }
    expect(ticks[1]!.x - ticks[0]!.x).toBeGreaterThanOrEqual(80);
  });
});

describe("packRows", () => {
  it("puts non-overlapping intervals on one row and overlapping ones on new rows", () => {
    expect(packRows([{ start: 1, end: 10 }, { start: 5, end: 20 }, { start: 30, end: 40 }], 0)).toEqual([0, 1, 0]);
    expect(packRows([{ start: 1, end: 10 }, { start: 11, end: 20 }], 5)).toEqual([0, 1]);
  });
});

describe("genomeLayout", () => {
  const width = 1000;
  const view: View = { start: 15000, end: 34999 }; // 20 kb, 50 bp per pixel

  it("one track per gene, transcripts stacked, ordered by position", () => {
    const L = genomeLayout(region, view, width);
    expect(L.tracks.map((t) => t.geneId)).toEqual(["LOC_P", "LOC_N"]);
    expect(L.tracks[0]!.rows).toHaveLength(2); // two overlapping isoforms
    expect(L.tracks[0]!.rows[0]!.transcripts[0]!.id).toBe("LOC_P.1");
    expect(L.tracks[1]!.y).toBeGreaterThan(L.tracks[0]!.y + L.tracks[0]!.height - 1);
    expect(L.height).toBeGreaterThanOrEqual(L.tracks[1]!.y + L.tracks[1]!.height);
  });

  it("CDS is thicker than UTRs; non-coding exons are drawn as exons; features are clipped to the view", () => {
    const L = genomeLayout(region, view, width);
    const t = L.tracks[0]!.rows[0]!.transcripts[0]!;
    const types = t.blocks.map((b) => b.type);
    expect(types).toContain("CDS");
    expect(types).toContain("three_prime_UTR");
    expect(types).not.toContain("five_prime_UTR"); // 10,000-10,099 is left of the view
    const cds = t.blocks.find((b) => b.type === "CDS")!;
    const utr = t.blocks.find((b) => b.type === "three_prime_UTR")!;
    expect(cds.h).toBeGreaterThan(utr.h);
    expect(cds.x).toBe(0); // CDS 15,000-19,800 starts at the view's left edge
    expect(cds.w).toBeCloseTo((19800 - 15000 + 1) / 20000 * width, 5);
    expect(cds.start).toBe(15000);
    const nc = L.tracks[1]!.rows[0]!.transcripts[0]!;
    expect(nc.blocks.map((b) => b.type)).toEqual(["exon", "exon"]);
  });

  it("introns carry chevrons pointing along the strand", () => {
    const L = genomeLayout(region, { start: 10000, end: 20000 }, width);
    const t = L.tracks[0]!.rows[0]!.transcripts[0]!;
    expect(t.introns).toHaveLength(1);
    const i = t.introns[0]!;
    expect(i.chevrons.length).toBeGreaterThan(3);
    for (const c of i.chevrons) expect(c > i.x1 && c < i.x2).toBe(true);
    expect(L.tracks[0]!.strand).toBe("+");
    const nc = genomeLayout(region, { start: 29900, end: 31100 }, width).tracks[1]!;
    expect(nc.strand).toBe("-");
    expect(nc.rows[0]!.transcripts[0]!.introns[0]!.chevrons.length).toBeGreaterThan(0);
  });

  it("marks the site and whether it is in view", () => {
    const L = genomeLayout(region, view, width);
    expect(L.site.visible).toBe(true);
    expect(L.site.x).toBeCloseTo(((25000 + 25003) / 2 - 15000) / 20000 * width, 5);
    expect(L.site.label).toBe("Chr1:25,000–25,002"); // multi-base sites show their range
    const ref = genomeLayout({ ...region, site: { start: 25000, end: 25429 } }, view, width);
    expect(ref.site.label).toBe("Chr1:25,000–25,429");
    expect(genomeLayout({ ...region, site: { start: 25000, end: 25000 } }, view, width).site.label).toBe("Chr1:25,000");
    const off = genomeLayout(region, { start: 15000, end: 16000 }, width);
    expect(off.site.visible).toBe(false);
  });

  it("genes outside the view keep their track but say which side they are on", () => {
    const L = genomeLayout(region, { start: 22000, end: 24000 }, width);
    expect(L.tracks.map((t) => t.offside)).toEqual(["left", "right"]);
    expect(L.tracks[0]!.rows[0]!.transcripts[0]!.blocks).toHaveLength(0);
  });

  it("a region without genes has no tracks", () => {
    const L = genomeLayout({ ...region, genes: [] }, view, width);
    expect(L.tracks).toHaveLength(0);
    expect(L.height).toBeGreaterThan(0);
  });
});
