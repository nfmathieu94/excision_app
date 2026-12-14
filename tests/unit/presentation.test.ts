import { describe, expect, it } from "vitest";
import {
  CALL_INFO,
  CALL_TYPES,
  describeGeneContext,
  describeMetrics,
  describeSiteSource,
  groupReasons,
} from "@/core/presentation";
import { DEFAULT_SETTINGS } from "@/core/settings";

describe("call types", () => {
  it("lists all six calls with a label and a one-line definition", () => {
    expect(CALL_TYPES).toEqual([
      "precise_excision", "insertion_footprint", "deletion_footprint", "complex_footprint", "unchanged_insertion", "inconclusive",
    ]);
    for (const c of CALL_TYPES) {
      expect(CALL_INFO[c].label.length).toBeGreaterThan(3);
      expect(CALL_INFO[c].definition).toMatch(/\.$/);
    }
    expect(CALL_INFO.precise_excision.label).toBe("Precise excision");
  });
});

describe("site descriptions", () => {
  it("explains site sources in plain words", () => {
    expect(describeSiteSource("nonreference")).toMatch(/not in the reference genome/);
    expect(describeSiteSource("reference_genome")).toMatch(/reference genome already contains/);
    expect(describeSiteSource("adjacent_pair")).toMatch(/close together/);
    expect(describeSiteSource("weird")).toBe("weird");
  });

  it("describes gene context", () => {
    expect(describeGeneContext("intron", ["LOC_Os02g45510"])).toBe("In an intron of LOC_Os02g45510.");
    expect(describeGeneContext("CDS", ["LOC_A"])).toBe("In the protein-coding part of LOC_A.");
    expect(describeGeneContext("1kb_upstream", ["LOC_A", "LOC_B"])).toBe("Within about 1 kb upstream of LOC_A and LOC_B.");
    expect(describeGeneContext("3kb_downstream", ["LOC_A", "LOC_B", "LOC_C"])).toBe("About 3 kb downstream of LOC_A, LOC_B and LOC_C.");
    expect(describeGeneContext("five_prime_UTR", ["LOC_A"])).toBe("In the 5′ untranslated region (UTR) of LOC_A.");
    expect(describeGeneContext("intergenic", [])).toBe("Between genes (not in or right next to a gene).");
    expect(describeGeneContext("mystery", ["LOC_A"])).toBe("mystery: LOC_A.");
  });
});

describe("groupReasons", () => {
  it("separates per-change reasons from general ones and summarises them", () => {
    const g = groupReasons([
      "The read does not extend at least 30 bp past both sides of the excision site, so a change near the edge could be missed.",
      "The 2-bp deletion at position 100 sits on a base with quality score 12 (need at least 20), so it may be a basecalling error.",
      "The insertion of C after position 120 is 40 bp from the excision site and rests on bases with quality score 22 (need at least 30 this far from the site).",
      "A 1-bp change inside a run of 7 A's, 40 bp from the site, is a common sequencing slip; check the chromatogram before trusting it.",
      "The substitution A→G at position 130 is too close to the end of the matching part of the read to judge.",
    ]);
    expect(g.general).toHaveLength(1);
    expect(g.events).toHaveLength(4);
    expect(g.eventSummary).toBe("4 problems with specific changes the app found:");
  });

  it("has no summary when no reason is about a specific change", () => {
    expect(groupReasons(["Only 50 bases are good enough."])).toEqual({ general: ["Only 50 bases are good enough."], events: [], eventSummary: null });
    expect(groupReasons(["The 1-bp deletion at position 5 includes bases the basecaller could not decide (N)."]).eventSummary)
      .toBe("1 problem with a specific change the app found:");
  });
});

describe("describeMetrics", () => {
  it("phrases metrics in plain words and flags failures", () => {
    const m = describeMetrics(
      { trimmedLength: 412, scoreMargin: 150, flankIdentity: 0.991, minJunctionQ: 12, maxJunctionSecondary: 0.42 },
      DEFAULT_SETTINGS,
    );
    expect(m.map((x) => x.label)).toEqual([
      "Bases used after trimming", "How clearly the read prefers one expected sequence", "Match away from the site",
      "Lowest quality score near the site", "Tallest second peak near the site",
    ]);
    expect(m[0]).toMatchObject({ value: "412", ok: true });
    expect(m[2]).toMatchObject({ value: "99.1%", ok: true });
    expect(m[3]).toMatchObject({ value: "12", ok: false });
    expect(m[4]).toMatchObject({ value: "42% of the main peak", ok: false });
  });

  it("says when the read does not reach the site", () => {
    const m = describeMetrics({ trimmedLength: 40, scoreMargin: 0, flankIdentity: 0, minJunctionQ: null, maxJunctionSecondary: null }, DEFAULT_SETTINGS);
    expect(m[3]).toMatchObject({ value: "not reached", ok: null });
    expect(m[0]!.ok).toBe(false);
  });
});
