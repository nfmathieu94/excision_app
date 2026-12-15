import { describe, expect, it } from "vitest";
import {
  InterpretationError,
  initialInterpretation,
  interpretationReducer as reduce,
  isComplete,
  locationUnlocked,
  needsReconciliation,
  visibleAutomaticCall,
  type InterpretationState,
} from "@/core/interpretation";
import type { CallType } from "@/core/classify";

const TEXT = "The trace shows a clean junction with no extra bases.";
const auto = (call: CallType) => ({ call, tentativeCall: call, reasons: call === "inconclusive" ? ["Noisy read."] : [] });
const submitted = (call: CallType = "precise_excision") =>
  reduce(initialInterpretation(), { type: "submit", call, justification: TEXT });
const revealed = (student: CallType, app: CallType) =>
  reduce(submitted(student), { type: "reveal", automatic: auto(app) });

describe("interpretation workflow", () => {
  it("starts in evidence with no calls", () => {
    const s = initialInterpretation();
    expect(s.phase).toBe("evidence");
    expect(visibleAutomaticCall(s)).toBeNull();
    expect(isComplete(s)).toBe(false);
  });

  it("rejects short justifications (non-space chars) with a friendly error", () => {
    expect(() => reduce(initialInterpretation(), { type: "submit", call: "precise_excision", justification: "too short" }))
      .toThrow(InterpretationError);
    expect(() => reduce(initialInterpretation(), { type: "submit", call: "precise_excision", justification: " ".repeat(40) }))
      .toThrow(/20/);
  });

  it("hides the automatic call in evidence and submitted", () => {
    const s = submitted();
    expect(s.phase).toBe("submitted");
    expect(visibleAutomaticCall(s)).toBeNull();
    expect(s.automaticCall).toBeUndefined();
  });

  it("editBeforeReveal returns to evidence keeping the draft", () => {
    const s = reduce(submitted(), { type: "editBeforeReveal" });
    expect(s.phase).toBe("evidence");
    expect(visibleAutomaticCall(s)).toBeNull();
  });

  it("agree path skips reconciliation", () => {
    const s = revealed("precise_excision", "precise_excision");
    expect(visibleAutomaticCall(s)?.call).toBe("precise_excision");
    expect(needsReconciliation(s)).toBe(false);
    expect(() => reduce(s, { type: "reconcile", text: TEXT, finalCall: "precise_excision" })).toThrow(InterpretationError);
    const done = reduce(s, { type: "complete" });
    expect(isComplete(done)).toBe(true);
    expect(done.finalCall).toBe("precise_excision");
    expect(visibleAutomaticCall(done)?.call).toBe("precise_excision");
  });

  it("disagree path requires reconciliation before completing", () => {
    const s = revealed("precise_excision", "deletion_footprint");
    expect(needsReconciliation(s)).toBe(true);
    expect(() => reduce(s, { type: "complete" })).toThrow(InterpretationError);
    expect(() => reduce(s, { type: "reconcile", text: "short", finalCall: "deletion_footprint" })).toThrow(/20/);
    const r = reduce(s, { type: "reconcile", text: TEXT, finalCall: "precise_excision" });
    expect(r.finalCall).toBe("precise_excision"); // student may keep their call
    expect(r.reconciliation).toBe(TEXT);
    expect(needsReconciliation(r)).toBe(false);
    expect(isComplete(reduce(r, { type: "complete" }))).toBe(true);
  });

  it("reconcile alone moves to complete-ready state; complete is required", () => {
    const r = reduce(revealed("precise_excision", "complex_footprint"), { type: "reconcile", text: TEXT, finalCall: "complex_footprint" });
    expect(r.phase).toBe("revealed");
    expect(isComplete(r)).toBe(false);
  });

  it("inconclusive app call vs definite student call requires reconciliation", () => {
    expect(needsReconciliation(revealed("precise_excision", "inconclusive"))).toBe(true);
  });

  it("both inconclusive counts as agreement", () => {
    expect(needsReconciliation(revealed("inconclusive", "inconclusive"))).toBe(false);
  });

  it("illegal transitions throw", () => {
    const e = initialInterpretation();
    expect(() => reduce(e, { type: "reveal", automatic: auto("precise_excision") })).toThrow(InterpretationError);
    expect(() => reduce(e, { type: "complete" })).toThrow(InterpretationError);
    expect(() => reduce(e, { type: "editBeforeReveal" })).toThrow(InterpretationError);
    expect(() => reduce(e, { type: "reconcile", text: TEXT, finalCall: "precise_excision" })).toThrow(InterpretationError);
    const sub = submitted();
    expect(() => reduce(sub, { type: "submit", call: "precise_excision", justification: TEXT })).toThrow(InterpretationError);
    expect(() => reduce(sub, { type: "complete" })).toThrow(InterpretationError);
    const rev = revealed("precise_excision", "precise_excision");
    expect(() => reduce(rev, { type: "reveal", automatic: auto("precise_excision") })).toThrow(InterpretationError);
    expect(() => reduce(rev, { type: "editBeforeReveal" })).toThrow(InterpretationError);
    const done = reduce(rev, { type: "complete" });
    expect(() => reduce(done, { type: "complete" })).toThrow(InterpretationError);
    expect(() => reduce(done, { type: "submit", call: "precise_excision", justification: TEXT })).toThrow(InterpretationError);
  });

  it("reset clears everything before the reveal", () => {
    for (const s of [initialInterpretation(), submitted()]) {
      const r = reduce(s, { type: "reset" });
      expect(r.phase).toBe("evidence");
      expect(r.studentCall).toBeUndefined();
      expect(r.log).toEqual([]);
    }
  });

  it("after the reveal the call is locked: reset is refused unless forced", () => {
    const rev = revealed("precise_excision", "inconclusive");
    const done = reduce(revealed("precise_excision", "precise_excision"), { type: "complete" });
    for (const s of [rev, done]) {
      expect(() => reduce(s, { type: "reset" })).toThrow(/locked/);
      const r = reduce(s, { type: "reset", force: true });
      expect(r.phase).toBe("evidence");
      expect(r.automaticCall).toBeUndefined();
      expect(r.finalCall).toBeUndefined();
      expect(r.log).toEqual([]);
    }
  });

  it("resume records a return visit without changing the call", () => {
    const rev = revealed("precise_excision", "inconclusive");
    const r = reduce(rev, { type: "resume" });
    expect({ ...r, log: [] }).toEqual({ ...rev, log: [] });
    expect(r.log.map((l) => l.action)).toEqual(["submit", "reveal", "resume"]);
  });

  it("log uses incrementing step numbers, no timestamps", () => {
    const s = reduce(revealed("precise_excision", "precise_excision"), { type: "complete" });
    expect(s.log.map((l) => l.step)).toEqual([1, 2, 3]);
    expect(s.log.map((l) => l.action)).toEqual(["submit", "reveal", "complete"]);
  });

  it("is JSON-serialisable and does not mutate previous state", () => {
    const before = submitted();
    const snapshot = JSON.stringify(before);
    const s: InterpretationState = reduce(reduce(before, { type: "reveal", automatic: auto("inconclusive") }),
      { type: "reconcile", text: TEXT, finalCall: "precise_excision" });
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});

describe("locationUnlocked (the genome step opens only after the footprint interpretation is complete)", () => {
  it("is locked in evidence, submitted and revealed", () => {
    expect(locationUnlocked(initialInterpretation())).toBe(false);
    expect(locationUnlocked(submitted())).toBe(false);
    expect(locationUnlocked(revealed("precise_excision", "precise_excision"))).toBe(false);
    expect(locationUnlocked(revealed("precise_excision", "insertion_footprint"))).toBe(false);
  });
  it("opens when the interpretation is complete", () => {
    const done = reduce(revealed("precise_excision", "precise_excision"), { type: "complete" });
    expect(locationUnlocked(done)).toBe(true);
  });

  it("snapshots the app's signature and notes at the reveal (later re-runs cannot change the recorded answer)", () => {
    const automatic = { call: "deletion_footprint" as CallType, tentativeCall: "deletion_footprint" as CallType, reasons: [], notes: ["Check the peaks."], signature: "100_D_4", events: [] };
    const s = reduce(submitted(), { type: "reveal", automatic });
    expect(s.automaticCall).toEqual({ call: "deletion_footprint", tentativeCall: "deletion_footprint", reasons: [], signature: "100_D_4", notes: ["Check the peaks."] });
    automatic.notes.push("mutated later");
    expect(s.automaticCall?.notes).toEqual(["Check the peaks."]);
    // Without them (older states) the snapshot keeps only the call fields.
    expect(revealed("precise_excision", "precise_excision").automaticCall).toEqual(auto("precise_excision"));
  });
});
