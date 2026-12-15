import { describe, expect, it } from "vitest";
import type { AnalysisRequest } from "@/core/analysis";
import { frozenRequest, matchesEvidence, msaRowSource } from "@/core/msaEvidence";
import type { ReadEvidence } from "@/core/persistence";
import { DEFAULT_SETTINGS } from "@/core/settings";

const req = (over: Partial<AnalysisRequest> = {}): AnalysisRequest =>
  ({ trace: {} as AnalysisRequest["trace"], entry: {} as AnalysisRequest["entry"], locus: {} as AnalysisRequest["locus"], mping: "ACGT", settings: DEFAULT_SETTINGS, trim: { start: 10, end: 500 }, ...over });
const ev = (over: Partial<ReadEvidence> = {}): ReadEvidence => ({
  trim: { start: 10, end: 500 }, settings: { ...DEFAULT_SETTINGS }, alignmentExcerpt: null, orientation: "forward", orientationChosenBy: "app", ...over,
});

describe("matchesEvidence", () => {
  it("compares trim, changed settings (key order ignored) and a student-chosen strand", () => {
    expect(matchesEvidence(req(), ev())).toBe(true);
    expect(matchesEvidence(req({ trim: { start: 11, end: 500 } }), ev())).toBe(false);
    const reordered = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).reverse()) as typeof DEFAULT_SETTINGS;
    expect(matchesEvidence(req({ settings: reordered }), ev())).toBe(true);
    expect(matchesEvidence(req({ settings: { ...DEFAULT_SETTINGS, minJunctionQ: 25 } }), ev())).toBe(false);
    expect(matchesEvidence(req({ forceOrientation: "reverse" }), ev())).toBe(false);
    expect(matchesEvidence(req({ forceOrientation: "reverse" }), ev({ orientation: "reverse", orientationChosenBy: "student" }))).toBe(true);
    expect(matchesEvidence(req(), ev({ orientation: "reverse", orientationChosenBy: "student" }))).toBe(false);
  });
});

describe("frozenRequest", () => {
  it("rebuilds the request on the frozen trim, settings and strand", () => {
    const s = { ...DEFAULT_SETTINGS, minJunctionQ: 25 };
    const r = frozenRequest(req({ trim: { start: 0, end: 900 }, forceOrientation: "reverse" }), ev({ trim: { start: 5, end: 600 }, settings: s }));
    expect(r.trim).toEqual({ start: 5, end: 600 });
    expect(r.settings).toBe(s);
    expect("forceOrientation" in r).toBe(false);
    expect(frozenRequest(req(), ev({ orientation: "reverse", orientationChosenBy: "student" })).forceOrientation).toBe("reverse");
  });
});

describe("msaRowSource", () => {
  it("uses the live analysis before the reveal", () => {
    expect(msaRowSource(req(), undefined, false)).toBe("live");
  });
  it("uses the live analysis when it was made on the frozen evidence (and remembers that)", () => {
    expect(msaRowSource(req(), ev(), false)).toBe("live-frozen");
    expect(msaRowSource(req(), ev(), true)).toBe("live-frozen");
  });
  it("analyses the frozen evidence once when the live request differs, then keeps it", () => {
    const changed = req({ trim: { start: 30, end: 500 } });
    expect(msaRowSource(changed, ev(), false)).toBe("analyze-frozen");
    expect(msaRowSource(changed, ev(), true)).toBe("keep");
  });
});
