import { describe, expect, it } from "vitest";
import { confidentContradictions, loadConcordanceInputs, runConcordance } from "../../scripts/lib/concordance";

// Private concordance (Task 19): the app's classifier vs the pipeline's calls on the real Sanger traces.
// Skips where the git-ignored answer key or traces are missing (CI).
//
// Goal: ZERO confident contradictions (app not inconclusive, net indel or class disagreeing) with high-quality
// pipeline calls. Thresholds were NOT tuned to the answer key. Known contradictions are pinned here until the user
// decides (2026-12-13 run):
// - Pop3|B_94|Chr9:21287939-21287941, F and R reads of well H08 (sample "B_94_nP"). Pipeline +18
//   (21287937_I_TATTATTATATCCTAATA, high, 15 reads); app complex_footprint, net +1, 12 events. The donor A119
//   allele carries three applied insertion variants 7–15 bp right of the TSD (21287948 T>TGGGG, 21287951 T>TTC,
//   21287953 C>CTGGTGTGTCAT; +17 bp in all). The read does NOT carry them: it matches the reference there plus an
//   18-bp insertion, i.e. the pipeline's call. The app aligned to a wrong expected allele and described the
//   difference as scattered events on variant-inserted bases. Classifier gap: events overlapping APPLIED parental
//   variants are not guarded (only masked ones are).
const PINNED_HIGH_QUALITY_CONTRADICTIONS = [
  "8-21-26-13_Rice_Repeat_F/RICE_REPEAT_F_H08_050.ab1",
  "8-21-26-14_Rice_Repeat_R/RICE_REPEAT_R_H08_050.ab1",
];

const inputs = loadConcordanceInputs();

describe.skipIf(!inputs)("concordance with pipeline calls on real traces", () => {
  const rows = inputs ? runConcordance(inputs) : [];

  it("classifies every linked RIL trace without error", () => {
    expect(rows).toHaveLength(182);
    expect(rows.filter((r) => r.error)).toEqual([]);
  });

  it("makes no confident contradiction of a high-quality pipeline call beyond the pinned list", () => {
    const bad = confidentContradictions(rows).filter((r) => r.pipeline_quality === "high");
    expect(bad.map((r) => r.trace_path).sort()).toEqual(PINNED_HIGH_QUALITY_CONTRADICTIONS);
  });

  // Documents the goal: flips to a failure (and must be turned back into a plain `it`) once the pinned
  // contradictions are resolved.
  it.fails("makes zero confident contradictions of high-quality pipeline calls (goal; fails while pinned list is non-empty)", () => {
    expect(confidentContradictions(rows).filter((r) => r.pipeline_quality === "high")).toEqual([]);
  });
});
