import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildExpectedAlleles, donorForEntry } from "@/core/alleles";
import { analyzeRead, type AnalysisResult } from "@/core/analysis";
import { IndexSchema, LocusSchema, MpingSchema, type IndexEntry, type Locus } from "@/core/schema";
import { reverseComplement } from "@/core/sequence";
import { synthesizeTrace } from "@/core/synthetic";
import { makeRng, mutate, randomDna } from "../helpers/random-seq";

const rng = makeRng(15);
const MPING = randomDna(430, rng);
const LEFT = randomDna(150, rng);
const RIGHT = randomDna(150, rng);
const SEQ = LEFT + "TAA" + RIGHT;

const locus: Locus = LocusSchema.parse({
  assembly: "MSU7",
  chrom: "Chr1",
  features: [],
  geometry: "empty_window",
  locusId: "Chr1:1151-1153",
  sequence: SEQ,
  siteStart: 1151,
  siteEnd: 1153,
  targetLength: 3,
  targetStartInSeq: 151,
  unsupportedReason: null,
  variantsByPopulation: {},
  windowStart: 1001,
  windowEnd: 1000 + SEQ.length,
});

const entry: IndexEntry = {
  entryId: "Pop1|RIL1|Chr1:1151-1153",
  label: "RIL1 | Chr1:1151",
  population: "Pop1",
  line: "RIL1",
  locusId: locus.locusId,
  locusFile: "Chr1_1151-1153.json",
  parentOther: "NB",
  parentHeg4: "HEG4",
  donorParents: ["HEG4"],
  siteSource: "nonreference",
  siteFeatureClass: "intergenic",
  siteGenes: [],
};

function ok(r: AnalysisResult | { error: string }): AnalysisResult {
  if ("error" in r) throw new Error(`unexpected error: ${r.error}`);
  return r;
}

describe("analyzeRead — synthetic locus", () => {
  it("a read of the empty allele aligns best to the empty allele, forward", () => {
    const read = SEQ.slice(20, 280);
    const r = ok(analyzeRead({ trace: synthesizeTrace(read), locus, entry, mping: MPING }));
    expect(r.donor).toBe("HEG4");
    expect(r.trim).toEqual({ start: 0, end: read.length });
    const best = r.candidates[0]!;
    expect(best.kind).toBe("empty");
    expect(best.orientation).toBe("forward");
    expect(best.alignment.score).toBe(2 * read.length);
    // empty + 2 inserted alleles, both orientations
    expect(r.candidates).toHaveLength(6);
    const scores = r.candidates.map((c) => c.alignment.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it("a reverse-complement read aligns best to the empty allele in reverse orientation", () => {
    const read = reverseComplement(SEQ.slice(20, 280));
    const r = ok(analyzeRead({ trace: synthesizeTrace(read), locus, entry, mping: MPING }));
    expect(r.candidates[0]!.kind).toBe("empty");
    expect(r.candidates[0]!.orientation).toBe("reverse");
    expect(r.reads.reverse.seq).toBe(SEQ.slice(20, 280));
  });

  it("a read across the mPing junction aligns best to an inserted allele", () => {
    const inserted = LEFT + "TAA" + MPING + "TAA" + RIGHT;
    const read = inserted.slice(60, 360); // left flank + TSD + start of mPing
    const r = ok(analyzeRead({ trace: synthesizeTrace(read), locus, entry, mping: MPING }));
    const best = r.candidates[0]!;
    expect(best.kind).toBe("inserted");
    expect(best.insertedIndex).toBe(0); // mPing (+)
    expect(best.label).toBe("HEG4 with mPing (+)");
    expect(best.orientation).toBe("forward");
  });

  it("uses an explicit trim instead of Mott trimming", () => {
    const read = SEQ.slice(20, 280);
    const r = ok(analyzeRead({ trace: synthesizeTrace(read), locus, entry, mping: MPING, trim: { start: 10, end: 110 } }));
    expect(r.trim).toEqual({ start: 10, end: 110 });
    expect(r.reads.forward.seq).toBe(read.slice(10, 110));
  });

  it("reports an empty read after trimming as an error", () => {
    const r = analyzeRead({ trace: synthesizeTrace(SEQ.slice(0, 50), { qual: 5 }), locus, entry, mping: MPING });
    expect(r).toEqual({ error: expect.stringMatching(/no usable bases/i) });
  });

  it("an unsupported locus returns an instructor-review error", () => {
    const bad = LocusSchema.parse({
      ...locus,
      geometry: "unsupported",
      unsupportedReason: "Nine-bp target site; needs instructor review.",
      targetLength: 9,
    });
    const r = analyzeRead({ trace: synthesizeTrace(SEQ.slice(20, 280)), locus: bad, entry, mping: MPING });
    expect("error" in r).toBe(true);
    if ("error" in r) expect(r.error).toMatch(/^This site needs instructor review: /);
  });
});

describe("analyzeRead — real locus", () => {
  const DATA = "public/data";
  const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
  const index = IndexSchema.parse(readJson(join(DATA, "index.json")));
  const mping = MpingSchema.parse(readJson(join(DATA, "mping.json"))).sequence;
  const loadLocus = (e: IndexEntry) => LocusSchema.parse(readJson(join(DATA, "loci", e.locusFile)));

  // First Pop1 empty-window entry whose HEG4 allele carries an applied parental variant (a stronger test than an
  // MSU7-identical allele).
  const candidates = index.entries.filter((e) => e.population === "Pop1" && e.donorParents.join() === "HEG4");
  const pick = candidates
    .map((e) => ({ e, l: loadLocus(e) }))
    .find(({ e, l }) => l.geometry === "empty_window" && buildExpectedAlleles(l, e.population, "HEG4", mping).applied.length > 0);

  it("a read of the HEG4 empty allele aligns best to the empty allele", () => {
    expect(pick).toBeDefined();
    const { e, l } = pick!;
    const alleles = buildExpectedAlleles(l, e.population, donorForEntry(e.donorParents, e.parentHeg4), mping);
    const { start } = alleles.empty.tsd;
    const read = mutate(alleles.empty.seq.slice(start - 300, start + 300), 0.01, makeRng(7));
    const r = ok(analyzeRead({ trace: synthesizeTrace(read), locus: l, entry: e, mping }));
    expect(r.candidates[0]!.kind).toBe("empty");
    expect(r.candidates[0]!.orientation).toBe("forward");
    expect(r.alleles.applied.length).toBeGreaterThan(0);
    // Inserted alleles share only one flank with the read, so they must score clearly lower.
    const bestInserted = r.candidates.find((c) => c.kind === "inserted")!;
    expect(r.candidates[0]!.alignment.score - bestInserted.alignment.score).toBeGreaterThan(200);
  });
});
