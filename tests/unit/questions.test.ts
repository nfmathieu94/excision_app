import { describe, expect, it } from "vitest";
import type { CallType } from "@/core/classify";
import { initialInterpretation, interpretationReducer, type InterpretationState } from "@/core/interpretation";
import { LOCATION_CATEGORIES, type LocationCategory } from "@/core/location";
import { locationWorkflow, type AppLocation, type LocationState } from "@/core/locationAnswer";
import type { ReadWork, SiteWork } from "@/core/persistence";
import { CALL_TYPES } from "@/core/presentation";
import { DEFAULT_SETTINGS } from "@/core/settings";
import {
  CONTENT,
  footprintFinalCall,
  geneLookupLinks,
  INITIAL_QUESTION_STATE,
  isAnswered,
  isOutcomeSpecific,
  locationFinalCategory,
  lookupGeneIds,
  progress,
  questionState,
  unansweredRequired,
  visibleQuestions,
  type QuestionState,
} from "@/core/questions";

const TEXT = "The read joins the two flanks with nothing extra at all.";
const ids = (state: QuestionState) => visibleQuestions(CONTENT, state).map((q) => q.id);

const OUTCOME_IDS = {
  footprint: ["C-fp-origin", "C-fp-frame"],
  precise_excision: ["C-pe-meaning"],
  unchanged_insertion: ["C-ui-why"],
  inconclusive: ["C-inc-next"],
};
const CATEGORY_IDS = ["D-cds", "D-utr", "D-intron", "D-flank", "D-intergenic"];
const IMPACT_IDS = ["D-fp-impact", "D-pe-impact", "D-ui-impact", "D-inc-impact"];

function interp(student: CallType, app: CallType, opts: { reconcile?: CallType; complete?: boolean; revealed?: boolean } = {}): InterpretationState {
  let s = interpretationReducer(initialInterpretation(), { type: "submit", call: student, justification: TEXT });
  if (opts.revealed === false) return s;
  s = interpretationReducer(s, { type: "reveal", automatic: { call: app, tentativeCall: app, reasons: [] } });
  if (opts.reconcile) s = interpretationReducer(s, { type: "reconcile", text: TEXT, finalCall: opts.reconcile });
  if (opts.complete) s = interpretationReducer(s, { type: "complete" });
  return s;
}

const appLoc = (category: LocationCategory, geneId: string | null = "LOC_Os05g26140"): AppLocation => ({
  category,
  geneId,
  geneIds: geneId ? [geneId] : [],
  transcriptId: null,
  distanceBp: null,
  nearer: null,
});

function location(student: LocationCategory, app: LocationCategory, opts: { reconcile?: LocationCategory; revealed?: boolean } = {}): LocationState {
  const geneOf = (c: LocationCategory) => (c === "intergenic" ? null : "LOC_Os05g26140");
  let s = locationWorkflow.reducer(locationWorkflow.initial(), { type: "submit", answer: { category: student, geneId: geneOf(student) }, justification: TEXT });
  if (opts.revealed === false) return s;
  s = locationWorkflow.reducer(s, { type: "reveal", app: appLoc(app, geneOf(app)) });
  if (opts.reconcile) s = locationWorkflow.reducer(s, { type: "reconcile", text: TEXT, final: { category: opts.reconcile, geneId: geneOf(opts.reconcile) } });
  return s;
}

function readWith(interpretation: InterpretationState, sha = "a"): ReadWork {
  return {
    sha256: sha.repeat(64),
    fileName: "r.ab1",
    sampleName: "r",
    bases: 600,
    demoId: null,
    orientation: "forward",
    orientationChosenBy: "app",
    trim: { start: 0, end: 600 },
    settings: DEFAULT_SETTINGS,
    toolLog: [],
    alignmentExcerpt: null,
    interpretation,
  };
}
const site = (reads: ReadWork[], loc: LocationState = locationWorkflow.initial()): SiteWork => ({
  entryId: "e",
  reads,
  location: loc,
  locationExplanation: null,
  answers: {},
});

describe("final answers (the student's own, after reconciliation)", () => {
  it("footprint: none before the reveal; the submitted call when it agreed; none while a disagreement is unreconciled; the reconciled call after", () => {
    expect(footprintFinalCall(initialInterpretation())).toBeNull();
    expect(footprintFinalCall(interp("precise_excision", "precise_excision", { revealed: false }))).toBeNull();
    expect(footprintFinalCall(interp("precise_excision", "precise_excision"))).toBe("precise_excision");
    expect(footprintFinalCall(interp("precise_excision", "deletion_footprint"))).toBeNull();
    // The student's own final call, even when they keep their answer against the app.
    expect(footprintFinalCall(interp("precise_excision", "deletion_footprint", { reconcile: "precise_excision" }))).toBe("precise_excision");
    expect(footprintFinalCall(interp("inconclusive", "deletion_footprint", { reconcile: "deletion_footprint", complete: true }))).toBe("deletion_footprint");
  });

  it("location: same rules", () => {
    expect(locationFinalCategory(locationWorkflow.initial())).toBeNull();
    expect(locationFinalCategory(location("intron", "intron", { revealed: false }))).toBeNull();
    expect(locationFinalCategory(location("intron", "intron"))).toBe("intron");
    expect(locationFinalCategory(location("intron", "CDS"))).toBeNull();
    expect(locationFinalCategory(location("intron", "CDS", { reconcile: "intron" }))).toBe("intron");
  });

  it("questionState pools every read of the site; undefined site = nothing revealed", () => {
    expect(questionState(undefined)).toEqual(INITIAL_QUESTION_STATE);
    const s = questionState(
      site(
        [readWith(interp("precise_excision", "precise_excision", { complete: true }), "a"), readWith(interp("inconclusive", "deletion_footprint"), "b"), readWith(initialInterpretation(), "c")],
        location("1kb_upstream", "1kb_upstream"),
      ),
    );
    expect(s).toEqual({ footprintRevealed: true, finalCalls: ["precise_excision"], locationRevealed: true, finalCategory: "1kb_upstream" });
  });
});

describe("visibleQuestions", () => {
  it("before any reveal: tool cards, B, F and optional questions only — nothing outcome-specific, no C/D/E", () => {
    const v = visibleQuestions(CONTENT, INITIAL_QUESTION_STATE);
    expect(v.length).toBe(15 + 6 + 3 + 4);
    expect(v.some(isOutcomeSpecific)).toBe(false);
    expect(v.map((q) => q.part).filter((p) => p === "C" || p === "D" || p === "E")).toEqual([]);
  });

  it("revealed but not yet reconciled: C-compare and C-mechanism, no branch", () => {
    const st = questionState(site([readWith(interp("precise_excision", "deletion_footprint"))]));
    const v = ids(st);
    expect(v).toContain("C-compare");
    expect(v).toContain("C-mechanism");
    for (const id of Object.values(OUTCOME_IDS).flat()) expect(v).not.toContain(id);
  });

  const branchFor: Record<CallType, string[]> = {
    insertion_footprint: OUTCOME_IDS.footprint,
    deletion_footprint: OUTCOME_IDS.footprint,
    complex_footprint: OUTCOME_IDS.footprint,
    precise_excision: OUTCOME_IDS.precise_excision,
    unchanged_insertion: OUTCOME_IDS.unchanged_insertion,
    inconclusive: OUTCOME_IDS.inconclusive,
  };
  const impactFor: Record<CallType, string[]> = {
    insertion_footprint: ["D-fp-impact"],
    deletion_footprint: ["D-fp-impact"],
    complex_footprint: ["D-fp-impact"],
    precise_excision: ["D-pe-impact"],
    unchanged_insertion: ["D-ui-impact"],
    inconclusive: ["D-inc-impact"],
  };
  const categoryFor = (c: LocationCategory): string[] =>
    c === "CDS" ? ["D-cds"] : c.endsWith("UTR") ? ["D-utr"] : c === "intron" ? ["D-intron"] : /kb_/.test(c) ? ["D-flank"] : c === "intergenic" ? ["D-intergenic"] : [];

  for (const call of CALL_TYPES) {
    it(`footprint final call ${call}: only its own C branch, before and after the location reveal`, () => {
      // The app disagreed and the student kept their own call: the branch follows the student.
      const other: CallType = call === "inconclusive" ? "precise_excision" : "inconclusive";
      const before = ids(questionState(site([readWith(interp(call, other, { reconcile: call, complete: true }))])));
      for (const id of Object.values(OUTCOME_IDS).flat()) expect(before.includes(id), id).toBe(branchFor[call].includes(id));
      // No D/E before the location reveal.
      expect(before.filter((id) => /^[DE]-/.test(id))).toEqual([]);
      for (const cat of LOCATION_CATEGORIES) {
        const v = ids(questionState(site([readWith(interp(call, call, { complete: true }))], location(cat, cat))));
        expect(v).toEqual(expect.arrayContaining(["D-gene", "D-hypothesis", "E-experiment", "E-confirm", "E-limits"]));
        for (const id of CATEGORY_IDS) expect(v.includes(id), `${call} ${cat} ${id}`).toBe(categoryFor(cat).includes(id));
        for (const id of IMPACT_IDS) expect(v.includes(id), `${call} ${cat} ${id}`).toBe(impactFor[call].includes(id));
      }
    });
  }

  it("location: branch follows the student's own final category, not the app's", () => {
    const v = ids(questionState(site([readWith(interp("precise_excision", "precise_excision", { complete: true }))], location("intron", "CDS", { reconcile: "intron" }))));
    expect(v).toContain("D-intron");
    expect(v).not.toContain("D-cds");
    const pending = ids(questionState(site([readWith(interp("precise_excision", "precise_excision", { complete: true }))], location("intron", "CDS"))));
    expect(pending).toContain("D-gene");
    for (const id of CATEGORY_IDS) expect(pending).not.toContain(id);
  });

  it("a non-coding exon has no category follow-up (the draft has none)", () => {
    const v = ids({ footprintRevealed: true, finalCalls: [], locationRevealed: true, finalCategory: "exon" });
    for (const id of CATEGORY_IDS) expect(v).not.toContain(id);
  });

  it("keeps content order", () => {
    const v = visibleQuestions(CONTENT, INITIAL_QUESTION_STATE);
    const order = CONTENT.questions.map((q) => q.id);
    expect(v.map((q) => order.indexOf(q.id))).toEqual([...v.map((q) => order.indexOf(q.id))].sort((a, b) => a - b));
  });
});

describe("answers and progress", () => {
  it("answered = at least 20 letters not counting spaces", () => {
    expect(isAnswered(undefined)).toBe(false);
    expect(isAnswered("")).toBe(false);
    expect(isAnswered("a b c d e f g h i j k l m n o p q r s")).toBe(false); // 19 letters
    expect(isAnswered("a b c d e f g h i j k l m n o p q r s t")).toBe(true);
  });

  it("progress counts answered questions among those given", () => {
    const qs = CONTENT.questions.filter((q) => q.toolId === "abif");
    expect(progress(qs, {})).toEqual({ answered: 0, total: 3 });
    expect(progress(qs, { "A-what.abif": TEXT, "A-why.abif": "short" })).toEqual({ answered: 1, total: 3 });
  });

  it("unansweredRequired lists visible required questions only (never optional, never hidden branches)", () => {
    const u = unansweredRequired(CONTENT, INITIAL_QUESTION_STATE, {}).map((q) => q.id);
    expect(u.length).toBe(15 + 6 + 3);
    expect(u.some((id) => id.startsWith("X-"))).toBe(false);
    const answers = Object.fromEntries(u.map((id) => [id, TEXT]));
    expect(unansweredRequired(CONTENT, INITIAL_QUESTION_STATE, answers)).toEqual([]);
  });
});

describe("gene lookup links", () => {
  it("builds Rice Genome Annotation Project links for valid MSU7 ids, deduplicated, in order", () => {
    expect(geneLookupLinks(["LOC_Os05g26140", null, "LOC_Os05g26140", "LOC_Os01g01010"])).toEqual([
      { id: "LOC_Os05g26140", url: "https://rice.uga.edu/cgi-bin/ORF_infopage.cgi?orf=LOC_Os05g26140" },
      { id: "LOC_Os01g01010", url: "https://rice.uga.edu/cgi-bin/ORF_infopage.cgi?orf=LOC_Os01g01010" },
    ]);
  });

  it("refuses anything that is not exactly an MSU7 locus id", () => {
    expect(geneLookupLinks(["LOC_Os05g26140&x=1", "javascript:alert(1)", "LOC_Os5g26140", "loc_os05g26140", "LOC_Os05g26140.1", ""])).toEqual([]);
  });
});

describe("lookupGeneIds (genes to link after the location answer is submitted)", () => {
  const gene = (id: string, start: number, end: number) => ({ id, start, end, strand: "+" as const, transcripts: [] });
  const region = { site: { start: 10_000, end: 10_002 }, genes: [gene("LOC_Os05g26140", 2_000, 3_000), gene("LOC_Os05g26150", 20_000, 21_000)] };

  it("nothing before the reveal", () => {
    expect(lookupGeneIds(locationWorkflow.initial(), region)).toEqual([]);
    expect(lookupGeneIds(location("intron", "intron", { revealed: false }), region)).toEqual([]);
  });

  it("the student's gene, their final gene, the app's genes, then the nearest gene in the region", () => {
    let s = locationWorkflow.reducer(locationWorkflow.initial(), { type: "submit", answer: { category: "intron", geneId: "LOC_Os05g26150" }, justification: TEXT });
    s = locationWorkflow.reducer(s, { type: "reveal", app: { ...appLoc("intergenic", null) } });
    expect(lookupGeneIds(s, region)).toEqual(["LOC_Os05g26150", "LOC_Os05g26140"]);
    s = locationWorkflow.reducer(s, { type: "reconcile", text: TEXT, final: { category: "intergenic", geneId: null } });
    expect(lookupGeneIds(s, null)).toEqual(["LOC_Os05g26150"]);
    const both = locationWorkflow.reducer(
      locationWorkflow.reducer(locationWorkflow.initial(), { type: "submit", answer: { category: "CDS", geneId: "LOC_Os05g26140" }, justification: TEXT }),
      { type: "reveal", app: { ...appLoc("CDS"), geneIds: ["LOC_Os05g26140", "LOC_Os05g26130"], nearer: { geneId: "LOC_Os05g26120", distanceBp: 5, direction: "upstream" } } },
    );
    expect(lookupGeneIds(both, region)).toEqual(["LOC_Os05g26140", "LOC_Os05g26130", "LOC_Os05g26120"]);
  });
});
