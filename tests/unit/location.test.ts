import { describe, expect, it } from "vitest";
import { siteLocation } from "@/core/location";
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
function gene(id: string, strand: "+" | "-", start: number, end: number, transcripts: Transcript[] = []): RegionGene {
  return { id, strand, start, end, transcripts };
}
function region(genes: RegionGene[]): Region {
  return { locusId: "Chr1:50000-50002", chrom: "Chr1", assembly: "MSU7", regionStart: 1, regionEnd: 100000, site: { start: 50000, end: 50002 }, genes };
}
const at = (start: number, end = start + 2) => ({ start, end });

// Plus-strand gene 10,000-20,000: 5'UTR 10,000-10,099 | CDS 10,100-10,500 | intron 10,501-14,999 |
// CDS 15,000-19,800 | 3'UTR 19,801-20,000.
const PLUS_T: Iv[] = [[10000, 10500], [15000, 20000]];
const plus = gene("LOC_P", "+", 10000, 20000, [
  tx("LOC_P.1", { exons: PLUS_T, cds: [[10100, 10500], [15000, 19800]], fivePrimeUtr: [[10000, 10099]], threePrimeUtr: [[19801, 20000]], introns: [[10501, 14999]] }),
]);
// Minus-strand mirror: 5'UTR at the high end.
const minus = gene("LOC_M", "-", 10000, 20000, [
  tx("LOC_M.1", { exons: PLUS_T, cds: [[10200, 10500], [15000, 19900]], fivePrimeUtr: [[19901, 20000]], threePrimeUtr: [[10000, 10199]], introns: [[10501, 14999]] }),
]);

describe("siteLocation: inside genes", () => {
  it.each([
    ["CDS", at(10200), plus],
    ["five_prime_UTR", at(10010), plus],
    ["three_prime_UTR", at(19900), plus],
    ["intron", at(12000), plus],
    ["CDS", at(15500), minus],
    ["five_prime_UTR", at(19950), minus],
    ["three_prime_UTR", at(10050), minus],
    ["intron", at(12000), minus],
  ] as const)("%s at %o", (category, site, g) => {
    const r = siteLocation(region([g]), site);
    expect(r.category).toBe(category);
    expect(r.geneId).toBe(g.id);
    expect(r.transcriptId).toBe(`${g.id}.1`);
    expect(r.distanceBp).toBeUndefined();
  });

  it("exon without CDS or UTR (non-coding transcript) is 'exon'", () => {
    const nc = gene("LOC_N", "+", 10000, 11000, [tx("LOC_N.1", { exons: [[10000, 11000]] })]);
    expect(siteLocation(region([nc]), at(10500)).category).toBe("exon");
  });

  it("isoform precedence: CDS in one isoform beats intron in another; overlapping lists both", () => {
    const g = gene("LOC_I", "+", 10000, 20000, [
      tx("LOC_I.1", { exons: [[10000, 11000], [19000, 20000]], cds: [[10000, 11000], [19000, 20000]], introns: [[11001, 18999]] }),
      tx("LOC_I.2", { exons: [[10000, 20000]], cds: [[10000, 20000]] }),
    ]);
    const r = siteLocation(region([g]), at(15000));
    expect(r.category).toBe("CDS");
    expect(r.transcriptId).toBe("LOC_I.2");
    expect(r.overlapping).toEqual([
      { geneId: "LOC_I", transcriptId: "LOC_I.2", type: "CDS" },
      { geneId: "LOC_I", transcriptId: "LOC_I.2", type: "exon" },
      { geneId: "LOC_I", transcriptId: "LOC_I.1", type: "intron" },
    ]);
  });

  it("site spanning an exon/intron boundary takes the exon feature (pipeline: exon;five_prime_UTR;intron -> five_prime_UTR)", () => {
    const g = gene("LOC_B", "+", 10000, 20000, [
      tx("LOC_B.1", { exons: [[10000, 10100], [12000, 20000]], fivePrimeUtr: [[10000, 10100], [12000, 12100]], cds: [[12101, 20000]], introns: [[10101, 11999]] }),
    ]);
    const r = siteLocation(region([g]), at(10099)); // 10,099-10,101 spans 10,100 | 10,101
    expect(r.category).toBe("five_prime_UTR");
    expect(r.overlapping.map((o) => o.type).sort()).toEqual(["exon", "five_prime_UTR", "intron"]);
  });

  it("a long site (reference element span) partly inside a gene is genic", () => {
    expect(siteLocation(region([plus]), { start: 9621, end: 10050 }).category).toBe("five_prime_UTR");
  });

  it("overlapping genes: highest-precedence feature wins, ties by gene id", () => {
    const a = gene("LOC_B2", "+", 10000, 11000, [tx("LOC_B2.1", { exons: [[10000, 11000]], cds: [[10000, 11000]] })]);
    const b = gene("LOC_A2", "-", 10500, 12000, [tx("LOC_A2.1", { exons: [[10500, 12000]], cds: [[10500, 12000]] })]);
    const c = gene("LOC_C2", "+", 10000, 12000, [tx("LOC_C2.1", { exons: [[10000, 10100], [11900, 12000]], introns: [[10101, 11899]] })]);
    const r = siteLocation(region([a, b, c]), at(10600));
    expect(r.category).toBe("CDS");
    expect(r.geneId).toBe("LOC_A2");
  });
});

describe("siteLocation: flanking (strand-aware, bin = ceil(distance / 1000))", () => {
  // plus gene starts (5' end) at 10,000 and ends (3' end) at 20,000.
  it.each([
    [9997, "1kb_upstream", 1],
    [8998, "1kb_upstream", 1000],
    [8997, "2kb_upstream", 1001],
    [4998, "5kb_upstream", 5000],
    [20001, "1kb_downstream", 1],
    [21000, "1kb_downstream", 1000],
    [21001, "2kb_downstream", 1001],
    [25000, "5kb_downstream", 5000],
  ] as const)("plus strand, site at %i -> %s (%i bp)", (start, category, d) => {
    const r = siteLocation(region([plus]), at(start));
    expect(r).toMatchObject({ category, geneId: "LOC_P", distanceBp: d, overlapping: [] });
    expect(r.transcriptId).toBeUndefined();
  });

  it.each([
    [4997, 5001],
    [25001, 5001],
  ])("plus strand, site at %i is more than 5 kb away -> intergenic", (start, d) => {
    expect(d).toBe(5001);
    const r = siteLocation(region([plus]), at(start));
    expect(r.category).toBe("intergenic");
    expect(r.geneId).toBeUndefined();
  });

  it("minus strand: after the gene end is upstream, before the gene start is downstream", () => {
    expect(siteLocation(region([minus]), at(20500))).toMatchObject({ category: "1kb_upstream", distanceBp: 500 });
    expect(siteLocation(region([minus]), at(7997))).toMatchObject({ category: "3kb_downstream", distanceBp: 2001 });
  });

  it("nearest bin wins regardless of direction (pipeline: 1kb_downstream;2kb_upstream -> 1kb_downstream)", () => {
    const up = gene("LOC_UP", "+", 22000, 23000);
    const r = siteLocation(region([plus, up]), at(20500)); // 500 bp past LOC_P, 1,498 bp before LOC_UP
    expect(r).toMatchObject({ category: "1kb_downstream", geneId: "LOC_P" });
  });

  it("same bin: upstream beats downstream (pipeline: 1kb_downstream;1kb_upstream -> 1kb_upstream)", () => {
    const up = gene("LOC_UP", "+", 21000, 22000);
    const r = siteLocation(region([plus, up]), at(20200)); // 200 bp downstream of LOC_P, 798 bp upstream of LOC_UP
    expect(r).toMatchObject({ category: "1kb_upstream", geneId: "LOC_UP", distanceBp: 798 });
  });

  it("same bin and direction: nearer gene, then gene id", () => {
    const g1 = gene("LOC_Z", "+", 20300, 22000);
    const g2 = gene("LOC_Y", "-", 18000, 19000);
    // 798 bp before LOC_Z (+) vs 500 bp after LOC_Y (-): both 1kb_upstream, LOC_Y is nearer.
    expect(siteLocation(region([g1, g2]), at(19500))).toMatchObject({ category: "1kb_upstream", geneId: "LOC_Y", distanceBp: 500 });
    // Equal distance (500 bp each side): gene id decides.
    const g3 = gene("LOC_X", "-", 18000, 19498);
    const g4 = gene("LOC_A", "+", 20500, 22000);
    expect(siteLocation(region([g4, g3]), at(19998))).toMatchObject({ category: "1kb_upstream", geneId: "LOC_A", distanceBp: 500 });
  });

  it("long site: distance is from the nearer site edge", () => {
    expect(siteLocation(region([plus]), { start: 8571, end: 9000 })).toMatchObject({ category: "1kb_upstream", distanceBp: 1000 });
    expect(siteLocation(region([plus]), { start: 8570, end: 8999 })).toMatchObject({ category: "2kb_upstream", distanceBp: 1001 });
  });
});

describe("siteLocation: no genes", () => {
  it("empty region -> intergenic", () => {
    expect(siteLocation(region([]), at(50000))).toEqual({ category: "intergenic", overlapping: [] });
  });

  it("does not mutate the region", () => {
    const r = region([plus, minus]);
    const before = JSON.stringify(r);
    siteLocation(r, at(12000));
    expect(JSON.stringify(r)).toBe(before);
  });
});
