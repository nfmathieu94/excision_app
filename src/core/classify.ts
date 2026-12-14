// Footprint classifier: one Sanger read vs the donor parent's expected alleles at an mPing site.
//
// Pipeline: trim → read in both orientations (or the forced one) → local alignment to the empty allele and every
// mPing-inserted allele → the best-scoring candidate decides the allele kind → footprint events in the event
// window → guards. `tentativeCall` is what the evidence suggests ignoring the guards; `call` is "inconclusive"
// whenever any guard fires, and `reasons` explains each guard in plain language (students compare their own call
// with both). `notes` carry caveats that do not block a call.
//
// Windows are allele indices (0-based, half-open) around the empty allele's TSD copy (see settings.ts).
// Guards (empty-allele path):
// - score margin over the best alignment to the other allele kind;
// - anchor: alignment covers [tsd.start − minAnchor, tsd.end + minAnchor);
// - a masked (known) parental variant within TSD ± JUNCTION_VARIANT_PAD → cannot judge the junction;
// - quality window TSD ± qualityFlank: min Phred, max secondary-peak ratio, no N. When the read has no base aligned
//   to the window (a deletion removes all of it) the read bases flanking the gap are inspected instead;
// - every reported event: its read bases (for a deletion, the bases on either side of the gap) pass the same
//   quality / secondary-peak / N checks, so an event far from the TSD is never called on a bad base;
// - flank identity: alignment columns outside the event window.
// Cautious policy (user decision 2026-12-13):
// - substitution-only evidence (every non-variant event is X) → inconclusive (tentativeCall stays complex);
// - events entirely outside TSD ± qualityFlank need quality ≥ minFarEventQ instead of minJunctionQ;
// - an indel of ANY length (more cautious than 1-bp slips only) whose bases all lie in a homopolymer run
//   ≥ minHomopolymerRun (an insertion: inserted bases equal the run base, insertion point inside or next to the
//   run) → inconclusive when outside TSD ± qualityFlank, a note when inside (footprints often sit there);
// - a substitution entirely outside TSD ± qualityFlank next to an indel is left out of the call and signature
//   (uncountedEvents + a note); substitutions inside ±qualityFlank with an indel make complex_footprint;
// - per-event quality/secondary/N checks cover the read bases of every equivalent placement of an indel
//   (equivalentReadSpan), so normalization cannot slide an event off a bad base;
// - mixed peaks at ≥ maxMixedPositions positions in the event window → inconclusive.
// Events overlapping a masked parental variant are labelled knownVariant and excluded from the call.
// Applied-variant guard (controller decision 2026-12-14, after the concordance run): a counted event overlapping, or
// within APPLIED_VARIANT_PAD bp of, a parental variant APPLIED to the expected allele → inconclusive (the listed
// parental difference may not be real in this RIL, so the expected allele may be wrong).
// Reason order: when the alignment does not reach TSD ± minAnchor (or an element boundary), the coverage reason
// comes first and the score-margin reason last, worded as a consequence of the coverage.
// Positions in reasons/notes: a base without its own genome coordinate (gposOffset ≠ 0; on the empty allele these
// are bases inserted by an applied parental variant) is written "the base k bp past position P, inside an inserted
// parental sequence".
// Unchanged insertion: the alignment crosses an element boundary with ≥ minAnchor on both sides (rice flank and
// mPing), plus score margin, quality at the crossed junction(s) and whole-alignment identity.
import type { Trace } from "./abif";
import { AlleleBuildError, buildExpectedAlleles, donorForEntry, type Allele, type ExpectedAlleles, type MaskedVariant } from "./alleles";
import { localAlign, type Alignment } from "./align";
import { equivalentReadSpan, extractEvents, readIntervalForTarget, signatureIsApproximate, toSignature, type FootprintEvent, type Window } from "./events";
import type { IndexEntry, Locus, ParentalVariant } from "./schema";
import { orientRead, type OrientedRead } from "./sequence";
import { DEFAULT_SETTINGS, type AnalysisSettings } from "./settings";
import { mottTrim } from "./trim";

export type CallType =
  | "precise_excision"
  | "insertion_footprint"
  | "deletion_footprint"
  | "complex_footprint"
  | "unchanged_insertion"
  | "inconclusive";

export type Orientation = OrientedRead["orientation"];

export interface Candidate {
  kind: Allele["kind"];
  /** Index into `alleles.inserted` (inserted candidates only). */
  insertedIndex?: number;
  label: string;
  orientation: Orientation;
  alignment: Alignment;
}

export interface CallMetrics {
  trimmedLength: number;
  /** Best score − best score against the other allele kind. */
  scoreMargin: number;
  /** Identity of alignment columns outside the event window (whole alignment for unchanged insertions). */
  flankIdentity: number;
  /** Lowest quality in the junction quality window (or the gap flanks when the window is deleted); null when the
   *  alignment does not reach the window at all. */
  minJunctionQ: number | null;
  maxJunctionSecondary: number | null;
}

export interface CallResult {
  call: CallType;
  tentativeCall: CallType;
  /** Why the call is inconclusive (empty when `call === tentativeCall`). Plain language. */
  reasons: string[];
  /** Caveats that do not block the call. */
  notes: string[];
  /** Footprint events used for the call (known parental variants excluded). */
  events: FootprintEvent[];
  /** Differences at known parental variant positions (knownVariant: true); ignored by the call. */
  knownVariantEvents: FootprintEvent[];
  /** Substitutions outside TSD ± qualityFlank that accompany an indel; reported in notes, not in the call. */
  uncountedEvents: FootprintEvent[];
  /** Pipeline notation of `events` ("Perfect" when none; "" when no empty-allele call was made). */
  signature: string;
  donor: string | null;
  alleles: ExpectedAlleles | null;
  trim: { start: number; end: number };
  reads: { forward: OrientedRead; reverse: OrientedRead };
  /** Every aligned orientation × allele pair, best score first (stable: forward before reverse, empty first). */
  candidates: Candidate[];
  best: Candidate | null;
  metrics: CallMetrics;
}

export interface ClassifyOptions {
  /** 0-based half-open base range of the forward trace; Mott trimming is used when omitted. */
  trim?: { start: number; end: number };
  /** Align only this orientation (the student's "flip orientation" troubleshooting tool). */
  forceOrientation?: Orientation;
}

/** A masked variant this close (bp) to the TSD makes the junction unjudgeable. */
export const JUNCTION_VARIANT_PAD = 3;
/** Read bases inspected on each side of a gap when no read base aligns to the quality window. */
export const GAP_FLANK_BASES = 5;
/** More unaligned trimmed read bases than this beyond a short alignment end → the read may hide a change. */
export const MAX_UNALIGNED_TAIL = 3;
/** An event within this many read bases of either alignment end cannot be judged. */
export const END_MARGIN_BASES = 5;
/** A counted event with at most this many allele bases between it and an applied parental variant's allele span
 *  makes the call inconclusive. */
export const APPLIED_VARIANT_PAD = 1;

type Span = { start: number; end: number };
interface QualitySummary { minQ: number; maxSec: number; hasN: boolean }

/** Read indices already blamed by an earlier reason, per criterion (so one bad base gives one reason). */
interface Blamed { q: Set<number>; sec: Set<number>; n: Set<number> }
const noBlame = (): Blamed => ({ q: new Set(), sec: new Set(), n: new Set() });

/** Quality over read bases [r.start, r.end) (clamped), ignoring indices already blamed; null for an empty span. */
function summarize(read: OrientedRead, r: Span, skip: Blamed = noBlame()): QualitySummary | null {
  const s = Math.max(0, r.start), e = Math.min(read.seq.length, r.end);
  if (e <= s) return null;
  let minQ = Infinity, maxSec = 0, hasN = false;
  for (let k = s; k < e; k++) {
    if (!skip.q.has(k)) minQ = Math.min(minQ, read.quals[k] ?? 0);
    if (!skip.sec.has(k)) maxSec = Math.max(maxSec, read.secondary[k] ?? 1);
    if (!skip.n.has(k) && read.seq[k] === "N") hasN = true;
  }
  return { minQ, maxSec, hasN };
}

/** Record the bases of `r` that fail each check, so later per-event checks do not repeat the same complaint. */
function blame(read: OrientedRead, r: Span, s: AnalysisSettings, into: Blamed): void {
  for (let k = Math.max(0, r.start); k < Math.min(read.seq.length, r.end); k++) {
    if ((read.quals[k] ?? 0) < s.minJunctionQ) into.q.add(k);
    if ((read.secondary[k] ?? 1) > s.maxSecondaryRatio) into.sec.add(k);
    if (read.seq[k] === "N") into.n.add(k);
  }
}

const merge = (a: QualitySummary | null, b: QualitySummary | null): QualitySummary | null =>
  !a ? b : !b ? a : { minQ: Math.min(a.minQ, b.minQ), maxSec: Math.max(a.maxSec, b.maxSec), hasN: a.hasN || b.hasN };

/**
 * Read bases aligned to allele window `win`; the bases flanking the gap when the window is wholly deleted; null
 * when the alignment does not reach the window (the anchor guard reports that case).
 */
function windowReadSpan(aln: Alignment, win: Window): Span | null {
  if (win.end <= aln.targetStart || win.start >= aln.targetEnd) return null;
  const r = readIntervalForTarget(aln, win);
  if (r.end > r.start) return r;
  return { start: r.start - GAP_FLANK_BASES, end: r.start + GAP_FLANK_BASES };
}


/** Fraction of alignment columns outside `excl` that are matches (N in the read counts as a match). */
function columnIdentity(aln: Alignment, read: string, ref: string, excl: Window | null): number {
  let i = aln.queryStart, j = aln.targetStart, cols = 0, same = 0;
  for (const op of aln.ops) {
    if (!excl || j < excl.start || j >= excl.end) {
      cols++;
      if (op === "M" && (read[i] === ref[j] || read[i] === "N")) same++;
    }
    if (op === "M") { i++; j++; } else if (op === "I") i++; else j++;
  }
  return cols ? same / cols : 0;
}

const spans = (aln: Alignment, lo: number, hi: number, anchor: number) =>
  aln.targetStart <= lo - anchor && aln.targetEnd >= hi + anchor;

/** Allele indices covered by a masked variant's REF (`expand`: widened across the repeat an indel can slide in). */
function variantSpan(v: MaskedVariant, a: Allele, expand: boolean): Span | null {
  const last = v.pos + v.ref.length - 1;
  let s = -1, e = -1;
  a.gpos.forEach((g, k) => {
    if (g != null && g >= v.pos && g <= last) { if (s < 0) s = k; e = k + 1; }
  });
  if (s < 0) return null;
  if (expand) {
    const d = Math.max(0, ...v.alts.map((alt) => (alt === "*" ? v.ref.length : Math.abs(alt.length - v.ref.length))));
    if (d > 0) {
      while (s > 0 && s - 1 + d < a.seq.length && a.seq[s - 1] === a.seq[s - 1 + d]) s--;
      while (e < a.seq.length && e - d >= 0 && a.seq[e] === a.seq[e - d]) e++;
    }
  }
  return { start: s, end: e };
}

/** Allele indices of an APPLIED variant: bases carrying its REF coordinates plus the ALT bases inserted after them
 *  (null gpos); for an applied deletion, the surviving REF bases (the padding covers the junction). */
function appliedSpan(v: ParentalVariant, a: Allele): Span | null {
  const last = v.pos + v.ref.length - 1;
  let s = -1, e = -1;
  a.gpos.forEach((g, k) => {
    if (g != null && g >= v.pos && g <= last && (s < 0 || k === e)) { if (s < 0) s = k; e = k + 1; }
  });
  if (s < 0) return null;
  while (e < a.seq.length && a.gpos[e] == null) e++;
  return { start: s, end: e };
}

/** Allele bases strictly between an event and a span (0 when they overlap or touch). An insertion is the point
 *  before ev.alleleStart. */
function gapBetween(ev: FootprintEvent, sp: Span): number {
  const a = ev.alleleStart, b = ev.type === "I" ? ev.alleleStart : ev.alleleStart + ev.length;
  if (b <= sp.start) return sp.start - b;
  if (a >= sp.end) return a - sp.end;
  return 0;
}

const eventOverlaps = (ev: FootprintEvent, sp: Span) =>
  ev.type === "I" ? ev.alleleStart >= sp.start && ev.alleleStart <= sp.end
                  : ev.alleleStart < sp.end && ev.alleleStart + ev.length > sp.start;

interface MaskedSite { v: MaskedVariant; raw: Span; wide: Span }

/**
 * Does `e` reproduce one of the masked variant's ALT alleles? Substitution: same base position, read base = ALT
 * base there. Indel: same net length (`*` = deletion of the whole REF) and the event lies wholly inside the
 * repeat-widened span. Anything else overlapping the variant is NOT the parental difference.
 */
function matchesAlt(e: FootprintEvent, m: MaskedSite, a: Allele): boolean {
  const { v, wide } = m;
  return v.alts.some((alt) => {
    if (alt !== "*" && alt.length === v.ref.length) {
      const g = a.gpos[e.alleleStart];
      return e.type === "X" && g != null && g >= v.pos && g < v.pos + v.ref.length && e.seq === alt[g - v.pos];
    }
    const diff = alt === "*" ? -v.ref.length : alt.length - v.ref.length;
    if (diff < 0) return e.type === "D" && e.length === -diff && e.alleleStart >= wide.start && e.alleleStart + e.length <= wide.end;
    return e.type === "I" && e.length === diff && e.alleleStart >= wide.start && e.alleleStart <= wide.end;
  });
}

/** Allele span an event touches (an insertion is the point between alleleStart-1 and alleleStart). */
const outsideWindow = (e: FootprintEvent, w: Window) =>
  e.type === "I" ? e.alleleStart < w.start || e.alleleStart > w.end : e.alleleStart + e.length <= w.start || e.alleleStart >= w.end;

/** Bases between the event and the TSD (0 when it touches or overlaps the TSD). */
function distanceFromTsd(e: FootprintEvent, tsd: Span): number {
  const end = e.type === "I" ? e.alleleStart : e.alleleStart + e.length;
  if (e.alleleStart >= tsd.end) return e.alleleStart - tsd.end;
  if (end <= tsd.start) return tsd.start - end;
  return 0;
}

/** Homopolymer run (base, length) holding every base of an indel, or null. See header. */
function homopolymerOf(e: FootprintEvent, a: Allele, minRun: number): { base: string; length: number } | null {
  if (e.type === "X") return null;
  const c = e.seq[0];
  if (!c || !/^[ACGT]$/.test(c) || [...e.seq].some((b) => b !== c)) return null;
  // Seed position: a run base the event touches (deleted base, or a neighbour of the insertion point).
  const seed = e.type === "D" ? e.alleleStart : a.seq[e.alleleStart] === c ? e.alleleStart : e.alleleStart - 1;
  if (seed < 0 || seed >= a.seq.length || a.seq[seed] !== c) return null;
  let s = seed, t = seed + 1;
  while (s > 0 && a.seq[s - 1] === c) s--;
  while (t < a.seq.length && a.seq[t] === c) t++;
  if (e.type === "D" && e.alleleStart + e.length > t) return null;
  return t - s >= minRun ? { base: c, length: t - s } : null;
}

function typeFromEvents(ev: FootprintEvent[]): CallType {
  if (!ev.length) return "precise_excision";
  if (ev.every((e) => e.type === "I")) return "insertion_footprint";
  if (ev.every((e) => e.type === "D")) return "deletion_footprint";
  return "complex_footprint";
}

/** Where an event is, in words (see header: bases without their own genome coordinate). */
const locate = (e: FootprintEvent) =>
  e.gposOffset === 0 ? `position ${e.genomicPos}` : `the base ${e.gposOffset} bp past position ${e.genomicPos}, inside an inserted parental sequence`;

function describeEvent(e: FootprintEvent, a: Allele): string {
  const at = locate(e);
  if (e.type === "D") return `${e.length}-bp deletion at ${at}`;
  if (e.type === "I") return `insertion of ${e.seq} after ${at}`;
  return `substitution ${a.seq[e.alleleStart]}→${e.seq} at ${at}`;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

function qualityReasons(q: QualitySummary | null, where: string, s: AnalysisSettings): string[] {
  const out: string[] = [];
  if (!q) return out;
  if (q.minQ < s.minJunctionQ)
    out.push(`Some bases ${where} have low quality: lowest quality score ${q.minQ} (need at least ${s.minJunctionQ}), so differences there may be basecalling errors.`);
  if (q.maxSec > s.maxSecondaryRatio)
    out.push(`Overlapping peaks ${where} (second peak ${pct(q.maxSec)} as tall as the main one; limit ${pct(s.maxSecondaryRatio)}) suggest a mixed sample or two different alleles.`);
  if (q.hasN) out.push(`The basecaller could not decide some bases (N) ${where}.`);
  return out;
}

const NO_METRICS = (trimmedLength: number): CallMetrics =>
  ({ trimmedLength, scoreMargin: 0, flankIdentity: 0, minJunctionQ: null, maxJunctionSecondary: null });

function baseResult(trace: Trace, trim: Span): CallResult {
  const t = { start: trim.start, end: trim.end };
  return {
    call: "inconclusive", tentativeCall: "inconclusive", reasons: [], notes: [], events: [], knownVariantEvents: [], uncountedEvents: [],
    signature: "", donor: null, alleles: null, trim: t,
    reads: { forward: orientRead(trace, t, "forward"), reverse: orientRead(trace, t, "reverse") },
    candidates: [], best: null, metrics: NO_METRICS(Math.max(0, t.end - t.start)),
  };
}

export function classifyRead(
  trace: Trace,
  alleles: ExpectedAlleles,
  s: AnalysisSettings = DEFAULT_SETTINGS,
  opts: ClassifyOptions = {},
): CallResult {
  const trim = opts.trim ?? mottTrim(trace.quals, s.trimCutoff);
  const base = { ...baseResult(trace, trim), donor: alleles.parent, alleles };
  const { reads } = base;
  const n = reads.forward.seq.length;
  if (n < s.minReadLength)
    return { ...base, metrics: NO_METRICS(n),
      reasons: [`Only ${n} bases are good enough to use after trimming the low-quality ends (need at least ${s.minReadLength}).`] };

  const targets: { allele: Allele; insertedIndex?: number }[] = [
    { allele: alleles.empty },
    ...alleles.inserted.map((allele, insertedIndex) => ({ allele, insertedIndex })),
  ];
  const orientations: Orientation[] = opts.forceOrientation ? [opts.forceOrientation] : ["forward", "reverse"];
  const candidates: Candidate[] = [];
  for (const o of orientations)
    for (const { allele, insertedIndex } of targets)
      candidates.push({
        kind: allele.kind,
        ...(insertedIndex === undefined ? {} : { insertedIndex }),
        label: allele.label,
        orientation: o,
        alignment: localAlign(reads[o].seq, allele.seq, s.scoring),
      });
  candidates.sort((a, b) => b.alignment.score - a.alignment.score); // stable

  const best = candidates[0]!;
  const allele = best.kind === "empty" ? alleles.empty : alleles.inserted[best.insertedIndex!]!;
  const read = reads[best.orientation];
  const aln = best.alignment;
  const rival = candidates.find((c) => c.kind !== best.kind);
  const scoreMargin = aln.score - (rival?.alignment.score ?? 0);
  const reasons: string[] = [];
  const notes: string[] = [...allele.warnings];
  const lowMargin = scoreMargin < s.minAlleleScoreMargin;
  const marginText = `matches the empty site and the mPing-containing version about equally well (alignment score difference ${scoreMargin}; need at least ${s.minAlleleScoreMargin}), so it cannot tell them apart`;
  /** Coverage first: the margin reason follows a passed coverage check, or ends the list as its consequence. */
  const marginReason = (covered: boolean) => (lowMargin ? [covered ? `The read ${marginText}.` : `Because the read does not reach the excision site, it ${marginText}.`] : []);

  if (best.kind === "inserted") {
    const el = allele.element!;
    const crossed = [el.start, el.end].filter((b) => spans(aln, b, b, s.minAnchor));
    if (!crossed.length)
      reasons.push(`The read does not extend at least ${s.minAnchor} bp into both the rice DNA and mPing at either end of the element.`);
    else reasons.push(...marginReason(true));
    const junctions = crossed.length ? crossed : [el.start, el.end];
    const q = junctions
      .map((b) => windowReadSpan(aln, { start: b - s.qualityFlank, end: b + s.qualityFlank }))
      .map((sp) => (sp ? summarize(read, sp) : null))
      .reduce(merge, null);
    reasons.push(...qualityReasons(q, "where the read crosses into mPing", s));
    const fid = columnIdentity(aln, read.seq, allele.seq, null);
    if (fid < s.minFlankIdentity)
      reasons.push(`The read matches the expected sequence only ${(fid * 100).toFixed(1)}% (need ${s.minFlankIdentity * 100}%), so it may come from a different place or be poor overall.`);
    if (!crossed.length) reasons.push(...marginReason(false));
    return { ...base, call: reasons.length ? "inconclusive" : "unchanged_insertion", tentativeCall: "unchanged_insertion",
      reasons, notes, candidates, best,
      metrics: { trimmedLength: n, scoreMargin, flankIdentity: fid, minJunctionQ: q?.minQ ?? null, maxJunctionSecondary: q?.maxSec ?? null } };
  }

  const { tsd } = allele;
  const L = allele.seq.length;
  const eventWin = { start: Math.max(0, tsd.start - s.eventFlank), end: Math.min(L, tsd.end + s.eventFlank) };
  const qualWin = { start: Math.max(0, tsd.start - s.qualityFlank), end: Math.min(L, tsd.end + s.qualityFlank) };

  const covered = spans(aln, tsd.start, tsd.end, s.minAnchor);
  if (!covered)
    reasons.push(`The read does not extend at least ${s.minAnchor} bp past both sides of the excision site, so a change near the edge could be missed.`);
  else reasons.push(...marginReason(true));

  // Unaligned tails: the read goes on but stops matching before it is well past the event window.
  const tailR = read.seq.length - aln.queryEnd, tailL = aln.queryStart;
  const stopped = (bp: number) =>
    `The read stops matching the expected sequence ${bp} bp from the excision site; there may be a change there the app cannot describe.`;
  // Distance from the TSD to the alignment edge, whichever side of the TSD the edge falls on.
  const edgeDist = (j: number) => (j <= tsd.start ? tsd.start - j : j >= tsd.end ? j - tsd.end : 0);
  if (aln.targetStart > eventWin.start - s.minAnchor && tailL > MAX_UNALIGNED_TAIL) reasons.push(stopped(edgeDist(aln.targetStart)));
  if (aln.targetEnd < eventWin.end + s.minAnchor && tailR > MAX_UNALIGNED_TAIL) reasons.push(stopped(edgeDist(aln.targetEnd)));

  const sites: MaskedSite[] = alleles.masked.flatMap((v) => {
    const raw = variantSpan(v, allele, false), wide = variantSpan(v, allele, true);
    return raw && wide ? [{ v, raw, wide }] : [];
  });
  const junction = { start: tsd.start - JUNCTION_VARIANT_PAD, end: tsd.end + JUNCTION_VARIANT_PAD };
  if (sites.some(({ wide }) => wide.start < junction.end && wide.end > junction.start))
    reasons.push("A known difference between the parents sits right at the excision site, so the footprint cannot be judged automatically.");

  const all = extractEvents(aln, read.seq, allele, eventWin);
  const isKnown = (e: FootprintEvent) => sites.some((m) => eventOverlaps(e, m.wide) && matchesAlt(e, m, allele));
  const knownVariantEvents = all.filter(isKnown).map((e) => ({ ...e, knownVariant: true }));
  const nonVariant = all.filter((e) => !isKnown(e));
  if (nonVariant.some((e) => sites.some((m) => eventOverlaps(e, m.wide))))
    reasons.push("This change overlaps a place where the two parent strains already differ, so the app can't tell a footprint from the parental difference.");
  // Cautious policy: next to an indel, a substitution entirely outside TSD ± qualityFlank is not part of the call.
  const hasIndel = nonVariant.some((e) => e.type !== "X");
  const uncountedEvents = hasIndel ? nonVariant.filter((e) => e.type === "X" && outsideWindow(e, qualWin)) : [];
  const events = nonVariant.filter((e) => !uncountedEvents.includes(e));
  const appliedSpans = alleles.applied.flatMap((v) => {
    const sp = appliedSpan(v, allele);
    return sp && sp.start < eventWin.end && sp.end > eventWin.start ? [sp] : [];
  });
  if (events.some((e) => appliedSpans.some((sp) => gapBetween(e, sp) <= APPLIED_VARIANT_PAD)))
    reasons.push("The read differs from the expected sequence exactly where this parent is listed as differing from the reference genome; the parental difference may not be real, so the footprint can't be judged automatically.");

  const qSpan = windowReadSpan(aln, qualWin);
  const q = qSpan ? summarize(read, qSpan) : null;
  const qReasons = qualityReasons(q, "near the excision site", s);
  reasons.push(...qReasons);
  const blamed = noBlame();
  if (qSpan && qReasons.length) blame(read, qSpan, s, blamed);
  for (const e of events) {
    const sp = equivalentReadSpan(e, allele.seq, read.seq);
    const what = describeEvent(e, allele);
    if (sp.start - aln.queryStart < END_MARGIN_BASES || aln.queryEnd - sp.end < END_MARGIN_BASES)
      reasons.push(`The ${what} is too close to the end of the matching part of the read to judge.`);
    const far = outsideWindow(e, qualWin);
    const dist = distanceFromTsd(e, tsd);
    const hp = homopolymerOf(e, allele, s.minHomopolymerRun);
    if (hp) {
      const slip = `A ${e.length}-bp change inside a run of ${hp.length} ${hp.base}'s, ${dist} bp from the site`;
      if (far) reasons.push(`${slip}, is a common sequencing slip; check the chromatogram before trusting it.`);
      else notes.push(`${slip}: sequencing slips are common in runs like this, so check the chromatogram.`);
    }
    const eq = summarize(read, sp, blamed);
    if (!eq) continue;
    if (far && eq.minQ < s.minFarEventQ)
      reasons.push(`The ${what} is ${dist} bp from the excision site and rests on bases with quality score ${eq.minQ} (need at least ${s.minFarEventQ} this far from the site).`);
    else if (!far && eq.minQ < s.minJunctionQ)
      reasons.push(`The ${what} sits on a base with quality score ${eq.minQ} (need at least ${s.minJunctionQ}), so it may be a basecalling error.`);
    if (eq.maxSec > s.maxSecondaryRatio)
      reasons.push(`The ${what} sits on overlapping peaks (second peak ${pct(eq.maxSec)} as tall as the main one), which suggests a mixed sample.`);
    if (eq.hasN) reasons.push(`The ${what} includes bases the basecaller could not decide (N).`);
    blame(read, sp, s, blamed);
  }

  // Cautious policy: substitutions alone are weak evidence for an mPing footprint.
  if (events.length && events.every((e) => e.type === "X")) {
    const qs = events.map((e) => read.quals[e.readStart ?? 0] ?? 0);
    const lead = events.length === 1
      ? `The only change is a single changed base (${locate(events[0]!)}, quality ${qs[0]}).`
      : `The only changes are ${events.length} changed bases (positions ${events.map((e) => locate(e).replace(/^position /, "")).join(", ")}; qualities ${qs.join(", ")}).`;
    reasons.push(`${lead} mPing footprints are usually small insertions or deletions, so this could be a sequencing error or an unlisted difference between the parents.`);
  }

  // Mixtures can start beyond the quality window (e.g. a heterozygous indel downstream of the site).
  const evSpan = readIntervalForTarget(aln, eventWin);
  let mixed = 0; // positions not already reported by the window or per-event checks
  for (let k = evSpan.start; k < evSpan.end; k++)
    if (!blamed.sec.has(k) && (read.secondary[k] ?? 1) > s.maxSecondaryRatio) mixed++;
  const windowMixed = q !== null && q.maxSec > s.maxSecondaryRatio;
  if (mixed >= s.maxMixedPositions && !windowMixed)
    reasons.push(`Overlapping peaks downstream of the site suggest a mixture of DNA molecules (${mixed} positions with a second peak above ${pct(s.maxSecondaryRatio)} of the main one).`);

  const fid = columnIdentity(aln, read.seq, allele.seq, eventWin);
  if (fid < s.minFlankIdentity)
    reasons.push(`Away from the excision site the read matches the expected sequence only ${(fid * 100).toFixed(1)}% (need ${s.minFlankIdentity * 100}%), so it may come from a different place or be poor overall.`);
  if (!covered) reasons.push(...marginReason(false));

  if (knownVariantEvents.length)
    notes.push(knownVariantEvents.length === 1
      ? "1 difference sits where the two parent strains are already known to differ, so it was not counted as a footprint."
      : `${knownVariantEvents.length} differences sit where the two parent strains are already known to differ, so they were not counted as footprints.`);
  for (const e of uncountedEvents)
    notes.push(`A single changed base ${distanceFromTsd(e, tsd)} bp from the site (${locate(e)}) was not counted; it may be an unlisted difference between the parents or a sequencing error.`);
  if (signatureIsApproximate(events))
    notes.push("Part of this footprint falls on bases without a genome coordinate, so the written signature is approximate.");

  const tentativeCall = typeFromEvents(events);
  return {
    ...base, call: reasons.length ? "inconclusive" : tentativeCall, tentativeCall, reasons, notes, events,
    knownVariantEvents, uncountedEvents, signature: toSignature(events), candidates, best,
    metrics: { trimmedLength: n, scoreMargin, flankIdentity: fid, minJunctionQ: q?.minQ ?? null, maxJunctionSecondary: q?.maxSec ?? null },
  };
}

export interface ClassifyEntryInput extends ClassifyOptions {
  trace: Trace;
  locus: Locus;
  entry: IndexEntry;
  mping: string;
  settings?: AnalysisSettings;
}

/** donorForEntry + buildExpectedAlleles + classifyRead; a site whose alleles cannot be built needs an instructor. */
export function classifyEntry(input: ClassifyEntryInput): CallResult {
  const { trace, locus, entry, mping, settings = DEFAULT_SETTINGS } = input;
  const donor = donorForEntry(entry.donorParents, entry.parentHeg4);
  let alleles: ExpectedAlleles;
  try {
    alleles = buildExpectedAlleles(locus, entry.population, donor, mping);
  } catch (e) {
    if (!(e instanceof AlleleBuildError)) throw e;
    const trim = input.trim ?? mottTrim(trace.quals, settings.trimCutoff);
    return { ...baseResult(trace, trim), donor, reasons: [`This site needs instructor review: ${e.message}`] };
  }
  const opts: ClassifyOptions = {
    ...(input.trim ? { trim: input.trim } : {}),
    ...(input.forceOrientation ? { forceOrientation: input.forceOrientation } : {}),
  };
  return classifyRead(trace, alleles, settings, opts);
}
