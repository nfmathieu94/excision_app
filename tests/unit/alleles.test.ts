import { describe, expect, it } from "vitest";
import {
  AlleleBuildError,
  buildExpectedAlleles,
  donorForEntry,
  isAppliedFor,
  populationHasEg4,
} from "@/core/alleles";
import { LocusSchema, type Locus, type ParentalVariant } from "@/core/schema";
import { reverseComplement } from "@/core/sequence";

const MPING = "GGCCAGTCACAATGG" + "AC".repeat(200) + "CCATTGTGACTGGCC";
const v = (pos: number, ref: string, alts: string[], parents: string[], partial = false): ParentalVariant => ({
  pos,
  ref,
  alts,
  parents,
  partial,
});
const base = { chrom: "Chr1", assembly: "MSU7" as const, unsupportedReason: null, features: [] };

// Fixtures are parsed with the real schema so they cannot drift from the public data format.
const nonref: Locus = LocusSchema.parse({
  ...base,
  locusId: "Chr1:111-113",
  siteStart: 111,
  siteEnd: 113,
  windowStart: 101,
  windowEnd: 123,
  sequence: "CCCCCCCCCCTAAGGGGGGGGGG",
  targetStartInSeq: 11,
  targetLength: 3,
  geometry: "empty_window",
  variantsByPopulation: {
    Pop1: [v(105, "C", ["T"], ["HEG4"]), v(120, "G", ["GAA"], ["NB"]), v(106, "CC", ["*", "C"], ["HEG4"])],
  },
});
const refSeq = "CCCCCCCCCCTAA" + MPING + "TAAGGGGGGGGGG";
const ref: Locus = LocusSchema.parse({
  ...base,
  locusId: "Chr2:214-643",
  siteStart: 214,
  siteEnd: 643,
  windowStart: 201,
  windowEnd: 201 + refSeq.length - 1,
  sequence: refSeq,
  targetStartInSeq: 14,
  targetLength: 430,
  geometry: "inserted_window",
  variantsByPopulation: {},
});
const withVariants = (l: Locus, pop: string, vs: ParentalVariant[]): Locus =>
  LocusSchema.parse({ ...l, variantsByPopulation: { [pop]: vs } });

describe("buildExpectedAlleles — non-reference site", () => {
  const a = buildExpectedAlleles(nonref, "Pop1", "HEG4", MPING);
  it("applies only that parent's simple variants", () => {
    expect(a.empty.seq).toBe("CCCCTCCCCCTAAGGGGGGGGGG");
    expect(a.applied.map((m) => m.pos)).toEqual([105]);
    expect(a.masked.map((m) => m.pos)).toEqual([106, 120]); // own non-simple + other parent's
  });
  it("marks the TSD in the empty allele", () => {
    expect(a.empty.seq.slice(a.empty.tsd.start, a.empty.tsd.end)).toBe("TAA");
    expect(a.empty.gpos[a.empty.tsd.start]).toBe(111);
  });
  it("builds inserted alleles in both orientations with a duplicated TSD", () => {
    expect(a.inserted).toHaveLength(2);
    expect(a.inserted[0]!.seq).toBe("CCCCTCCCCCTAA" + MPING + "TAAGGGGGGGGGG");
    expect(a.inserted[1]!.seq).toBe("CCCCTCCCCCTAA" + reverseComplement(MPING) + "TAAGGGGGGGGGG");
    expect(a.inserted[0]!.element).toEqual({ start: 13, end: 443 });
    expect(a.inserted[0]!.gpos.slice(13, 443).every((g) => g === null)).toBe(true);
    expect(a.inserted[0]!.gpos[443]).toBe(111); // right TSD copy keeps the genomic coordinates
  });
  it("NB allele gets the NB insertion with null genomic positions for inserted bases", () => {
    const nb = buildExpectedAlleles(nonref, "Pop1", "NB", MPING);
    expect(nb.empty.seq).toBe("CCCCCCCCCCTAAGGGGGGGAAGGG");
    expect(nb.empty.gpos.slice(19, 23)).toEqual([120, null, null, 121]);
    expect(nb.inserted[0]!.seq.length - nb.empty.seq.length).toBe(433);
  });
  it("uses an empty variant list for a population with no entry", () => {
    const x = buildExpectedAlleles(nonref, "Pop9", "HEG4", MPING);
    expect(x.empty.seq).toBe(nonref.sequence);
    expect(x.applied).toEqual([]);
    expect(x.masked).toEqual([]);
  });
  it("masks partial variants", () => {
    const l = withVariants(nonref, "Pop1", [v(103, "C", ["T"], ["HEG4"], true)]);
    const x = buildExpectedAlleles(l, "Pop1", "HEG4", MPING);
    expect(x.empty.seq).toBe(nonref.sequence);
    expect(x.masked.map((m) => m.pos)).toEqual([103]);
  });
  it("masks a variant touching the target ±1 bp, applies one just outside", () => {
    // target = 111..113; 110 and 114 are within ±1, 109 and 115 are not.
    const l = withVariants(nonref, "Pop1", [
      v(109, "C", ["A"], ["HEG4"]),
      v(110, "C", ["A"], ["HEG4"]),
      v(114, "G", ["A"], ["HEG4"]),
      v(115, "G", ["A"], ["HEG4"]),
    ]);
    const x = buildExpectedAlleles(l, "Pop1", "HEG4", MPING);
    expect(x.applied.map((m) => m.pos)).toEqual([109, 115]);
    expect(x.masked.map((m) => m.pos)).toEqual([110, 114]);
    expect(x.empty.seq).toBe("CCCCCCCCACTAAGAGGGGGGGG");
  });
  it("masks a deletion whose span reaches the target", () => {
    const l = withVariants(nonref, "Pop1", [v(107, "CCCC", ["C"], ["HEG4"])]); // spans 107..110
    const x = buildExpectedAlleles(l, "Pop1", "HEG4", MPING);
    expect(x.masked.map((m) => m.pos)).toEqual([107]);
  });
  it("masks overlapping applicable variants instead of applying both", () => {
    const l = withVariants(nonref, "Pop1", [v(102, "CCC", ["C"], ["HEG4"]), v(103, "C", ["G"], ["HEG4"])]);
    const x = buildExpectedAlleles(l, "Pop1", "HEG4", MPING);
    expect(x.applied).toEqual([]);
    expect(x.masked.map((m) => m.pos)).toEqual([102, 103]);
    expect(x.empty.seq).toBe(nonref.sequence);
  });
});

describe("EG4 / HEG4 parent rule", () => {
  it("knows which populations carry EG4 labels", () => {
    expect(populationHasEg4("Pop1")).toBe(false);
    expect(populationHasEg4("Pop2")).toBe(true);
    expect(populationHasEg4("Pop3")).toBe(true);
  });
  it("isAppliedFor: plain inclusion without EG4", () => {
    expect(isAppliedFor(v(1, "A", ["T"], ["HEG4"]), "HEG4", false)).toBe(true);
    expect(isAppliedFor(v(1, "A", ["T"], ["NB"]), "HEG4", false)).toBe(false);
    expect(isAppliedFor(v(1, "A", ["T"], ["HEG4", "NB"]), "NB", false)).toBe(true);
  });
  it("isAppliedFor: HEG4 needs both HEG4 and EG4 in EG4 populations", () => {
    expect(isAppliedFor(v(1, "A", ["T"], ["EG4", "HEG4"]), "HEG4", true)).toBe(true);
    expect(isAppliedFor(v(1, "A", ["T"], ["A123", "EG4", "HEG4"]), "HEG4", true)).toBe(true);
    expect(isAppliedFor(v(1, "A", ["T"], ["HEG4"]), "HEG4", true)).toBe(false);
    expect(isAppliedFor(v(1, "A", ["T"], ["EG4"]), "HEG4", true)).toBe(false);
    expect(isAppliedFor(v(1, "A", ["T"], ["A123", "HEG4"]), "HEG4", true)).toBe(false);
  });
  it("isAppliedFor: the other parent uses plain inclusion in EG4 populations", () => {
    expect(isAppliedFor(v(1, "A", ["T"], ["A123"]), "A123", true)).toBe(true);
    expect(isAppliedFor(v(1, "A", ["T"], ["A123", "EG4", "HEG4"]), "A123", true)).toBe(true);
    expect(isAppliedFor(v(1, "A", ["T"], ["EG4"]), "A123", true)).toBe(false);
  });
  it("buildExpectedAlleles applies both-labelled variants to HEG4 and masks single-labelled ones (Pop2)", () => {
    const l = withVariants(nonref, "Pop2", [
      v(102, "C", ["A"], ["EG4", "HEG4"]),
      v(104, "C", ["G"], ["HEG4"]),
      v(106, "C", ["T"], ["EG4"]),
      v(108, "C", ["A"], ["A123"]),
    ]);
    const h = buildExpectedAlleles(l, "Pop2", "HEG4", MPING);
    expect(h.applied.map((m) => m.pos)).toEqual([102]);
    expect(h.masked.map((m) => m.pos)).toEqual([104, 106, 108]);
    expect(h.empty.seq).toBe("CACCCCCCCCTAAGGGGGGGGGG");
    const o = buildExpectedAlleles(l, "Pop2", "A123", MPING);
    expect(o.applied.map((m) => m.pos)).toEqual([108]);
  });
  it("Pop1 applies HEG4-only variants to HEG4", () => {
    const l = withVariants(nonref, "Pop1", [v(104, "C", ["G"], ["HEG4"])]);
    expect(buildExpectedAlleles(l, "Pop1", "HEG4", MPING).applied.map((m) => m.pos)).toEqual([104]);
  });
});

describe("buildExpectedAlleles — reference-genome site", () => {
  const a = buildExpectedAlleles(ref, "Pop1", "HEG4", MPING);
  it("inserted allele is the window", () => {
    expect(a.inserted.map((x) => x.seq)).toEqual([refSeq]);
    expect(a.inserted[0]!.element).toEqual({ start: 13, end: 443 });
    expect(a.inserted[0]!.warnings).toEqual([]);
  });
  it("empty allele removes element + one TSD copy, keeping the left copy", () => {
    expect(a.empty.seq).toBe("CCCCCCCCCCTAAGGGGGGGGGG");
    expect(a.empty.seq.slice(a.empty.tsd.start, a.empty.tsd.end)).toBe("TAA");
    expect(a.empty.gpos.slice(a.empty.tsd.start, a.empty.tsd.end)).toEqual([211, 212, 213]);
    expect(a.empty.gpos[a.empty.tsd.end]).toBe(201 + 13 + 430 + 3);
    expect(a.inserted[0]!.seq.length - a.empty.seq.length).toBe(433);
  });
  it("masks variants in the right TSD of a reference site", () => {
    const l = withVariants(ref, "Pop1", [v(201 + 13 + 430 + 1, "A", ["G"], ["HEG4"])]);
    expect(buildExpectedAlleles(l, "Pop1", "HEG4", MPING).applied).toEqual([]);
  });
  it("warns when the TSDs differ", () => {
    const s = "CCCCCCCCCCTAA" + MPING + "TAGGGGGGGGGGG";
    const l = LocusSchema.parse({ ...ref, sequence: s });
    expect(buildExpectedAlleles(l, "Pop1", "HEG4", MPING).empty.warnings).toHaveLength(1);
  });
});

describe("errors", () => {
  it("rejects an applied variant whose REF does not match the window, naming locus and variant", () => {
    const bad = withVariants(nonref, "Pop1", [v(105, "G", ["T"], ["HEG4"])]);
    expect(() => buildExpectedAlleles(bad, "Pop1", "HEG4", MPING)).toThrow(AlleleBuildError);
    expect(() => buildExpectedAlleles(bad, "Pop1", "HEG4", MPING)).toThrow(/105:G>T.*Chr1:111-113/);
  });
  it("rejects a REF mismatch even on another parent's (masked) variant", () => {
    const bad = withVariants(nonref, "Pop1", [v(105, "G", ["T"], ["NB"])]);
    expect(() => buildExpectedAlleles(bad, "Pop1", "HEG4", MPING)).toThrow(AlleleBuildError);
  });
  it("does not REF-check partial variants", () => {
    const l = withVariants(nonref, "Pop1", [v(95, "AAAAAAC", ["A"], ["HEG4"], true)]);
    expect(() => buildExpectedAlleles(l, "Pop1", "HEG4", MPING)).not.toThrow();
  });
  it("refuses unsupported geometry with the locus's reason", () => {
    const u = { ...nonref, geometry: "unsupported" as const, unsupportedReason: "nine-bp target" };
    expect(() => buildExpectedAlleles(u, "Pop1", "HEG4", MPING)).toThrow(AlleleBuildError);
    expect(() => buildExpectedAlleles(u, "Pop1", "HEG4", MPING)).toThrow(/nine-bp target/);
  });
});

describe("donorForEntry", () => {
  it("returns the single donor", () => {
    expect(donorForEntry(["NB"], "HEG4")).toBe("NB");
    expect(donorForEntry(["HEG4"], "HEG4")).toBe("HEG4");
  });
  it("prefers HEG4 when both parents are donors", () => {
    expect(donorForEntry(["NB", "HEG4"], "HEG4")).toBe("HEG4");
  });
});
