import { describe, expect, it } from "vitest";
import { classAgree, hasBadNote, insertionsBefore, pipelineNetIndel, reasonCategory, wilson } from "../../scripts/lib/concordance";

describe("concordance helpers", () => {
  it("wilson 95% interval", () => {
    expect(wilson(0, 0)).toBeNull();
    const [lo, hi] = wilson(10, 10)!;
    expect(lo).toBeCloseTo(0.7225, 3);
    expect(hi).toBeCloseTo(1, 6);
    const [lo2, hi2] = wilson(5, 10)!;
    expect(lo2).toBeCloseTo(0.2366, 3);
    expect(hi2).toBeCloseTo(0.7634, 3);
  });

  it("class agreement maps app calls to pipeline footprint_status", () => {
    expect(classAgree("precise_excision", "perfect")).toBe(true);
    expect(classAgree("precise_excision", "footprint")).toBe(false);
    expect(classAgree("deletion_footprint", "footprint")).toBe(true);
    expect(classAgree("complex_footprint", "perfect")).toBe(false);
    expect(classAgree("unchanged_insertion", "footprint")).toBe(false);
    expect(classAgree("inconclusive", "footprint")).toBeNull();
    expect(classAgree("deletion_footprint", "no_call")).toBeNull();
  });

  it("pipeline net indel from signature, else the net-indel column", () => {
    expect(pipelineNetIndel({ footprint_signature: "Perfect", footprint_net_indel_bp: "" })).toBe(0);
    expect(pipelineNetIndel({ footprint_signature: "100_D_6-110_I_AT", footprint_net_indel_bp: "-4" })).toBe(-4);
    expect(pipelineNetIndel({ footprint_signature: "+1:ATGCAA", footprint_net_indel_bp: "" })).toBe(1);
    expect(pipelineNetIndel({ footprint_signature: "", footprint_net_indel_bp: "-2" })).toBe(-2);
    expect(pipelineNetIndel({ footprint_signature: "", footprint_net_indel_bp: "" })).toBeNull();
  });

  it("categorizes the classifier's reason texts", () => {
    const cases: [string, string][] = [
      ["The read does not extend at least 30 bp past both sides of the excision site, so a change near the edge could be missed.", "does not cover site"],
      ["Only 40 bases are good enough to use after trimming the low-quality ends (need at least 80).", "low quality"],
      ["Some bases near the excision site have low quality: lowest quality score 12 (need at least 20), so differences there may be basecalling errors.", "low quality"],
      ["The 2-bp deletion at position 5 sits on a base with quality score 15 (need at least 20), so it may be a basecalling error.", "low quality"],
      ["Overlapping peaks near the excision site (second peak 45% as tall as the main one; limit 30%) suggest a mixed sample or two different alleles.", "mixed"],
      ["Overlapping peaks downstream of the site suggest a mixture of DNA molecules (4 positions with a second peak above 30% of the main one).", "mixed"],
      ["The read matches the empty site and the mPing-containing version about equally well (alignment score difference 3; need at least 20), so it cannot tell them apart.", "margin"],
      ["The read stops matching the expected sequence 12 bp from the excision site; there may be a change there the app cannot describe.", "unaligned tail"],
      ["A known difference between the parents sits right at the excision site, so the footprint cannot be judged automatically.", "variant"],
      ["This change overlaps a place where the two parent strains already differ, so the app can't tell a footprint from the parental difference.", "variant"],
      ["The read differs from the expected sequence exactly where this parent is listed as differing from the reference genome; the parental difference may not be real, so the footprint can't be judged automatically.", "variant"],
      ["Because the read does not reach the excision site, it matches the empty site and the mPing-containing version about equally well (alignment score difference 0; need at least 20), so it cannot tell them apart.", "margin"],
      ["The only change is a single changed base (position 9, quality 40). mPing footprints are usually small insertions or deletions, so this could be a sequencing error or an unlisted difference between the parents.", "substitution-only"],
      ["A 1-bp change inside a run of 7 A's, 33 bp from the site, is a common sequencing slip; check the chromatogram before trusting it.", "homopolymer"],
      ["The 1-bp deletion at position 5 is 40 bp from the excision site and rests on bases with quality score 25 (need at least 30 this far from the site).", "far-event quality"],
      ["This site needs instructor review: target length 9", "other"],
    ];
    for (const [r, c] of cases) expect(reasonCategory(r), r).toBe(c);
  });

  it("flags sheet notes mentioning bad/failed without exposing them", () => {
    expect(hasBadNote("bad read")).toBe(true);
    expect(hasBadNote("Failed")).toBe(true);
    expect(hasBadNote("rerun later")).toBe(false);
    expect(hasBadNote(undefined)).toBe(false);
  });

  it("insertionsBefore reads a pipeline insertion as inserted BEFORE pos (app: after pos)", () => {
    expect(insertionsBefore([
      { type: "I", genomicPos: 100, length: 2, seq: "AT" },
      { type: "D", genomicPos: 105, length: 1, seq: "" },
      { type: "X", genomicPos: 107, length: 1, seq: "C" },
    ])).toEqual([
      { type: "I", genomicPos: 99, length: 2, seq: "AT" },
      { type: "D", genomicPos: 105, length: 1, seq: "" },
      { type: "X", genomicPos: 107, length: 1, seq: "C" },
    ]);
  });
});
