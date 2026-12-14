import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildExpectedAlleles, donorForEntry, type ExpectedAlleles } from "@/core/alleles";
import { classifyEntry, classifyRead, type CallResult } from "@/core/classify";
import { IndexSchema, LocusSchema, MpingSchema, type IndexEntry, type Locus } from "@/core/schema";
import { DEFAULT_SETTINGS } from "@/core/settings";
import { applyEvents, parseSignature } from "@/core/signature";
import { reverseComplement } from "@/core/sequence";
import { synthesizeTrace } from "@/core/synthetic";
import { makeRng, randomDna } from "../helpers/random-seq";

const DATA = "public/data";
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
const MPING = MpingSchema.parse(readJson(join(DATA, "mping.json"))).sequence;

// Toy locus: 500-bp seeded flanks, TSD TAA, window starts at genomic 10001 → TSD at allele index 500..503,
// genomic 10501..10503.
const rng = makeRng(18);
const LEFT = randomDna(500, rng);
const RIGHT = randomDna(500, rng);
const SEQ = LEFT + "TAA" + RIGHT;
const W0 = 10001;
const TS = 500; // TSD start (allele index, empty allele)
const TE = 503; // TSD end
const gposOf = (idx: number) => W0 + idx;

const baseLocus = {
  assembly: "MSU7",
  chrom: "Chr1",
  features: [],
  geometry: "empty_window",
  locusId: "Chr1:10501-10503",
  sequence: SEQ,
  siteStart: 10501,
  siteEnd: 10503,
  targetLength: 3,
  targetStartInSeq: 501,
  unsupportedReason: null,
  variantsByPopulation: {},
  windowStart: W0,
  windowEnd: W0 + SEQ.length - 1,
};
const locus: Locus = LocusSchema.parse(baseLocus);

const entry: IndexEntry = {
  entryId: "Pop1|RIL1|Chr1:10501-10503",
  label: "RIL1 | Chr1:10501",
  population: "Pop1",
  line: "RIL1",
  locusId: locus.locusId,
  locusFile: "Chr1_10501-10503.json",
  parentOther: "NB",
  parentHeg4: "HEG4",
  donorParents: ["HEG4"],
  siteSource: "nonreference",
  siteFeatureClass: "intergenic",
  siteGenes: [],
};

const alleles: ExpectedAlleles = buildExpectedAlleles(locus, "Pop1", "HEG4", MPING);

/** Read = empty allele [TS-300, TE+300) with edits applied in allele coordinates. */
const PRECISE = SEQ.slice(TS - 300, TE + 300);
const R0 = TS - 300; // allele index of read base 0
/** Delete allele bases [a, b) from the precise read. */
const del = (a: number, b: number, read = PRECISE) => read.slice(0, a - R0) + read.slice(b - R0);

/** Leftmost equivalent start of deleting allele [a, a+len) (what the classifier must report). */
function leftmostDeletion(seq: string, a: number, len: number): number {
  let s = a;
  while (s > 0 && seq[s - 1] === seq[s + len - 1]) s--;
  return s;
}

const run = (read: string, opts: Parameters<typeof synthesizeTrace>[1] = {}, extra: Partial<Parameters<typeof classifyRead>[3]> = {}) =>
  classifyRead(synthesizeTrace(read, opts), alleles, DEFAULT_SETTINGS, extra);

const reasonsText = (r: CallResult) => r.reasons.join(" | ");

describe("classifyRead — toy locus", () => {
  it("precise excision: clean read across the empty site", () => {
    const r = run(PRECISE);
    expect(r.reasons).toEqual([]);
    expect(r.call).toBe("precise_excision");
    expect(r.tentativeCall).toBe("precise_excision");
    expect(r.signature).toBe("Perfect");
    expect(r.events).toEqual([]);
    expect(r.best?.kind).toBe("empty");
    expect(r.best?.orientation).toBe("forward");
    expect(r.metrics.flankIdentity).toBe(1);
    expect(r.metrics.minJunctionQ).toBe(40);
    expect(r.metrics.scoreMargin).toBeGreaterThan(DEFAULT_SETTINGS.minAlleleScoreMargin);
  });

  it("3-bp deletion left of the TSD → deletion_footprint with exact signature", () => {
    const read = del(TS - 3, TS);
    const r = run(read);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
    const s = leftmostDeletion(SEQ, TS - 3, 3);
    expect(r.signature).toBe(`${gposOf(s)}_D_3`);
    expect(r.notes).toEqual([]);
  });

  it("40-bp deletion left of the TSD → deletion_footprint (not inconclusive)", () => {
    const read = del(TS - 40, TS);
    const r = run(read);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
    const s = leftmostDeletion(SEQ, TS - 40, 40);
    expect(r.signature).toBe(`${gposOf(s)}_D_40`);
  });

  it("58-bp deletion covering the TSD and the whole quality window → deletion_footprint", () => {
    // Nothing of TSD±20 remains in the read: the quality guard must inspect the bases flanking the gap.
    const read = del(TS - 40, TE + 15);
    const r = run(read);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
    expect(r.metrics.minJunctionQ).toBe(40);
    const s = leftmostDeletion(SEQ, TS - 40, 58);
    expect(r.signature).toBe(`${gposOf(s)}_D_58`);
  });

  it("large deletion with low-quality bases at the gap → inconclusive", () => {
    const read = del(TS - 40, TE + 15);
    const gap = TS - 40 - R0;
    const quals = Array<number>(read.length).fill(40);
    for (let k = gap - 2; k < gap + 2; k++) quals[k] = 8;
    const r = run(read, { quals });
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("deletion_footprint");
    expect(reasonsText(r)).toMatch(/quality/i);
  });

  it("CA insertion after the TSD → insertion_footprint", () => {
    const read = PRECISE.slice(0, TE - R0) + "CA" + PRECISE.slice(TE - R0);
    const r = run(read);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("insertion_footprint");
    expect(r.events).toHaveLength(1);
    expect(r.events[0]!.type).toBe("I");
    expect(r.events[0]!.length).toBe(2);
  });

  it("2-bp deletion + 1 substitution → complex_footprint", () => {
    const k = TE + 2 - R0; // substitute the 3rd base right of the TSD
    let read = PRECISE.slice(0, k) + (PRECISE[k] === "G" ? "C" : "G") + PRECISE.slice(k + 1);
    read = del(TS - 2, TS, read);
    const r = run(read);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("complex_footprint");
    expect(r.events.map((e) => e.type).sort()).toEqual(["D", "X"]);
  });

  it("unchanged insertion: flank + TSD + mPing", () => {
    const read = LEFT.slice(200) + "TAA" + MPING.slice(0, 300);
    const r = run(read);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("unchanged_insertion");
    expect(r.best?.kind).toBe("inserted");
  });

  it("unchanged insertion that barely enters mPing → inconclusive", () => {
    const read = LEFT.slice(200) + "TAA" + MPING.slice(0, 12);
    const r = run(read);
    expect(r.call).toBe("inconclusive");
    // Whichever allele wins, the read cannot be judged: not enough mPing / too little past the site.
    expect(reasonsText(r)).toMatch(/does not extend|equally well/);
  });

  it("reverse read of the deletion → deletion_footprint, orientation reverse", () => {
    const fwd = del(TS - 3, TS);
    const r = run(reverseComplement(fwd));
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
    expect(r.best?.orientation).toBe("reverse");
    expect(r.signature).toBe(`${gposOf(leftmostDeletion(SEQ, TS - 3, 3))}_D_3`);
  });

  it("forced orientation: reverse forced on a reverse read works; forward forced → inconclusive", () => {
    const read = reverseComplement(del(TS - 3, TS));
    const rev = run(read, {}, { forceOrientation: "reverse" });
    expect(rev.call).toBe("deletion_footprint");
    expect(rev.candidates.every((c) => c.orientation === "reverse")).toBe(true);
    const fwd = run(read, {}, { forceOrientation: "forward" });
    expect(fwd.candidates.every((c) => c.orientation === "forward")).toBe(true);
    expect(fwd.call).toBe("inconclusive");
  });

  it("low quality at the junction → inconclusive, tentative precise", () => {
    const quals = Array<number>(PRECISE.length).fill(40);
    for (let k = TS - R0 - 1; k < TE - R0 + 1; k++) quals[k] = 10;
    const r = run(PRECISE, { quals });
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("precise_excision");
    expect(reasonsText(r)).toMatch(/quality/i);
    expect(r.metrics.minJunctionQ).toBe(10);
  });

  it("mixed trace across the junction → inconclusive", () => {
    const mixedAt: Record<number, string> = {};
    for (let k = TS - R0 - 5; k < TE - R0 + 5; k++) mixedAt[k] = PRECISE[k] === "A" ? "C" : "A";
    const r = run(PRECISE, { mixedAt, mixedFraction: 0.5 });
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("precise_excision");
    expect(reasonsText(r)).toMatch(/mixed/i);
  });

  it("read ending 10 bp past the TSD → inconclusive (short anchor)", () => {
    const read = SEQ.slice(TS - 300, TE + 10);
    const r = run(read);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/does not extend/);
  });

  it("read that stops before the TSD → only the anchor reason; no quality verdict on bases it does not have", () => {
    const quals = Array<number>(200).fill(40);
    quals[0] = 5; // a bad first base must not be reported as "near the excision site"
    const r = run(SEQ.slice(TE + 40, TE + 240), { quals }, { trim: { start: 0, end: 200 } });
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/does not extend/);
    expect(reasonsText(r)).not.toMatch(/near the excision site have low quality/);
    expect(r.metrics.minJunctionQ).toBeNull();
    expect(r.metrics.maxJunctionSecondary).toBeNull();
  });

  it("low-quality base at an event 45 bp from the TSD → inconclusive naming the event", () => {
    const a = TS - 45;
    const read = del(a, a + 2);
    const quals = Array<number>(read.length).fill(40);
    quals[a - R0 - 1] = 12; // read base just left of the gap
    const r = run(read, { quals });
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("deletion_footprint");
    expect(reasonsText(r)).toMatch(/2-bp deletion/);
    expect(reasonsText(r)).toMatch(/Q12/);
    // The TSD±20 window itself is clean.
    expect(r.metrics.minJunctionQ).toBe(40);
  });

  it("too few good bases after trimming → inconclusive", () => {
    const r = run(SEQ.slice(TS - 30, TE + 30));
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/good enough/);
  });

  it("explicit trim is honoured", () => {
    const r = run(PRECISE, {}, { trim: { start: 100, end: 500 } });
    expect(r.trim).toEqual({ start: 100, end: 500 });
    expect(r.reads?.forward.seq).toBe(PRECISE.slice(100, 500));
    expect(r.call).toBe("precise_excision");
  });
});

describe("classifyRead — known parental variants", () => {
  const withVariant = (idx: number, parents: string[]) => {
    const ref = SEQ[idx]!;
    const alt = ref === "A" ? "G" : "A";
    const l = LocusSchema.parse({
      ...baseLocus,
      variantsByPopulation: { Pop1: [{ pos: gposOf(idx), ref, alts: [alt], parents, partial: false }] },
    });
    const read = PRECISE.slice(0, idx - R0) + alt + PRECISE.slice(idx - R0 + 1);
    return { l, read, a: buildExpectedAlleles(l, "Pop1", "HEG4", MPING) };
  };

  it("read carries the other parent's masked SNP 5 bp from the TSD → precise, event flagged knownVariant", () => {
    const { read, a } = withVariant(TE + 4, ["NB"]);
    expect(a.masked).toHaveLength(1);
    const r = classifyRead(synthesizeTrace(read), a);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("precise_excision");
    expect(r.events).toEqual([]);
    expect(r.knownVariantEvents).toHaveLength(1);
    expect(r.knownVariantEvents[0]!.knownVariant).toBe(true);
    expect(r.knownVariantEvents[0]!.type).toBe("X");
  });

  it("the same SNP not listed as a parental variant → complex_footprint (control)", () => {
    const { read } = withVariant(TE + 4, ["NB"]);
    const r = classifyRead(synthesizeTrace(read), alleles);
    expect(r.call).toBe("complex_footprint");
  });

  it("a masked variant right at the TSD → inconclusive", () => {
    const { l } = withVariant(TE + 1, ["NB"]);
    const a = buildExpectedAlleles(l, "Pop1", "HEG4", MPING);
    const r = classifyRead(synthesizeTrace(PRECISE), a);
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("precise_excision");
    expect(reasonsText(r)).toMatch(/known difference between the parents sits right at the excision site/);
  });
});

describe("classifyEntry", () => {
  it("wraps donor + allele building and classifies", () => {
    const r = classifyEntry({ trace: synthesizeTrace(del(TS - 3, TS)), locus, entry, mping: MPING });
    expect(r.donor).toBe("HEG4");
    expect(r.call).toBe("deletion_footprint");
  });

  it("unsupported locus geometry → inconclusive, instructor review", () => {
    const bad = LocusSchema.parse({ ...baseLocus, geometry: "unsupported", unsupportedReason: "Nine-bp target site.", targetLength: 9 });
    const r = classifyEntry({ trace: synthesizeTrace(PRECISE), locus: bad, entry, mping: MPING });
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("inconclusive");
    expect(r.reasons[0]).toMatch(/^This site needs instructor review: Nine-bp target site\./);
    expect(r.alleles).toBeNull();
  });

  it("forceOrientation passes through", () => {
    const r = classifyEntry({ trace: synthesizeTrace(reverseComplement(PRECISE)), locus, entry, mping: MPING, forceOrientation: "reverse" });
    expect(r.call).toBe("precise_excision");
    expect(r.candidates.every((c) => c.orientation === "reverse")).toBe(true);
  });
});

describe("classifyEntry — real Pop1 empty-window locus", () => {
  const index = IndexSchema.parse(readJson(join(DATA, "index.json")));
  const loadLocus = (e: IndexEntry) => LocusSchema.parse(readJson(join(DATA, "loci", e.locusFile)));
  const pick = index.entries
    .filter((e) => e.population === "Pop1")
    .map((e) => ({ e, l: loadLocus(e) }))
    .find(({ e, l }) => {
      if (l.geometry !== "empty_window") return false;
      const a = buildExpectedAlleles(l, e.population, donorForEntry(e.donorParents, e.parentHeg4), MPING);
      const { start, end } = a.empty.tsd;
      // Room for 300 bp each side and no known parental difference near the junction.
      return start >= 300 && end + 300 <= a.empty.seq.length && a.applied.length > 0 &&
        a.masked.every((v) => Math.abs(v.pos - a.empty.gpos[start]!) > 80);
    });

  it("synthetic read with a 3-bp deletion → deletion_footprint whose signature reconstructs the read", () => {
    expect(pick).toBeDefined();
    const { e, l } = pick!;
    const a = buildExpectedAlleles(l, e.population, donorForEntry(e.donorParents, e.parentHeg4), MPING);
    const { start, end } = a.empty.tsd;
    const read = a.empty.seq.slice(start - 300, start - 3) + a.empty.seq.slice(start, end + 300);
    const r = classifyEntry({ trace: synthesizeTrace(read), locus: l, entry: e, mping: MPING });
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
    const parsed = parseSignature(r.signature);
    expect(parsed.kind).toBe("events");
    if (parsed.kind !== "events") return;
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0]!.length).toBe(3);
    const rebuilt = applyEvents(a.empty, parsed.events);
    expect(rebuilt).toContain(read);
    expect(rebuilt.length).toBe(a.empty.seq.length - 3);
  });
});
