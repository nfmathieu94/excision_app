// One read against one RIL × locus entry, as run by the analysis Web Worker (and Vitest): donor alleles → trim →
// alignment → footprint call with guards. All the work is classifyEntry (classify.ts); this module names the
// worker's request/result contract.
import { classifyEntry, type CallResult, type ClassifyEntryInput } from "./classify";

export type AnalysisRequest = ClassifyEntryInput;
export type AnalysisResult = CallResult;

/** Never returns an error object: unusable reads and sites come back as `inconclusive` with reasons. */
export const analyzeRead = (req: AnalysisRequest): AnalysisResult => classifyEntry(req);
