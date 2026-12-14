// One read against one RIL × locus entry: donor alleles → trim → both orientations → local alignment to every
// expected allele. Pure; runs in the analysis Web Worker and in Vitest. Task 18 extends AnalysisResult with a call.
import type { Trace } from "./abif";
import { AlleleBuildError, buildExpectedAlleles, donorForEntry, type Allele, type ExpectedAlleles } from "./alleles";
import { localAlign, type Alignment } from "./align";
import type { IndexEntry, Locus } from "./schema";
import { orientRead, type OrientedRead } from "./sequence";
import { DEFAULT_TRIM_CUTOFF, mottTrim } from "./trim";

export interface AnalysisRequest {
  trace: Trace;
  locus: Locus;
  entry: IndexEntry;
  mping: string;
  /** 0-based half-open base range of the forward trace; Mott trimming is used when omitted. */
  trim?: { start: number; end: number };
  cutoffError?: number;
}

export interface Candidate {
  kind: Allele["kind"];
  /** Index into `alleles.inserted` (inserted candidates only). */
  insertedIndex?: number;
  label: string;
  orientation: OrientedRead["orientation"];
  alignment: Alignment;
}

export interface AnalysisResult {
  donor: string;
  alleles: ExpectedAlleles;
  trim: { start: number; end: number };
  reads: { forward: OrientedRead; reverse: OrientedRead };
  /** Every orientation × allele pair, best score first (stable: forward before reverse, empty before inserted). */
  candidates: Candidate[];
}

export type AnalysisOutcome = AnalysisResult | { error: string };

export function analyzeRead(req: AnalysisRequest): AnalysisOutcome {
  const { trace, locus, entry, mping } = req;
  const donor = donorForEntry(entry.donorParents, entry.parentHeg4);
  let alleles: ExpectedAlleles;
  try {
    alleles = buildExpectedAlleles(locus, entry.population, donor, mping);
  } catch (e) {
    if (e instanceof AlleleBuildError) return { error: `This site needs instructor review: ${e.message}` };
    throw e;
  }

  const trim = req.trim ?? mottTrim(trace.quals, req.cutoffError ?? DEFAULT_TRIM_CUTOFF);
  const reads = { forward: orientRead(trace, trim, "forward"), reverse: orientRead(trace, trim, "reverse") };
  if (reads.forward.seq.length === 0)
    return { error: "No usable bases remain after trimming; widen the trim range or use a better read." };

  const targets: { allele: Allele; insertedIndex?: number }[] = [
    { allele: alleles.empty },
    ...alleles.inserted.map((allele, insertedIndex) => ({ allele, insertedIndex })),
  ];
  const candidates: Candidate[] = [];
  for (const read of [reads.forward, reads.reverse])
    for (const { allele, insertedIndex } of targets)
      candidates.push({
        kind: allele.kind,
        ...(insertedIndex === undefined ? {} : { insertedIndex }),
        label: allele.label,
        orientation: read.orientation,
        alignment: localAlign(read.seq, allele.seq),
      });
  candidates.sort((a, b) => b.alignment.score - a.alignment.score); // Array.prototype.sort is stable

  return { donor, alleles, trim: { start: trim.start, end: trim.end }, reads, candidates };
}
