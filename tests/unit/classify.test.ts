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
    // Far from the site (outside TSD±20) the stricter far-event threshold applies.
    expect(reasonsText(r)).toMatch(/is 43 bp from the excision site and rests on bases with quality score 12 \(need at least 30 this far from the site\)/);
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

  it("the same SNP not listed as a parental variant → substitution-only evidence, inconclusive (control)", () => {
    const { read } = withVariant(TE + 4, ["NB"]);
    const r = classifyRead(synthesizeTrace(read), alleles);
    expect(r.tentativeCall).toBe("complex_footprint");
    expect(r.call).toBe("inconclusive");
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

// Review round 1: cases where the first version gave confident wrong calls.
/** Toy locus with custom flanks / variants (same window layout as the main toy locus). */
function mkLocus(left: string, right: string, variants: unknown[] = []) {
  const seq = left + "TAA" + right;
  const l = LocusSchema.parse({ ...baseLocus, sequence: seq, variantsByPopulation: { Pop1: variants }, windowEnd: W0 + seq.length - 1 });
  const a = buildExpectedAlleles(l, "Pop1", "HEG4", MPING);
  const p = seq.slice(TS - 300, TE + 300);
  /** Delete allele [x, y) from the precise read of this locus. */
  const d = (x: number, y: number) => p.slice(0, x - R0) + p.slice(y - R0);
  return { seq, a, p, d };
}
const SWALLOW = /overlaps a place where the two parent strains already differ/;

describe("review: footprints overlapping known parental variants", () => {
  // Masked multi-allelic CA>C,CAA at TE+8..TE+9 (other parent).
  const ca = mkLocus(LEFT, RIGHT.slice(0, 8) + "CAG" + RIGHT.slice(11),
    [{ pos: gposOf(TE + 8), ref: "CA", alts: ["C", "CAA"], parents: ["NB"], partial: false }]);

  it("the parental 1-bp deletion itself is a known variant → precise", () => {
    const r = classifyRead(synthesizeTrace(ca.d(TE + 9, TE + 10)), ca.a);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("precise_excision");
    expect(r.knownVariantEvents).toHaveLength(1);
    expect(r.notes).toContain("1 difference sits where the two parent strains are already known to differ, so it was not counted as a footprint.");
  });

  it("a 3-bp deletion over a 1-bp masked deletion is not the parental allele → inconclusive", () => {
    const r = classifyRead(synthesizeTrace(ca.d(TE + 9, TE + 12)), ca.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(SWALLOW);
  });

  it("a 10-bp footprint deletion swallowing the masked variant → inconclusive", () => {
    const r = classifyRead(synthesizeTrace(ca.d(TE, TE + 10)), ca.a);
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("deletion_footprint");
    expect(reasonsText(r)).toMatch(SWALLOW);
  });

  // Masked SNP at TE+6.
  const snpRef = SEQ[TE + 6]!;
  const snp = mkLocus(LEFT, RIGHT,
    [{ pos: gposOf(TE + 6), ref: snpRef, alts: [snpRef === "A" ? "G" : "A"], parents: ["NB"], partial: false }]);

  it("a 12-bp deletion covering a masked SNP → inconclusive", () => {
    const r = classifyRead(synthesizeTrace(snp.d(TE, TE + 12)), snp.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(SWALLOW);
  });

  it("a 2-bp insertion at a masked SNP → inconclusive", () => {
    const k = TE + 6 - R0;
    const r = classifyRead(synthesizeTrace(snp.p.slice(0, k) + "GG" + snp.p.slice(k)), snp.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(SWALLOW);
  });

  it("a substitution to a base other than the masked ALT → inconclusive", () => {
    const k = TE + 6 - R0;
    const other = "ACGT".split("").find((b) => b !== snpRef && b !== (snpRef === "A" ? "G" : "A"))!;
    const r = classifyRead(synthesizeTrace(snp.p.slice(0, k) + other + snp.p.slice(k + 1)), snp.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(SWALLOW);
  });

  // Masked AA>A,* at TE+4..TE+5 inside an A run that touches the TSD (TAA + AAAAAAA + C): the indel can slide into
  // the TSD, so the junction cannot be judged whatever the read shows.
  const run9 = mkLocus(LEFT, "AAAAAAAC" + RIGHT.slice(8),
    [{ pos: gposOf(TE + 4), ref: "AA", alts: ["A", "*"], parents: ["NB"], partial: false }]);

  it.each([
    ["4-bp deletion in the A run", TE, TE + 4],
    ["5-bp deletion including TSD As", TS + 1, TS + 6],
    ["1-bp deletion of a TSD A", TS + 2, TS + 3],
  ])("masked indel in a run sliding into the TSD: %s → inconclusive", (_n, x, y) => {
    const r = classifyRead(synthesizeTrace(run9.d(x, y)), run9.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/known difference between the parents sits right at the excision site/);
  });
});

describe("review: unaligned read tails and events at alignment ends", () => {
  it("read to TE+45 with a 4-bp deletion at TE+36 (aligner clips the tail) → inconclusive", () => {
    const ends = SEQ.slice(TS - 300, TE + 45);
    const k = TE + 36 - R0;
    const r = run(ends.slice(0, k) + ends.slice(k + 4));
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/stops matching the expected sequence \d+ bp from the excision site/);
  });

  it("35 bp of correct flank then 150 bp of unrelated high-quality sequence → inconclusive", () => {
    const r = run(SEQ.slice(TS - 300, TE + 35) + randomDna(150, makeRng(5)));
    expect(r.call).toBe("inconclusive");
    // The alignment may run a few bases into the random tail by chance (here it reaches 44 bp).
    expect(reasonsText(r)).toMatch(/stops matching the expected sequence (3[5-9]|4\d) bp from the excision site/);
  });

  it("unaligned tail on the left (reverse read) → inconclusive", () => {
    const r = run(reverseComplement(randomDna(150, makeRng(6)) + SEQ.slice(TS - 35, TE + 300)));
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/stops matching the expected sequence 35 bp from the excision site/);
  });

  it("alignment that starts past the TSD reports its real distance, not 0 bp", () => {
    const r = run(randomDna(150, makeRng(8)) + SEQ.slice(TE + 7, TE + 300));
    const t0 = r.best!.alignment.targetStart;
    expect(t0).toBeGreaterThan(TE);
    expect(reasonsText(r)).toContain(`stops matching the expected sequence ${t0 - TE} bp from the excision site`);
  });

  it("a clean read that simply ends 40 bp past the TSD is not penalised", () => {
    const r = run(SEQ.slice(TS - 300, TE + 40));
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("precise_excision");
  });

  it("a substitution 3 bases from the end of the alignment → inconclusive", () => {
    const read = SEQ.slice(TS - 300, TE + 40);
    const k = TE + 37 - R0;
    const r = run(read.slice(0, k) + (read[k] === "G" ? "C" : "G") + read.slice(k + 1));
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/too close to the end of the matching part of the read/);
  });
});

describe("review: mixed peaks beyond the quality window", () => {
  it("precise + 1-bp-deletion mixture from TE+50 onward → inconclusive", () => {
    const k = TE + 50 - R0;
    const shifted = PRECISE.slice(0, k) + PRECISE.slice(k + 1);
    const mixedAt: Record<number, string> = {};
    for (let i = k; i < PRECISE.length - 1; i++) if (shifted[i] !== PRECISE[i]) mixedAt[i] = shifted[i]!;
    const r = run(PRECISE, { mixedAt, mixedFraction: 0.8 });
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("precise_excision");
    expect(reasonsText(r)).toMatch(/overlapping peaks downstream of the site suggest a mixture of DNA molecules/i);
  });

  it("a single mixed position away from events stays below the threshold", () => {
    const k = TE + 50 - R0;
    const r = run(PRECISE, { mixedAt: { [k]: PRECISE[k] === "A" ? "C" : "A" }, mixedFraction: 0.5 });
    expect(r.call).toBe("precise_excision");
  });
});

describe("review: reason wording and de-duplication", () => {
  it("score margin is described as an alignment score difference", () => {
    const r = run(LEFT.slice(150) + "TAA");
    expect(reasonsText(r)).toMatch(/alignment score difference 0/);
  });

  it("a low-quality base inside the quality window that is also an event is reported once", () => {
    const k = TE + 5 - R0;
    const read = PRECISE.slice(0, k) + (PRECISE[k] === "G" ? "C" : "G") + PRECISE.slice(k + 1);
    const quals = Array<number>(read.length).fill(40);
    quals[k] = 9;
    const r = run(read, { quals });
    expect(r.call).toBe("inconclusive");
    expect(r.reasons.filter((x) => /quality score 9/.test(x))).toHaveLength(1);
  });

  it("an event on a base without a genome coordinate adds the approximate-signature note", () => {
    // HEG4 carries an applied C>CGT insertion at TE+10; the read lacks the inserted GT.
    const right = RIGHT.slice(0, 10) + "CA" + RIGHT.slice(12);
    const l = mkLocus(LEFT, right, [{ pos: gposOf(TE + 10), ref: "C", alts: ["CGT"], parents: ["HEG4"], partial: false }]);
    expect(l.a.applied).toHaveLength(1);
    const e = l.a.empty.seq;
    const read = e.slice(TS - 300, TE + 11) + e.slice(TE + 13, TE + 302);
    const r = classifyRead(synthesizeTrace(read), l.a);
    // Since the applied-variant guard (2026-12-14) this read, which lacks the parental insertion, is inconclusive.
    expect(r.tentativeCall).toBe("deletion_footprint");
    expect(r.call).toBe("inconclusive");
    expect(r.notes.some((n) => /approximate/.test(n))).toBe(true);
  });
});

// User decision 2026-12-13: cautious call policy for borderline evidence.
describe("cautious policy: substitution-only evidence", () => {
  const subAt = (idx: number, read = PRECISE) => {
    const k = idx - R0;
    return read.slice(0, k) + (read[k] === "G" ? "C" : "G") + read.slice(k + 1);
  };

  it("a single substitution near the TSD → inconclusive, tentative complex", () => {
    const r = run(subAt(TE + 2));
    expect(r.tentativeCall).toBe("complex_footprint");
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toContain(`The only change is a single changed base (position ${gposOf(TE + 2)}, quality 40). mPing footprints are usually small insertions or deletions, so this could be a sequencing error or an unlisted difference between the parents.`);
  });

  it("two substitutions → plural wording", () => {
    const r = run(subAt(TS - 5, subAt(TE + 2)));
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/The only changes are 2 changed bases \(positions \d+, \d+; qualities 40, 40\)/);
  });

  it("a substitution together with an indel stays a confident complex_footprint", () => {
    const r = run(del(TS - 2, TS, subAt(TE + 2)));
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("complex_footprint");
  });
});

describe("cautious policy: stricter quality for far events", () => {
  const far = TS - 45; // 2-bp deletion [TS-45, TS-43): outside TSD±20
  const farRead = del(far, far + 2);
  const withQ = (read: string, k: number, q: number) => {
    const quals = Array<number>(read.length).fill(40);
    quals[k] = q;
    return quals;
  };

  it("far event on Q40 bases → confident deletion_footprint", () => {
    const r = run(farRead);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
  });

  it("far event on a Q25 base → inconclusive (need 30 this far)", () => {
    const r = run(farRead, { quals: withQ(farRead, far - R0 - 1, 25) });
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("deletion_footprint");
    expect(reasonsText(r)).toMatch(/quality score 25 \(need at least 30 this far from the site\)/);
  });

  it("near event on a Q25 base keeps the junction threshold (20) → confident", () => {
    const read = del(TS - 3, TS);
    const r = run(read, { quals: withQ(read, TS - 3 - R0 - 1, 25) });
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
  });
});

describe("cautious policy: homopolymer slips", () => {
  /** Toy locus whose right flank has C + 8 A's + G starting at TE+off. */
  const runLocus = (off: number) => mkLocus(LEFT, RIGHT.slice(0, off - 1) + "CAAAAAAAAG" + RIGHT.slice(off + 9));

  it("1-bp deletion inside a run of 8 A's far from the site → inconclusive", () => {
    const l = runLocus(30); // run = TE+30..TE+37
    const r = classifyRead(synthesizeTrace(l.d(TE + 33, TE + 34)), l.a);
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("deletion_footprint");
    expect(reasonsText(r)).toMatch(/A 1-bp change inside a run of 8 A's, \d+ bp from the site, is a common sequencing slip; check the chromatogram before trusting it\./);
  });

  it("1-bp insertion of A inside the same far run → inconclusive", () => {
    const l = runLocus(30);
    const k = TE + 33 - R0;
    const r = classifyRead(synthesizeTrace(l.p.slice(0, k) + "A" + l.p.slice(k)), l.a);
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("insertion_footprint");
    expect(reasonsText(r)).toMatch(/inside a run of 8 A's/);
  });

  it("insertion of a different base next to the far run is not a slip → confident", () => {
    const l = runLocus(30);
    const k = TE + 33 - R0;
    const r = classifyRead(synthesizeTrace(l.p.slice(0, k) + "T" + l.p.slice(k)), l.a);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("insertion_footprint");
  });

  it("1-bp deletion in a run of 8 A's within ±20 of the TSD → still called, with a note", () => {
    const l = runLocus(5); // run = TE+5..TE+12
    const r = classifyRead(synthesizeTrace(l.d(TE + 8, TE + 9)), l.a);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
    expect(r.notes.some((n) => /run of 8 A's/.test(n))).toBe(true);
  });
});

describe("cautious policy: downstream mixing", () => {
  it("a real 3-bp deletion with a mixture downstream of the site → inconclusive", () => {
    const read = del(TS - 3, TS);
    const k = TE + 50 - R0 - 3; // read index of allele TE+50
    const shifted = read.slice(0, k) + read.slice(k + 1);
    const mixedAt: Record<number, string> = {};
    for (let i = k; i < read.length - 1; i++) if (shifted[i] !== read[i]) mixedAt[i] = shifted[i]!;
    const r = run(read, { mixedAt, mixedFraction: 0.8 });
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("deletion_footprint");
    expect(reasonsText(r)).toMatch(/mixture of DNA molecules/);
  });
});

// Re-review: per-event checks must cover every equivalent placement of an indel.
describe("review 2: event quality over all equivalent placements", () => {
  // Right flank with AAGG|TGAA at TE+36..TE+43 (insertion point TE+40) and ACTCTG at TE+38..TE+43.
  const gIns = mkLocus(LEFT, RIGHT.slice(0, 35) + "CAAGGTGAAC" + RIGHT.slice(45));
  const ct = mkLocus(LEFT, RIGHT.slice(0, 38) + "ACTCTG" + RIGHT.slice(44));
  const gRead = (() => { const k = TE + 40 - R0; return gIns.p.slice(0, k) + "G" + gIns.p.slice(k); })();
  const ctRead = ct.d(TE + 41, TE + 43);

  it("G inserted into AAGG|TGAA at TSD+40 on Q40 bases → confident insertion (control)", () => {
    const r = classifyRead(synthesizeTrace(gRead), gIns.a);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("insertion_footprint");
  });

  it("same insertion with Q22 on the inserted base (not the left-normalized one) → inconclusive", () => {
    const quals = Array<number>(gRead.length).fill(40);
    quals[TE + 40 - R0] = 22;
    const r = classifyRead(synthesizeTrace(gRead, { quals }), gIns.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/quality score 22 \(need at least 30 this far from the site\)/);
  });

  it("CT deleted from CTCT at TSD+40 on Q40 bases → confident deletion (control)", () => {
    const r = classifyRead(synthesizeTrace(ctRead), ct.a);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
  });

  it("same deletion with Q22 at the actual gap → inconclusive", () => {
    const quals = Array<number>(ctRead.length).fill(40);
    quals[TE + 43 - R0 - 2] = 22; // read base right after the real gap (allele TE+43)
    const r = classifyRead(synthesizeTrace(ctRead, { quals }), ct.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/quality score 22 \(need at least 30 this far from the site\)/);
  });
});

describe("review 2: far substitutions alongside an indel", () => {
  const subAt = (idx: number, read: string) => {
    const k = idx - R0;
    return read.slice(0, k) + (read[k] === "G" ? "C" : "G") + read.slice(k + 1);
  };

  it("3-bp deletion at the TSD + Q35 substitution 45 bp away → deletion_footprint with a note", () => {
    const read = subAt(TS - 45, del(TS - 3, TS));
    const quals = Array<number>(read.length).fill(40);
    quals[TS - 45 - R0] = 35;
    const r = run(read, { quals });
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("deletion_footprint");
    expect(r.signature).toBe(`${gposOf(leftmostDeletion(SEQ, TS - 3, 3))}_D_3`);
    expect(r.notes).toContain(`A single changed base 44 bp from the site (position ${gposOf(TS - 45)}) was not counted; it may be an unlisted difference between the parents or a sequencing error.`);
  });

  it("a lone far substitution is still inconclusive", () => {
    const r = run(subAt(TS - 45, PRECISE));
    expect(r.call).toBe("inconclusive");
    expect(r.tentativeCall).toBe("complex_footprint");
    expect(reasonsText(r)).toMatch(/The only change is a single changed base/);
  });
});

describe("review 2: mixed-position reason is not repeated for event bases", () => {
  it("overlapping peaks only on an insertion's bases → one per-event reason, no downstream-mixture reason", () => {
    const k = TE + 40 - R0;
    const read = PRECISE.slice(0, k) + "CGT" + PRECISE.slice(k);
    const mixedAt: Record<number, string> = { [k]: "A", [k + 1]: "A", [k + 2]: "C" };
    const r = run(read, { mixedAt, mixedFraction: 0.6 });
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(/sits on overlapping peaks/);
    expect(reasonsText(r)).not.toMatch(/mixture of DNA molecules/);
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

// Found by the private concordance run (Task 19, 2026-12-13): on Pop3|B_94|Chr9:21287939 four uncounted
// substitutions on variant-inserted bases (null gpos) were all reported as "position 21287953" with different
// distances. Notes must locate such a base like describeEvent does ("the base k bp past position P").
describe("concordance finding: notes on bases without a genome coordinate", () => {
  const ref = RIGHT[30]!;
  const v = mkLocus(LEFT, RIGHT, [{ pos: gposOf(TE + 30), ref, alts: [ref + "CGTAC"], parents: ["HEG4"], partial: false }]);
  it("an uncounted substitution on a variant-inserted base names its offset, not just the anchor", () => {
    const k = TE + 33; // 3rd inserted base (anchor TE+30, gposOffset 3)
    const p = v.a.empty.seq.slice(TS - 300, TE + 305);
    const subbed = p.slice(0, k - R0) + (p[k - R0] === "G" ? "C" : "G") + p.slice(k - R0 + 1);
    const read = subbed.slice(0, TS - 3 - R0) + subbed.slice(TS - R0);
    const r = classifyRead(synthesizeTrace(read), v.a);
    expect(r.uncountedEvents).toHaveLength(1);
    expect(r.uncountedEvents[0]!.gposOffset).toBe(3);
    expect(r.notes.join(" | ")).toMatch(new RegExp(`3 bp past position ${gposOf(TE + 30)}, inside an inserted parental sequence`));
  });

  it("the substitution-only reason also names the offset of a base without a genome coordinate", () => {
    const k = TE + 33;
    const p = v.a.empty.seq.slice(TS - 300, TE + 305);
    const read = p.slice(0, k - R0) + (p[k - R0] === "G" ? "C" : "G") + p.slice(k - R0 + 1);
    const r = classifyRead(synthesizeTrace(read), v.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(new RegExp(`The only change is a single changed base \\(the base 3 bp past position ${gposOf(TE + 30)}, inside an inserted parental sequence, quality 40\\)`));
  });
});

// Controller decision 2026-12-14 (after the concordance run): a difference on or next to an APPLIED parental
// variant means the expected allele may be wrong for this RIL (Pop3|B_94|Chr9:21287939: the read lacked A119's
// listed insertions and carried an 18-bp footprint; the app called a +1 complex footprint).
describe("applied-variant guard", () => {
  const ref = RIGHT[8]!;
  const INS = "CGTACGTTCA";
  const av = mkLocus(LEFT, RIGHT, [{ pos: gposOf(TE + 8), ref, alts: [ref + INS], parents: ["HEG4"], partial: false }]);
  const FOOT = "TTAGCATCCGATGCAGTC"; // 18 bp, inserted before allele index TS - 2
  const APPLIED = /exactly where this parent is listed as differing from the reference genome/;

  it("read lacking the applied insertion, with an 18-bp footprint → inconclusive", () => {
    const p = av.seq.slice(TS - 300, TE + 300); // reference sequence: no parental insertion
    const read = p.slice(0, TS - 2 - R0) + FOOT + p.slice(TS - 2 - R0);
    const r = classifyRead(synthesizeTrace(read), av.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(APPLIED);
    expect(r.reasons.filter((x) => APPLIED.test(x))).toHaveLength(1);
  });

  it("read carrying the applied insertion with the same footprint → insertion_footprint", () => {
    const p = av.a.empty.seq.slice(TS - 300, TE + 300 + INS.length);
    const read = p.slice(0, TS - 2 - R0) + FOOT + p.slice(TS - 2 - R0);
    const r = classifyRead(synthesizeTrace(read), av.a);
    expect(reasonsText(r)).toBe("");
    expect(r.call).toBe("insertion_footprint");
    expect(r.events).toHaveLength(1);
  });

  it("a deletion ending 1 bp before the applied variant → inconclusive", () => {
    const p = av.a.empty.seq.slice(TS - 300, TE + 300 + INS.length);
    // delete allele [TE + 2, TE + 7): the variant's REF base is TE + 8, so one base (TE + 7) lies between them
    const read = p.slice(0, TE + 2 - R0) + p.slice(TE + 7 - R0);
    const r = classifyRead(synthesizeTrace(read), av.a);
    expect(r.call).toBe("inconclusive");
    expect(reasonsText(r)).toMatch(APPLIED);
  });
});

// Controller decision 2026-12-14: coverage is the real problem when a read stops before the site, so its reason
// comes first; the score-margin reason (a consequence) goes last and says so.
describe("reason order when the read does not reach the site", () => {
  it("coverage reason first; margin reason last and tied to coverage", () => {
    const read = PRECISE.slice(0, TS - 40 - R0); // ends 40 bp before the TSD
    const r = run(read);
    expect(r.call).toBe("inconclusive");
    expect(r.reasons[0]).toMatch(/does not extend at least 30 bp past both sides of the excision site/);
    const m = r.reasons.findIndex((x) => /about equally well/.test(x));
    expect(m).toBe(r.reasons.length - 1);
    expect(r.reasons[m]).toMatch(/^Because the read does not reach the excision site/);
  });
});
