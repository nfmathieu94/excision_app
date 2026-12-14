// Private concordance (plan Task 19): the app's classifier vs the pipeline's calls on the real Sanger traces.
// Shared by scripts/concordance.ts (writes the report) and tests/private/concordance.test.ts (asserts zero confident
// contradictions). Node-only (reads files); not part of the app bundle.
//
// Definitions (all among traces with sample_type "ril" and a linked entry_id):
// - pipeline net indel: from footprint_signature (Perfect = 0, events, legacy +N:/-N:), else footprint_net_indel_bp.
// - net_indel_agree: app call not inconclusive → app is an empty-allele call ? netIndel(app events) == pipeline net
//   : false (unchanged_insertion contradicts an excision); null when the app is inconclusive or the pipeline has none.
// - sequence_agree: pipeline event notation only → applyEvents(donor empty allele, app events) ==
//   applyEvents(…, pipeline events), both restricted to TSD ± eventFlank (+1 base each side so an insertion right
//   before the window still has its anchor). null when not applicable or either reconstruction throws.
// - sequence_agree_ins_before: the same, reading each pipeline insertion as inserted BEFORE the base at pos (the
//   app writes insertions AFTER pos). Diagnostic for the pipeline's unverified convention (plan assumption 6).
// - class_agree: precise_excision ↔ "perfect"; deletion/insertion/complex footprint ↔ "footprint".
// - confident contradiction: app call not inconclusive AND pipeline footprint_status is perfect/footprint AND
//   (net_indel_agree === false OR class_agree === false). Callers filter by pipeline quality.
// Student names and sheet notes never leave this module: rows carry only has_bad_note.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseAbif } from "../../src/core/abif";
import { classifyEntry, type CallResult, type CallType } from "../../src/core/classify";
import { applyEvents, netIndel, parseSignature, type SignatureEvent } from "../../src/core/signature";
import { DEFAULT_SETTINGS, type AnalysisSettings } from "../../src/core/settings";
import { IndexSchema, LocusSchema, MpingSchema, type IndexEntry, type Locus } from "../../src/core/schema";

export interface PipelineEntry {
  call_status: string;
  quality: string;
  support_reads: string;
  insertion_reads: string;
  footprint_status: string;
  footprint_signature: string;
  footprint_net_indel_bp: string;
}
export interface TraceRow {
  trace_path: string;
  direction: string;
  sample_type: string;
  line: string;
  locus_id: string;
  expected_status: string;
  entry_id: string;
  plate: string;
  well: string;
  sheet_notes?: string;
  [k: string]: string | undefined;
}
export interface AnswerKey { entries: Record<string, PipelineEntry>; traces: TraceRow[] }

export interface ConcordanceInputs {
  answerKey: AnswerKey;
  index: Map<string, IndexEntry>;
  mping: string;
  loadLocus: (file: string) => Locus;
  readTrace: (tracePath: string) => ArrayBuffer;
  tracesDir: string;
  answerKeyPath: string;
}

export interface ConcordanceRow {
  entry_id: string;
  locus_id: string;
  population: string;
  line: string;
  trace_path: string;
  direction: string;
  plate: string;
  well: string;
  expected_status: string;
  has_bad_note: boolean;
  pipeline_status: string;
  pipeline_signature: string;
  pipeline_net_indel: number | null;
  pipeline_quality: string;
  pipeline_support_reads: string;
  app_call: CallType | "error";
  app_tentative: CallType | "error";
  app_signature: string;
  app_net_indel: number | null;
  tentative_net_indel: number | null;
  n_reasons: number;
  first_reason: string;
  reason_category: string;
  reasons: string[];
  notes: string[];
  trimmed_length: number | null;
  score_margin: number | null;
  flank_identity: number | null;
  min_junction_q: number | null;
  max_secondary: number | null;
  orientation: string;
  best_allele: string;
  covers_tsd30: boolean;
  net_indel_agree: boolean | null;
  tentative_net_indel_agree: boolean | null;
  sequence_agree: boolean | null;
  sequence_agree_ins_before: boolean | null;
  sequence_note: string;
  class_agree: boolean | null;
  error: string;
}

const EMPTY_CALLS: ReadonlySet<string> = new Set(["precise_excision", "insertion_footprint", "deletion_footprint", "complex_footprint"]);

/** Answer key path, first existing wins: $MPING_ANSWER_KEY, ./private/, <real input/ parent>/private/. */
export function answerKeyPath(): string | undefined {
  const c = [process.env.MPING_ANSWER_KEY, "private/answer_key.json"];
  if (existsSync("input")) c.push(join(dirname(realpathSync("input")), "private", "answer_key.json"));
  return c.find((p): p is string => !!p && existsSync(p));
}

/** Loads everything, or null when the private answer key or traces are missing (CI). Paths relative to cwd. */
export function loadConcordanceInputs(opts: { dataDir?: string; tracesDir?: string; keyPath?: string } = {}): ConcordanceInputs | null {
  const dataDir = opts.dataDir ?? "public/data";
  const tracesDir = opts.tracesDir ?? "input/sanger_traces";
  const keyPath = opts.keyPath ?? answerKeyPath();
  if (!keyPath || !existsSync(keyPath) || !existsSync(tracesDir)) return null;
  const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
  const answerKey = readJson(keyPath) as AnswerKey;
  const index = new Map(IndexSchema.parse(readJson(join(dataDir, "index.json"))).entries.map((e) => [e.entryId, e]));
  const mping = MpingSchema.parse(readJson(join(dataDir, "mping.json"))).sequence;
  const cache = new Map<string, Locus>();
  const loadLocus = (file: string) => {
    if (!cache.has(file)) cache.set(file, LocusSchema.parse(readJson(join(dataDir, "loci", file))));
    return cache.get(file)!;
  };
  const readTrace = (p: string) => {
    const b = readFileSync(join(tracesDir, p));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  };
  return { answerKey, index, mping, loadLocus, readTrace, tracesDir, answerKeyPath: keyPath };
}

/** Wilson score 95% interval for k successes of n; null when n = 0. */
export function wilson(k: number, n: number, z = 1.959963984540054): [number, number] | null {
  if (n === 0) return null;
  const p = k / n, z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

export function classAgree(appCall: string, pipelineStatus: string): boolean | null {
  if (appCall === "inconclusive" || appCall === "error") return null;
  if (pipelineStatus !== "perfect" && pipelineStatus !== "footprint") return null;
  if (appCall === "precise_excision") return pipelineStatus === "perfect";
  if (appCall === "unchanged_insertion") return false;
  return pipelineStatus === "footprint";
}

export function pipelineNetIndel(e: Pick<PipelineEntry, "footprint_signature" | "footprint_net_indel_bp">): number | null {
  try {
    const p = parseSignature(e.footprint_signature);
    if (p.kind === "perfect") return 0;
    if (p.kind === "events") return netIndel(p.events);
    if (p.kind === "legacy") return p.netIndel;
  } catch { /* fall through to the column */ }
  return e.footprint_net_indel_bp.trim() === "" ? null : Number(e.footprint_net_indel_bp);
}

export const hasBadNote = (notes: string | undefined) => /\b(bad|fail(ed|ure)?)\b/i.test(notes ?? "");

export const REASON_CATEGORIES = [
  "does not cover site", "low quality", "mixed", "margin", "unaligned tail", "variant", "substitution-only",
  "homopolymer", "far-event quality", "other",
] as const;

/** Category of one classifier reason (order matters: the most specific patterns first). */
export function reasonCategory(r: string): (typeof REASON_CATEGORIES)[number] {
  if (/does not extend at least|too close to the end of the matching part/.test(r)) return "does not cover site";
  if (/stops matching the expected sequence/.test(r)) return "unaligned tail";
  if (/about equally well/.test(r)) return "margin";
  if (/parents sits right at|parent strains already differ|listed as differing from the reference genome/.test(r)) return "variant";
  if (/^The only changes? (is|are)/.test(r)) return "substitution-only";
  if (/inside a run of \d+/.test(r)) return "homopolymer";
  if (/bp from the excision site and rests on bases/.test(r)) return "far-event quality";
  if (/[Oo]verlapping peaks|mixture/.test(r)) return "mixed";
  if (/low quality|quality score|good enough to use after trimming|could not decide/.test(r)) return "low quality";
  return "other";
}

/** Pipeline insertions read as "inserted before pos": the app's equivalent anchor is pos − 1. */
export const insertionsBefore = (events: SignatureEvent[]): SignatureEvent[] =>
  events.map((e) => (e.type === "I" ? { ...e, genomicPos: e.genomicPos - 1 } : e));

/** Window of the donor empty allele around the TSD, padded by one base so edge insertions keep their anchor. */
function windowAllele(r: CallResult, s: AnalysisSettings) {
  const a = r.alleles!.empty;
  const lo = Math.max(0, a.tsd.start - s.eventFlank - 1), hi = Math.min(a.seq.length, a.tsd.end + s.eventFlank + 1);
  return { seq: a.seq.slice(lo, hi), gpos: a.gpos.slice(lo, hi) };
}

type SeqAgreement = { agree: boolean | null; agreeInsBefore: boolean | null; note: string };
const NO_SEQ: SeqAgreement = { agree: null, agreeInsBefore: null, note: "" };

function sequenceAgreement(r: CallResult, pipelineSig: string, s: AnalysisSettings): SeqAgreement {
  if (!EMPTY_CALLS.has(r.call) || !r.alleles) return NO_SEQ;
  let pipe: SignatureEvent[];
  try {
    const p = parseSignature(pipelineSig);
    if (p.kind === "perfect") pipe = [];
    else if (p.kind === "events") pipe = p.events;
    else return { ...NO_SEQ, note: `pipeline signature kind ${p.kind}` };
  } catch (e) { return { ...NO_SEQ, note: `pipeline signature: ${(e as Error).message}` }; }
  const w = windowAllele(r, s);
  let app: string;
  try { app = applyEvents(w, r.events); } catch (e) { return { ...NO_SEQ, note: `app events: ${(e as Error).message}` }; }
  const notes: string[] = [];
  const cmp = (ev: SignatureEvent[], tag: string) => {
    try { return applyEvents(w, ev) === app; } catch (e) { notes.push(`pipeline events${tag}: ${(e as Error).message}`); return null; }
  };
  const agree = cmp(pipe, ""), agreeInsBefore = cmp(insertionsBefore(pipe), " (insertions before pos)");
  return { agree, agreeInsBefore, note: notes.join("; ") };
}

const round = (x: number | null | undefined, d = 4) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

function errorRow(base: Omit<ConcordanceRow, keyof AppPart>, msg: string): ConcordanceRow {
  return { ...base, app_call: "error", app_tentative: "error", app_signature: "", app_net_indel: null, tentative_net_indel: null,
    n_reasons: 0, first_reason: "", reason_category: "", reasons: [], notes: [], trimmed_length: null, score_margin: null,
    flank_identity: null, min_junction_q: null, max_secondary: null, orientation: "", best_allele: "", covers_tsd30: false,
    net_indel_agree: null, tentative_net_indel_agree: null, sequence_agree: null, sequence_agree_ins_before: null, sequence_note: "",
    class_agree: null, error: msg };
}
type AppPart = Omit<ConcordanceRow, "entry_id" | "locus_id" | "population" | "line" | "trace_path" | "direction" | "plate" | "well" | "expected_status"
  | "has_bad_note" | "pipeline_status" | "pipeline_signature" | "pipeline_net_indel" | "pipeline_quality" | "pipeline_support_reads">;

/** Classify one linked trace and compare with the pipeline entry. */
export function concordanceRow(t: TraceRow, inp: ConcordanceInputs, s: AnalysisSettings = DEFAULT_SETTINGS): ConcordanceRow {
  const pe = inp.answerKey.entries[t.entry_id];
  const ie = inp.index.get(t.entry_id);
  const base = {
    entry_id: t.entry_id, locus_id: t.locus_id, population: ie?.population ?? "", line: t.line, trace_path: t.trace_path,
    direction: t.direction, plate: t.plate, well: t.well, expected_status: t.expected_status, has_bad_note: hasBadNote(t.sheet_notes),
    pipeline_status: pe?.footprint_status ?? "", pipeline_signature: pe?.footprint_signature ?? "",
    pipeline_net_indel: pe && pe.footprint_status !== "no_call" ? pipelineNetIndel(pe) : null,
    pipeline_quality: pe?.quality ?? "", pipeline_support_reads: pe?.support_reads ?? "",
  };
  if (!pe || !ie) return errorRow(base, `entry ${t.entry_id} missing from ${!pe ? "answer key" : "index.json"}`);
  let r: CallResult;
  try {
    const trace = parseAbif(inp.readTrace(t.trace_path), t.trace_path);
    r = classifyEntry({ trace, locus: inp.loadLocus(ie.locusFile), entry: ie, mping: inp.mping, settings: s });
  } catch (e) { return errorRow(base, `${(e as Error).name}: ${(e as Error).message}`); }

  const emptyCall = EMPTY_CALLS.has(r.call);
  const appNet = emptyCall ? netIndel(r.events) : null;
  const tentNet = EMPTY_CALLS.has(r.tentativeCall) && r.best?.kind === "empty" ? netIndel(r.events) : null;
  const pNet = base.pipeline_net_indel;
  const netAgree = r.call === "inconclusive" || pNet === null ? null : emptyCall ? appNet === pNet : false;
  const tentAgree = tentNet === null || pNet === null ? null : tentNet === pNet;
  const seq = pe.footprint_status === "no_call" ? NO_SEQ : sequenceAgreement(r, pe.footprint_signature, s);
  const emptyCand = r.candidates.find((c) => c.kind === "empty");
  const tsd = r.alleles?.empty.tsd;
  const covers = !!(emptyCand && tsd && emptyCand.alignment.targetStart <= tsd.start - 30 && emptyCand.alignment.targetEnd >= tsd.end + 30);
  return {
    ...base,
    app_call: r.call, app_tentative: r.tentativeCall, app_signature: r.signature, app_net_indel: appNet, tentative_net_indel: tentNet,
    n_reasons: r.reasons.length, first_reason: r.reasons[0] ?? "", reason_category: r.reasons[0] ? reasonCategory(r.reasons[0]) : "",
    reasons: r.reasons, notes: r.notes,
    trimmed_length: r.metrics.trimmedLength, score_margin: r.metrics.scoreMargin, flank_identity: round(r.metrics.flankIdentity),
    min_junction_q: r.metrics.minJunctionQ, max_secondary: round(r.metrics.maxJunctionSecondary, 3),
    orientation: r.best?.orientation ?? "", best_allele: r.best?.label ?? "", covers_tsd30: covers,
    net_indel_agree: netAgree, tentative_net_indel_agree: tentAgree, sequence_agree: seq.agree,
    sequence_agree_ins_before: seq.agreeInsBefore, sequence_note: seq.note,
    class_agree: classAgree(r.call, pe.footprint_status), error: "",
  };
}

export function linkedTraces(key: AnswerKey): TraceRow[] {
  return key.traces.filter((t) => t.sample_type === "ril" && t.entry_id.trim() !== "");
}

export function runConcordance(inp: ConcordanceInputs, s: AnalysisSettings = DEFAULT_SETTINGS,
  onRow?: (row: ConcordanceRow, i: number, n: number) => void): ConcordanceRow[] {
  const traces = linkedTraces(inp.answerKey);
  return traces.map((t, i) => {
    const row = concordanceRow(t, inp, s);
    onRow?.(row, i, traces.length);
    return row;
  });
}

/** App made a call (not inconclusive) that contradicts a pipeline perfect/footprint call (any quality). */
export const confidentContradictions = (rows: ConcordanceRow[]) =>
  rows.filter((r) => r.app_call !== "inconclusive" && r.app_call !== "error"
    && (r.pipeline_status === "perfect" || r.pipeline_status === "footprint")
    && (r.net_indel_agree === false || r.class_agree === false));

// ---------------------------------------------------------------- report rendering

export const TSV_COLUMNS: (keyof ConcordanceRow)[] = [
  "entry_id", "locus_id", "population", "line", "trace_path", "direction", "plate", "well", "expected_status", "has_bad_note",
  "pipeline_status", "pipeline_signature", "pipeline_net_indel", "pipeline_quality", "pipeline_support_reads",
  "app_call", "app_tentative", "app_signature", "app_net_indel", "tentative_net_indel", "n_reasons", "reason_category",
  "first_reason", "trimmed_length", "score_margin", "flank_identity", "min_junction_q", "max_secondary", "orientation",
  "best_allele", "covers_tsd30", "net_indel_agree", "tentative_net_indel_agree", "sequence_agree", "sequence_agree_ins_before",
  "sequence_note",
  "class_agree", "error",
];

const cell = (v: unknown) => (v === null || v === undefined ? "NA" : String(v).replace(/[\t\n\r]/g, " "));
export const toTsv = (rows: ConcordanceRow[]) =>
  [TSV_COLUMNS.join("\t"), ...rows.map((r) => TSV_COLUMNS.map((c) => cell(r[c])).join("\t"))].join("\n") + "\n";

const fmtRate = (k: number, n: number) => {
  const ci = wilson(k, n);
  return ci ? `${k}/${n} = ${(100 * k / n).toFixed(1)}% (95% CI ${(100 * ci[0]).toFixed(1)}–${(100 * ci[1]).toFixed(1)}%)` : `0/0 (n/a)`;
};
const table = (head: string[], body: (string | number)[][]) =>
  [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...body.map((r) => `| ${r.join(" | ")} |`)].join("\n");
const count = <T>(xs: T[], key: (x: T) => string) => xs.reduce((m, x) => m.set(key(x), (m.get(key(x)) ?? 0) + 1), new Map<string, number>());

const CALL_ORDER = ["precise_excision", "deletion_footprint", "insertion_footprint", "complex_footprint", "unchanged_insertion", "inconclusive", "error"];

function crossTab(rows: ConcordanceRow[], rowKey: (r: ConcordanceRow) => string, rowVals: string[]): string {
  const cols = CALL_ORDER.filter((c) => rows.some((r) => r.app_call === c));
  const body = rowVals.map((v) => {
    const sub = rows.filter((r) => rowKey(r) === v);
    return [v, ...cols.map((c) => sub.filter((r) => r.app_call === c).length), sub.length];
  });
  body.push(["total", ...cols.map((c) => rows.filter((r) => r.app_call === c).length), rows.length]);
  return table(["", ...cols, "total"], body);
}

export interface SummaryMeta { date: string; runtimeSec: number; settings: AnalysisSettings; answerKeyPath: string }

export function renderSummary(rows: ConcordanceRow[], meta: SummaryMeta): string {
  const out: string[] = [];
  const calls = rows.filter((r) => r.pipeline_status !== "no_call");
  const nonInc = calls.filter((r) => r.app_call !== "inconclusive" && r.app_call !== "error");
  const rate = (sel: (r: ConcordanceRow) => boolean | null) => {
    const v = nonInc.map(sel).filter((x): x is boolean => x !== null);
    return fmtRate(v.filter(Boolean).length, v.length);
  };
  out.push(`# Concordance: app classifier vs pipeline calls (${meta.date})`, "",
    "PRIVATE — derived from the git-ignored answer key. Student names and sheet notes are omitted.", "",
    `- Linked RIL traces: ${rows.length} (errors: ${rows.filter((r) => r.error).length})`,
    `- Runtime: ${meta.runtimeSec.toFixed(1)} s`,
    `- Settings: DEFAULT_SETTINGS \`${JSON.stringify(meta.settings)}\``, "");

  out.push("## Calls: expected_status × app call", "",
    crossTab(rows, (r) => r.expected_status, [...new Set(rows.map((r) => r.expected_status))].sort()), "",
    "## Calls: pipeline footprint_status × app call", "",
    crossTab(rows, (r) => r.pipeline_status, [...new Set(rows.map((r) => r.pipeline_status))].sort()), "",
    "## Calls: pipeline quality × app call", "",
    crossTab(rows, (r) => r.pipeline_quality, ["high", "medium", "low"].filter((q) => rows.some((r) => r.pipeline_quality === q))), "");

  out.push("## Agreement among app non-inconclusive calls (pipeline perfect/footprint rows)", "",
    `- App non-inconclusive: ${nonInc.length} of ${calls.length}`,
    `- Net indel: ${rate((r) => r.net_indel_agree)}`,
    `- Sequence over TSD±${meta.settings.eventFlank} (pipeline event notation only): ${rate((r) => r.sequence_agree)}`,
    `- Same, reading pipeline insertions as inserted BEFORE pos (diagnostic): ${rate((r) => r.sequence_agree_ins_before)}`,
    `- Class (precise↔Perfect, footprint↔footprint): ${rate((r) => r.class_agree)}`, "");
  for (const q of ["high", "medium", "low"]) {
    const sub = nonInc.filter((r) => r.pipeline_quality === q);
    if (!sub.length) continue;
    const v = (sel: (r: ConcordanceRow) => boolean | null) => {
      const xs = sub.map(sel).filter((x): x is boolean => x !== null);
      return fmtRate(xs.filter(Boolean).length, xs.length);
    };
    out.push(`- Pipeline quality ${q}: net ${v((r) => r.net_indel_agree)}; sequence ${v((r) => r.sequence_agree)}; class ${v((r) => r.class_agree)}`);
  }
  const incT = calls.filter((r) => r.app_call === "inconclusive").map((r) => r.tentative_net_indel_agree).filter((x): x is boolean => x !== null);
  out.push("", `- Inconclusive rows whose tentative (unguarded) empty-allele call matches the pipeline net indel: ${fmtRate(incT.filter(Boolean).length, incT.length)}`, "");

  const contra = confidentContradictions(rows);
  const line = (r: ConcordanceRow) =>
    `| ${r.trace_path} | ${r.entry_id} | ${r.pipeline_quality} | ${r.pipeline_signature || "(none)"} (${cell(r.pipeline_net_indel)}) | ${r.app_call} | ${r.app_signature} (${cell(r.app_net_indel)}) | ${cell(r.sequence_agree)} / ${cell(r.sequence_agree_ins_before)} |`;
  const head = "| trace | entry | pipeline quality | pipeline sig (net) | app call | app sig (net) | seq agree / ins-before |\n|---|---|---|---|---|---|---|";
  out.push("## Confident contradictions (app non-inconclusive; net indel or class disagrees)", "");
  for (const [label, sel] of [["High-quality pipeline calls", (r: ConcordanceRow) => r.pipeline_quality === "high"],
    ["Medium/low-quality pipeline calls", (r: ConcordanceRow) => r.pipeline_quality !== "high"]] as const) {
    const sub = contra.filter(sel);
    out.push(`### ${label}: ${sub.length}`, "");
    if (sub.length) out.push(head, ...sub.map(line), "");
  }
  const seqOnly = nonInc.filter((r) => r.sequence_agree === false && r.net_indel_agree !== false && r.class_agree !== false);
  out.push(`### Same net indel and class, different sequence: ${seqOnly.length}`, "");
  if (seqOnly.length) out.push(head, ...seqOnly.map(line), "");

  const inc = rows.filter((r) => r.app_call === "inconclusive");
  out.push("## Inconclusive breakdown", "", `Inconclusive: ${inc.length} of ${rows.length}.`, "");
  const first = count(inc, (r) => r.reason_category);
  const any = new Map<string, number>();
  for (const r of inc) for (const c of new Set(r.reasons.map(reasonCategory))) any.set(c, (any.get(c) ?? 0) + 1);
  const firstCovered = count(inc.filter((r) => r.covers_tsd30), (r) => r.reason_category);
  out.push(table(["reason category", "first reason", "first reason, read covers TSD±30", "any reason"],
    REASON_CATEGORIES.map((c) => [c, first.get(c) ?? 0, firstCovered.get(c) ?? 0, any.get(c) ?? 0])), "");
  const others = inc.filter((r) => r.reason_category === "other");
  if (others.length) out.push("First reasons in 'other':", "", ...[...count(others, (r) => r.first_reason)].map(([k, v]) => `- (${v}) ${k}`), "");
  out.push(`- Inconclusive traces whose read does not cover TSD±30 on the empty allele: ${inc.filter((r) => !r.covers_tsd30).length}`,
    `- Inconclusive traces with a bad/failed sheet note: ${inc.filter((r) => r.has_bad_note).length} (all traces with one: ${rows.filter((r) => r.has_bad_note).length})`, "");

  // F vs R: the forward and reverse read of one sample (same entry, plate and well).
  const byEntry = new Map<string, ConcordanceRow[]>();
  for (const r of rows) { const k = `${r.entry_id} @${r.plate}:${r.well}`; byEntry.set(k, [...(byEntry.get(k) ?? []), r]); }
  let both = 0, bothCalled = 0, sameCall = 0, sameSig = 0, oneCalled = 0, noneCalled = 0;
  const diff: string[] = [];
  for (const [id, rs] of byEntry) {
    const f = rs.filter((r) => r.direction === "F"), rv = rs.filter((r) => r.direction === "R");
    for (const a of f) for (const b of rv) {
      both++;
      const ca = a.app_call !== "inconclusive" && a.app_call !== "error", cb = b.app_call !== "inconclusive" && b.app_call !== "error";
      if (ca && cb) {
        bothCalled++;
        if (a.app_call === b.app_call) sameCall++;
        if (a.app_signature === b.app_signature) sameSig++;
        else diff.push(`| ${id} | ${a.trace_path}: ${a.app_call} ${a.app_signature} | ${b.trace_path}: ${b.app_call} ${b.app_signature} | ${a.pipeline_signature} |`);
      } else if (ca || cb) oneCalled++;
      else noneCalled++;
    }
  }
  out.push("## Forward vs reverse reads of the same sample (entry + plate + well)", "",
    `- F/R pairs: ${both}; both called: ${bothCalled}; one called: ${oneCalled}; neither: ${noneCalled}`,
    `- Both called, same call: ${fmtRate(sameCall, bothCalled)}; same signature: ${fmtRate(sameSig, bothCalled)}`, "");
  if (diff.length) out.push("| entry @plate:well | F | R | pipeline |\n|---|---|---|---|", ...diff, "");
  // Across all reads of an entry (several plates): do the called reads agree?
  const entryCalls = new Map<string, Set<string>>();
  for (const r of rows) if (r.app_call !== "inconclusive" && r.app_call !== "error")
    entryCalls.set(r.entry_id, (entryCalls.get(r.entry_id) ?? new Set()).add(r.app_signature));
  const multi = [...entryCalls].filter(([id]) => rows.filter((r) => r.entry_id === id && r.app_call !== "inconclusive").length > 1);
  out.push(`- Entries with ≥ 2 called reads (any plate): ${multi.length}; all reads give the same signature: ${multi.filter(([, s]) => s.size === 1).length}`, "");

  const nc = rows.filter((r) => r.pipeline_status === "no_call");
  out.push(`## Pipeline no_call rows: ${nc.length}`, "");
  if (nc.length) out.push("| trace | entry | quality | app call | app sig | first reason |\n|---|---|---|---|---|---|",
    ...nc.map((r) => `| ${r.trace_path} | ${r.entry_id} | ${r.pipeline_quality} | ${r.app_call} | ${r.app_signature} | ${r.first_reason} |`), "");

  const errs = rows.filter((r) => r.error);
  if (errs.length) out.push("## Errors", "", ...errs.map((r) => `- ${r.trace_path}: ${r.error}`), "");
  out.push("Definitions: see the header of scripts/lib/concordance.ts.", "");
  return out.join("\n");
}
