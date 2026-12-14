import { describe, expect, it } from "vitest";
import { confidentContradictions, loadConcordanceInputs, runConcordance } from "../../scripts/lib/concordance";

// Private concordance (Task 19): the app's classifier vs the pipeline's calls on the real Sanger traces.
// Skips where the git-ignored answer key or traces are missing (CI).
//
// Goal: ZERO confident contradictions (app not inconclusive, net indel or class disagreeing) with high-quality
// pipeline calls. Thresholds were NOT tuned to the answer key.
// History: the first run (2026-12-13) found 2 — Pop3|B_94|Chr9:21287939-21287941, F and R reads of well H08: the
// read lacked the donor A119's three listed insertion variants next to the TSD and carried the pipeline's 18-bp
// insertion; the app called a +1 complex footprint against the wrong expected allele. Fixed by the applied-variant
// guard (controller decision 2026-12-14): those reads are now inconclusive.
//
// Known medium-quality difference (documented, not asserted against): Pop2|G_209|Chr4:28059608-28059610, F and R
// reads of well B01 (repeat plate). Pipeline −14 (28059594_D_14, medium, 4 reads); app complex_footprint −10. Both
// high-quality reads show the site region replaced by a copy of an 11-bp sequence found ~30 bp upstream, so −10
// fits the read: a pipeline difference (or a sample-identity question), not an app error.
const KNOWN_MEDIUM_QUALITY_DIFFERENCES = [
  "8-21-26-13_Rice_Repeat_F/RICE_REPEAT_F_B01_013.ab1",
  "8-21-26-14_Rice_Repeat_R/RICE_REPEAT_R_B01_013.ab1",
];

const inputs = loadConcordanceInputs();

describe.skipIf(!inputs)("concordance with pipeline calls on real traces", () => {
  const rows = inputs ? runConcordance(inputs) : [];

  it("classifies every linked RIL trace without error", () => {
    expect(rows).toHaveLength(182);
    expect(rows.filter((r) => r.error)).toEqual([]);
  });

  it("makes zero confident contradictions of high-quality pipeline calls", () => {
    const bad = confidentContradictions(rows).filter((r) => r.pipeline_quality === "high");
    expect(bad.map((r) => `${r.trace_path}: app ${r.app_call} ${r.app_signature} vs pipeline ${r.pipeline_signature}`)).toEqual([]);
  });

  it("contradicts lower-quality pipeline calls only at the documented G_209 sample", () => {
    const other = confidentContradictions(rows).filter((r) => r.pipeline_quality !== "high");
    expect(other.map((r) => r.trace_path).sort()).toEqual(KNOWN_MEDIUM_QUALITY_DIFFERENCES);
  });
});
