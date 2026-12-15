// Which analysis a read's multiple-alignment row shows. Before the reveal: the live one. After the reveal: the one
// made on the evidence frozen at the reveal (trim, settings, student-chosen strand), as the report does; later
// changes update the pairwise view only. Pure.
import type { AnalysisRequest } from "./analysis";
import type { ReadEvidence } from "./persistence";
import { nonDefaultSettings } from "./report";
import { DEFAULT_SETTINGS } from "./settings";

/** The request was made on exactly the frozen evidence (settings compared by their changed values). */
export function matchesEvidence(req: AnalysisRequest, ev: ReadEvidence): boolean {
  const strand = ev.orientationChosenBy === "student" ? ev.orientation : null;
  return (
    req.trim?.start === ev.trim.start &&
    req.trim?.end === ev.trim.end &&
    JSON.stringify(nonDefaultSettings(req.settings ?? DEFAULT_SETTINGS)) === JSON.stringify(nonDefaultSettings(ev.settings)) &&
    (req.forceOrientation ?? null) === (strand ?? null)
  );
}

/** The request rebuilt on the frozen evidence. */
export function frozenRequest(req: AnalysisRequest, ev: ReadEvidence): AnalysisRequest {
  const { forceOrientation: _drop, ...rest } = req;
  void _drop;
  const strand = ev.orientationChosenBy === "student" ? ev.orientation : null;
  return { ...rest, trim: { ...ev.trim }, settings: ev.settings, ...(strand ? { forceOrientation: strand } : {}) };
}

/**
 * What to do with a new live analysis for the MSA row:
 * - "live": not revealed, use it;
 * - "live-frozen": revealed and made on the frozen evidence, use it (the row now holds the frozen analysis);
 * - "analyze-frozen": revealed, made on other evidence, and the row does not hold the frozen analysis yet: run one;
 * - "keep": the row already holds the frozen analysis.
 */
export function msaRowSource(req: AnalysisRequest, ev: ReadEvidence | undefined, rowIsFrozen: boolean): "live" | "live-frozen" | "analyze-frozen" | "keep" {
  if (!ev) return "live";
  if (matchesEvidence(req, ev)) return "live-frozen";
  return rowIsFrozen ? "keep" : "analyze-frozen";
}
