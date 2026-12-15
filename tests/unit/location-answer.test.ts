import { describe, expect, it } from "vitest";
import { InterpretationError } from "@/core/interpretation";
import { recordReveal } from "@/core/recordReveal";
import {
  composeCategory,
  describeLocationAnswer,
  explainLocation,
  LOCATION_KINDS,
  locationDifferences,
  locationWorkflow as W,
  splitCategory,
  toAppLocation,
  type AppLocation,
  type LocationAnswer,
} from "@/core/locationAnswer";
import { siteLocation } from "@/core/location";
import { appLocation } from "@/core/locationAnswer";
import { readFileSync } from "node:fs";
import { RegionSchema } from "@/core/schema";
import type { Region, RegionGene, Transcript } from "@/core/schema";

const TEXT = "The marker sits left of the gene arrow start.";
const app = (category: AppLocation["category"], geneId: string | null, geneIds: string[] = geneId ? [geneId] : []): AppLocation => ({
  category,
  geneId,
  geneIds,
  transcriptId: null,
  distanceBp: null,
  nearer: null,
});

describe("generic record-then-reveal reducer", () => {
  const num = recordReveal<number, number>({ agrees: (s, a) => s === a });
  it("keeps the app answer out of the state until reveal and hides it from the selector", () => {
    let s = num.initial();
    expect(num.visibleApp(s)).toBeNull();
    s = num.reducer(s, { type: "submit", answer: 1, justification: TEXT });
    expect(s.phase).toBe("submitted");
    expect(s.app).toBeUndefined();
    expect(num.visibleApp(s)).toBeNull();
    s = num.reducer(s, { type: "reveal", app: 2 });
    expect(num.visibleApp(s)).toBe(2);
    expect(num.needsReconciliation(s)).toBe(true);
    expect(() => num.reducer(s, { type: "complete" })).toThrow(InterpretationError);
    s = num.reducer(s, { type: "reconcile", text: TEXT, final: 2 });
    s = num.reducer(s, { type: "complete" });
    expect(num.isComplete(s)).toBe(true);
    expect(s.final).toBe(2);
    expect(s.log.map((l) => l.action)).toEqual(["submit", "reveal", "reconcile", "complete"]);
  });
  it("rejects short text and out-of-order actions", () => {
    expect(() => num.reducer(num.initial(), { type: "submit", answer: 1, justification: "short" })).toThrow(/20/);
    expect(() => num.reducer(num.initial(), { type: "reveal", app: 1 })).toThrow(InterpretationError);
    expect(num.reducer(num.reducer(num.initial(), { type: "submit", answer: 1, justification: TEXT }), { type: "reset" })).toEqual(num.initial());
  });
  it("reset is refused after the reveal unless forced; resume is logged", () => {
    let s = num.reducer(num.initial(), { type: "submit", answer: 1, justification: TEXT });
    s = num.reducer(s, { type: "reveal", app: 2 });
    expect(() => num.reducer(s, { type: "reset" })).toThrow(/locked/);
    expect(num.reducer(s, { type: "reset", force: true })).toEqual(num.initial());
    const r = num.reducer(s, { type: "resume" });
    expect(r.phase).toBe("revealed");
    expect(r.app).toBe(2);
    expect(r.log.at(-1)).toEqual({ step: 3, action: "resume" });
  });

  it("state is JSON-serialisable", () => {
    let s = num.reducer(num.initial(), { type: "submit", answer: 1, justification: TEXT });
    s = num.reducer(s, { type: "reveal", app: 1 });
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});

describe("location answers", () => {
  const submit = (answer: LocationAnswer) => W.reducer(W.initial(), { type: "submit", answer, justification: TEXT });

  it("agreement needs the same category and the same gene", () => {
    const s = W.reducer(submit({ category: "intron", geneId: "LOC_A" }), { type: "reveal", app: app("intron", "LOC_A") });
    expect(W.needsReconciliation(s)).toBe(false);
    expect(W.reducer(s, { type: "complete" }).final).toEqual({ category: "intron", geneId: "LOC_A" });
  });

  it.each([
    ["category differs", { category: "CDS", geneId: "LOC_A" }, app("intron", "LOC_A"), { category: true, gene: false }],
    ["distance band differs", { category: "2kb_upstream", geneId: "LOC_A" }, app("1kb_upstream", "LOC_A"), { category: true, gene: false }],
    ["gene differs", { category: "intron", geneId: "LOC_B" }, app("intron", "LOC_A"), { category: false, gene: true }],
    ["intergenic with a gene", { category: "intergenic", geneId: "LOC_A" }, app("intergenic", null), { category: false, gene: true }],
  ] as const)("%s → reconciliation", (_, student, a, diff) => {
    const s = W.reducer(submit(student), { type: "reveal", app: a });
    expect(locationDifferences(student, a)).toEqual(diff);
    expect(W.needsReconciliation(s)).toBe(true);
    const r = W.reducer(s, { type: "reconcile", text: TEXT, final: { category: a.category, geneId: a.geneId } });
    expect(W.reducer(r, { type: "complete" }).phase).toBe("complete");
  });

  it("intergenic with no gene agrees", () => {
    const s = W.reducer(submit({ category: "intergenic", geneId: null }), { type: "reveal", app: app("intergenic", null) });
    expect(W.needsReconciliation(s)).toBe(false);
  });

  it("composes and splits categories from the form's kind + distance band", () => {
    expect(composeCategory("upstream", 3)).toBe("3kb_upstream");
    expect(composeCategory("intron", 3)).toBe("intron");
    expect(composeCategory("downstream", undefined)).toBeNull();
    expect(splitCategory("5kb_downstream")).toEqual({ kind: "downstream", band: 5 });
    expect(splitCategory("CDS")).toEqual({ kind: "CDS" });
    expect(LOCATION_KINDS.map((k) => k.kind)).toEqual(["CDS", "five_prime_UTR", "three_prime_UTR", "exon", "intron", "upstream", "downstream", "intergenic"]);
  });

  it("describes an answer in plain words", () => {
    expect(describeLocationAnswer({ category: "1kb_upstream", geneId: "LOC_A" })).toBe("upstream of a gene, within 1 kb · nearest gene LOC_A");
    expect(describeLocationAnswer({ category: "3kb_downstream", geneId: "LOC_A" })).toBe("downstream of a gene, 2–3 kb away · nearest gene LOC_A");
    expect(describeLocationAnswer({ category: "intergenic", geneId: null })).toBe("between genes, more than 5 kb from any gene · no gene");
  });

  it("toAppLocation is JSON-friendly (no undefined fields)", () => {
    const a = toAppLocation({ category: "intergenic", overlapping: [] });
    expect(a).toEqual({ category: "intergenic", geneId: null, geneIds: [], transcriptId: null, distanceBp: null, nearer: null });
  });

  it("a site inside two genes: either gene counts as matching", () => {
    const a = app("intron", "LOC_A", ["LOC_A", "LOC_B"]);
    expect(locationDifferences({ category: "intron", geneId: "LOC_B" }, a)).toEqual({ category: false, gene: false });
    expect(locationDifferences({ category: "intron", geneId: "LOC_C" }, a)).toEqual({ category: false, gene: true });
    const s = W.reducer(submit({ category: "intron", geneId: "LOC_B" }), { type: "reveal", app: a });
    expect(W.needsReconciliation(s)).toBe(false);
  });

  it("toAppLocation lists every gene with the winning feature type", () => {
    const a = toAppLocation({
      category: "intron",
      geneId: "LOC_A",
      transcriptId: "LOC_A.1",
      overlapping: [
        { geneId: "LOC_A", transcriptId: "LOC_A.1", type: "intron" },
        { geneId: "LOC_A", transcriptId: "LOC_A.2", type: "intron" },
        { geneId: "LOC_B", transcriptId: "LOC_B.1", type: "intron" },
        { geneId: "LOC_C", transcriptId: "LOC_C.1", type: "intron" },
      ],
    });
    expect(a.geneIds).toEqual(["LOC_A", "LOC_B", "LOC_C"]);
    const cds = toAppLocation({
      category: "CDS",
      geneId: "LOC_A",
      transcriptId: "LOC_A.1",
      overlapping: [
        { geneId: "LOC_A", transcriptId: "LOC_A.1", type: "CDS" },
        { geneId: "LOC_B", transcriptId: "LOC_B.1", type: "intron" },
      ],
    });
    expect(cds.geneIds).toEqual(["LOC_A"]); // LOC_B only has the site in an intron: not an equal answer
    expect(toAppLocation({ category: "1kb_upstream", geneId: "LOC_A", distanceBp: 5, overlapping: [] }).geneIds).toEqual(["LOC_A"]);
  });
});

// Explanation text: one region with a + and a − gene.
function tx(id: string, parts: Partial<Omit<Transcript, "id">>): Transcript {
  const exons = parts.exons ?? [];
  return { id, start: exons[0]![0], end: exons.at(-1)![1], exons, cds: [], fivePrimeUtr: [], threePrimeUtr: [], introns: [], ...parts };
}
const P: RegionGene = {
  id: "LOC_P",
  strand: "+",
  start: 10000,
  end: 20000,
  transcripts: [tx("LOC_P.1", { exons: [[10000, 10500], [15000, 20000]], cds: [[10100, 10500], [15000, 19800]], fivePrimeUtr: [[10000, 10099]], threePrimeUtr: [[19801, 20000]], introns: [[10501, 14999]] })],
};
const M: RegionGene = {
  id: "LOC_M",
  strand: "-",
  start: 40000,
  end: 50000,
  transcripts: [tx("LOC_M.1", { exons: [[40000, 40500], [45000, 50000]], cds: [[40200, 40500], [45000, 49900]], fivePrimeUtr: [[49901, 50000]], threePrimeUtr: [[40000, 40199]], introns: [[40501, 44999]] })],
};
const N: RegionGene = { id: "LOC_N", strand: "+", start: 80000, end: 81000, transcripts: [tx("LOC_N.1", { exons: [[80000, 81000]] })] };
const R = (start: number, end = start): Region => ({
  locusId: `Chr2:${start}-${end}`,
  chrom: "Chr2",
  assembly: "MSU7",
  regionStart: 1,
  regionEnd: 200000,
  site: { start, end },
  genes: [P, M, N],
});
const explain = (start: number, end = start) => {
  const r = R(start, end);
  return explainLocation(toAppLocation(siteLocation(r, r.site)), r);
};

describe("explainLocation", () => {
  it("mentions the other gene(s) when the site lies in more than one", () => {
    // LOC_Q: a second + strand gene whose intron also covers 12,000.
    const Q: RegionGene = {
      id: "LOC_Q",
      strand: "-",
      start: 11000,
      end: 13000,
      transcripts: [tx("LOC_Q.1", { exons: [[11000, 11100], [12900, 13000]], cds: [[11000, 11100], [12900, 13000]], introns: [[11101, 12899]] })],
    };
    const r = { ...R(12000), genes: [P, Q, M, N] };
    const a = toAppLocation(siteLocation(r, r.site));
    expect(a.geneIds).toEqual(["LOC_P", "LOC_Q"]);
    expect(explainLocation(a, r)).toBe(
      "The site at Chr2:12,000 lies in an intron of LOC_P (transcript LOC_P.1): inside the gene, in a part that is spliced out of the mRNA. So it is inside an intron. It also lies in an intron of LOC_Q, so either gene counts as the nearest gene.",
    );
  });

  it.each([
    [10200, "The site at Chr2:10,200 lies in a protein-coding part (CDS) of LOC_P (transcript LOC_P.1), so it is inside a CDS."],
    [10050, "The site at Chr2:10,050 lies in the 5′ UTR of LOC_P (transcript LOC_P.1): the untranslated start of the mRNA, before the protein-coding part. So it is inside a 5′ UTR."],
    [19900, "The site at Chr2:19,900 lies in the 3′ UTR of LOC_P (transcript LOC_P.1): the untranslated end of the mRNA, after the protein-coding part. So it is inside a 3′ UTR."],
    [80500, "The site at Chr2:80,500 lies in an exon of LOC_N (transcript LOC_N.1), a gene with no protein-coding part. So it is inside an exon of a non-coding gene."],
    [12000, "The site at Chr2:12,000 lies in an intron of LOC_P (transcript LOC_P.1): inside the gene, in a part that is spliced out of the mRNA. So it is inside an intron."],
    [9360, "The site at Chr2:9,360 lies 640 bp before the start of LOC_P, which points right (+ strand), so it is within 1 kb upstream."],
    [21500, "The site at Chr2:21,500 lies 1,500 bp after the end of LOC_P, which points right (+ strand), so it is 1–2 kb downstream."],
    [50576, "The site at Chr2:50,576 lies 576 bp to the right of LOC_M, which points left (− strand): its start is on the right, so the site is within 1 kb upstream."],
    [37000, "The site at Chr2:37,000 lies 3,000 bp to the left of LOC_M, which points left (− strand): its end is on the left, so the site is 2–3 kb downstream."],
    [64000, "The site at Chr2:64,000 is more than 5 kb from every gene, so it lies between genes (intergenic). The nearest gene in the window shown, LOC_M, is 14,000 bp away."],
  ])("site at %i", (pos, text) => {
    expect(explain(pos)).toBe(text);
  });

  it("names a multi-base site as a range and handles regions without genes", () => {
    expect(explain(12000, 12002)).toMatch(/^The site at Chr2:12,000–12,002 lies in an intron/);
    const empty = { ...R(5000), genes: [] };
    expect(explainLocation(toAppLocation(siteLocation(empty, empty.site)), empty)).toBe(
      "The site at Chr2:5,000 is more than 5 kb from every gene, so it lies between genes (intergenic). There are no genes in the window shown.",
    );
  });
});

// Nearest-gene fairness: the pipeline prefers an upstream gene over a nearer downstream one in the same 1-kb band.
const realRegion = (stem: string) => RegionSchema.parse(JSON.parse(readFileSync(`public/data/regions/${stem}.json`, "utf8")));

describe("nearest-gene fairness (real regions)", () => {
  it("Chr12:21138289: upstream gene 745 bp away is reported; the gene 110 bp downstream also counts", () => {
    const r = realRegion("Chr12_21138289-21138291");
    const a = appLocation(r);
    expect(a.category).toBe("1kb_upstream");
    expect(a.geneId).toBe("LOC_Os12g34802");
    expect(a.geneIds).toEqual(["LOC_Os12g34802", "LOC_Os12g34796"]);
    expect(a.nearer).toEqual({ geneId: "LOC_Os12g34796", distanceBp: 110, direction: "downstream" });
    expect(locationDifferences({ category: "1kb_upstream", geneId: "LOC_Os12g34796" }, a).gene).toBe(false);
    expect(locationDifferences({ category: "1kb_upstream", geneId: "LOC_Os12g34802" }, a).gene).toBe(false);
    expect(explainLocation(a, r)).toBe(
      "The site at Chr12:21,138,289–21,138,291 lies 745 bp before the start of LOC_Os12g34802, which points right (+ strand), so it is within 1 kb upstream. " +
        "It is also 110 bp downstream of LOC_Os12g34796; when a site is near two genes, the pipeline reports the upstream one, so either gene counts as the nearest gene.",
    );
  });

  it("Chr11:4179066: − strand genes on both sides; the nearer downstream gene also counts, the 5+ kb gene does not", () => {
    const r = realRegion("Chr11_4179066-4179068");
    const a = appLocation(r);
    expect(a.category).toBe("4kb_upstream");
    expect(a.geneId).toBe("LOC_Os11g08020");
    expect(a.geneIds).toEqual(["LOC_Os11g08020", "LOC_Os11g08040"]);
    expect(a.nearer).toEqual({ geneId: "LOC_Os11g08040", distanceBp: 3541, direction: "downstream" });
    expect(locationDifferences({ category: "4kb_upstream", geneId: "LOC_Os11g08050" }, a).gene).toBe(true);
    expect(explainLocation(a, r)).toBe(
      "The site at Chr11:4,179,066–4,179,068 lies 3,900 bp to the right of LOC_Os11g08020, which points left (− strand): its start is on the right, so the site is 3–4 kb upstream. " +
        "It is also 3,541 bp downstream of LOC_Os11g08040; when a site is near two genes, the pipeline reports the upstream one, so either gene counts as the nearest gene.",
    );
  });

  it("a second gene with the identical category counts and is named", () => {
    // Site 30,000: LOC_A (+) starts 500 bp to the right (upstream of A); LOC_B (−) ends 800 bp to the left (upstream of B).
    const A: RegionGene = { id: "LOC_A", strand: "+", start: 30500, end: 31000, transcripts: [tx("LOC_A.1", { exons: [[30500, 31000]] })] };
    const B: RegionGene = { id: "LOC_B", strand: "-", start: 28000, end: 29200, transcripts: [tx("LOC_B.1", { exons: [[28000, 29200]] })] };
    const r = { ...R(30000), genes: [B, A] };
    const a = appLocation(r);
    expect(a.category).toBe("1kb_upstream");
    expect(a.geneId).toBe("LOC_A");
    expect(a.geneIds).toEqual(["LOC_A", "LOC_B"]);
    expect(a.nearer).toBeNull();
    expect(explainLocation(a, r)).toBe(
      "The site at Chr2:30,000 lies 500 bp before the start of LOC_A, which points right (+ strand), so it is within 1 kb upstream. " +
        "It is also within 1 kb upstream of LOC_B (800 bp away), so either gene counts as the nearest gene.",
    );
  });
});
