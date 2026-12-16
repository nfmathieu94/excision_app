// Per-site report (one RIL × locus, every read analysed for it): the JSON a student downloads and an instructor
// re-opens, and the data behind the print view. Pure.
//
// Only what the student saw or did goes in: their answers, the app's answers once revealed (never before), the
// reconciliation and final answer, the read metadata, trims, changed settings, troubleshooting log and the
// alignment excerpt shown in step 4 (and, optionally, the site's MUSCLE multiple-alignment excerpt, `msa`), and the
// guided questions the student was shown with their answers (`questions`; optional, absent from older reports). No
// answer-key data exists in the app, and none is added here.
// Determinism: `buildReport` writes fields in a fixed order and `reportToJson` re-serialises through the strict
// schema, so the same report always gives the same bytes. `generatedAt` and the chromatogram images are supplied
// by the caller (the UI), which keeps this module free of clocks and canvases.
import { z } from "zod";
import { alignmentRows, junctionWindow } from "./alignmentLayout";
import type { CallResult } from "./classify";
import { visibleAutomaticCall } from "./interpretation";
import { LOCATION_CATEGORIES } from "./location";
import { locationDifferences, locationWorkflow, type LocationAnswer } from "./locationAnswer";
import { APP_NAME } from "./meta";
import { MAX_ANSWER_CHARS, type ReadWork, type SiteWork } from "./persistence";
import { QUESTION_ID } from "./questionId";
import { CONTENT, isAnswered, PART_IDS, partTitle, questionState, visibleQuestions, type QuestionContent } from "./questions";
import { CALL_TYPES } from "./presentation";
import type { IndexEntry, Locus } from "./schema";
import { DEFAULT_SETTINGS, type AnalysisSettings } from "./settings";

export const REPORT_SCHEMA_ID = "mping-excision-report";
export const REPORT_VERSION = 1;
/** Bases either side of the TSD in the alignment excerpt. */
export const EXCERPT_FLANK = 30;
/** Largest chromatogram data URL kept (≈150 kB of PNG after base64). */
export const MAX_CHROMATOGRAM_DATA_URL_CHARS = 200_000;
/** Largest report file the viewer reads (a real one is well under 1 MB). */
export const MAX_REPORT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_REPORT_READS = 50;
/** A PNG data URL: the base64 must start with the PNG signature (89 50 4E 47 0D 0A 1A 0A → "iVBORw0KGgo"). */
const PNG_DATA_URL = /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*=*$/;

/** Agreement derived from the answers themselves (the stored field is checked against it, never trusted). */
export function footprintAgreement(f: { student: { call: string } | null; app: { call: string } | null }): "agree" | "disagree" | null {
  return f.student && f.app ? (f.student.call === f.app.call ? "agree" : "disagree") : null;
}
export function locationAgreement(l: {
  student: { category: string; geneId: string | null } | null;
  app: { category: string; geneId: string | null; geneIds: string[] } | null;
}): "agree" | "disagree" | null {
  if (!l.student || !l.app) return null;
  const d = locationDifferences(l.student as LocationAnswer, l.app as Parameters<typeof locationDifferences>[1]);
  return d.category || d.gene ? "disagree" : "agree";
}

// ---- Schema -----------------------------------------------------------------------------------------------------

const CallType = z.enum(CALL_TYPES as unknown as [string, ...string[]]);
const Category = z.enum(LOCATION_CATEGORIES as unknown as [string, ...string[]]);
const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const Status = z.enum(["not_started", "submitted", "revealed", "complete"]);
const Agreement = z.enum(["agree", "disagree"]).nullable();
const Text = z.string().max(20_000);

/** Section consistency: an app answer only after the reveal, a final answer only when complete. */
function sectionRules(s: { status: string; student: unknown; app: unknown; agreement: unknown; reconciliation: unknown }, final: unknown, ctx: z.RefinementCtx) {
  const revealed = s.status === "revealed" || s.status === "complete";
  const bad = (message: string) => ctx.addIssue({ code: "custom", message });
  if ((s.status === "not_started") !== (s.student === null)) bad("student answer does not match the status");
  if (!revealed && (s.app !== null || s.agreement !== null || s.reconciliation !== null)) bad("app answer before the reveal");
  if (revealed && (s.app === null || s.agreement === null)) bad("revealed section without the app answer");
  if ((s.status === "complete") !== (final !== null)) bad("final answer does not match the status");
}

const FootprintSchema = z
  .object({
    status: Status,
    student: z.object({ call: CallType, justification: Text }).strict().nullable(),
    app: z
      .object({ call: CallType, tentativeCall: CallType, reasons: z.array(Text), notes: z.array(Text), signature: z.string().max(2000) })
      .strict()
      .nullable(),
    agreement: Agreement,
    reconciliation: Text.nullable(),
    finalCall: CallType.nullable(),
  })
  .strict()
  .superRefine((f, ctx) => {
    sectionRules(f, f.finalCall, ctx);
    if (f.agreement !== footprintAgreement(f)) ctx.addIssue({ code: "custom", message: "agreement does not match the calls" });
  });

const LocationAnswer = z.object({ category: Category, geneId: z.string().max(200).nullable() }).strict();
const LocationSchema = z
  .object({
    status: Status,
    student: z.object({ category: Category, geneId: z.string().max(200).nullable(), justification: Text }).strict().nullable(),
    app: z
      .object({
        category: Category,
        geneId: z.string().max(200).nullable(),
        geneIds: z.array(z.string().max(200)),
        distanceBp: z.number().nullable(),
        explanation: Text.nullable(),
      })
      .strict()
      .nullable(),
    agreement: Agreement,
    reconciliation: Text.nullable(),
    final: LocationAnswer.nullable(),
  })
  .strict()
  .superRefine((l, ctx) => {
    sectionRules(l, l.final, ctx);
    if (l.agreement !== locationAgreement(l)) ctx.addIssue({ code: "custom", message: "agreement does not match the answers" });
  });

const ReadSchema = z
  .object({
    fileName: z.string().max(500),
    sha256: Hex64,
    sampleName: z.string().max(500),
    bases: z.number().int().nonnegative(),
    example: z.boolean(),
    orientation: z.enum(["forward", "reverse"]).nullable(),
    orientationChosenBy: z.enum(["app", "student"]),
    trim: z.object({ firstBase: z.number().int(), lastBase: z.number().int(), keptBases: z.number().int().nonnegative() }).strict(),
    nonDefaultSettings: z.array(z.object({ setting: z.string(), value: z.number(), default: z.number() }).strict()),
    troubleshooting: z.array(z.object({ n: z.number().int().positive(), tool: z.string().max(200), detail: z.string().max(2000) }).strict()),
    alignmentExcerpt: Text.nullable(),
    chromatogramPng: z.string().max(MAX_CHROMATOGRAM_DATA_URL_CHARS).regex(PNG_DATA_URL).nullable(),
    footprint: FootprintSchema,
  })
  .strict();

/** The site's MUSCLE multiple alignment as shown in step 4 (optional: absent from older reports and when it did
 *  not run). */
const MsaSchema = z
  .object({
    tool: z.literal("MUSCLE"),
    /** MUSCLE's self-reported version. */
    version: z.string().max(100),
    /** Where the program came from (the self-hosted Biowasm package). */
    package: z.string().max(100),
    sequences: z.array(z.string().max(200)).max(MAX_REPORT_READS + 10),
    excerpt: Text,
  })
  .strict();

/** One guided question as the student saw it, with their answer (null = nothing written). `answered` follows the
 *  app's rule (at least MIN_TEXT_CHARS letters) and is checked against the answer, never trusted. */
const QuestionItemSchema = z
  .object({
    id: z.string().regex(QUESTION_ID).max(100),
    text: z.string().min(1).max(2000),
    /** The tool card's tool, for part A questions; else null. */
    tool: z.string().max(500).nullable(),
    kind: z.enum(["required", "optional"]),
    answer: z.string().max(MAX_ANSWER_CHARS).nullable(),
    answered: z.boolean(),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (q.answered !== isAnswered(q.answer ?? undefined)) ctx.addIssue({ code: "custom", message: "answered does not match the answer" });
  });

const QuestionsSchema = z
  .object({
    parts: z
      .array(z.object({ part: z.enum(PART_IDS), title: z.string().min(1).max(200), items: z.array(QuestionItemSchema).max(200) }).strict())
      .max(PART_IDS.length),
  })
  .strict();

export const ReportV1Schema = z
  .object({
    schema: z.literal(REPORT_SCHEMA_ID),
    version: z.literal(REPORT_VERSION),
    generatedAt: z.iso.datetime(),
    /** Built from the app's example traces, not the student's own data. */
    example: z.boolean(),
    app: z.object({ name: z.string().max(100), version: z.string().max(100) }).strict(),
    data: z
      .object({
        assembly: z.literal("MSU7"),
        dataVersion: z.string().max(100),
        manifestHashes: z.record(z.string().max(200), Hex64).refine((h) => Object.keys(h).length <= 100, "too many manifest entries"),
      })
      .strict(),
    student: z.object({ name: z.string().max(200), section: z.string().max(200) }).strict(),
    site: z
      .object({
        entryId: z.string().min(1),
        population: z.string(),
        line: z.string().min(1),
        locusId: z.string().min(1),
        chrom: z.string(),
        siteStart: z.number().int(),
        siteEnd: z.number().int(),
        parentOther: z.string(),
        parentHeg4: z.string(),
        donorParents: z.array(z.string()),
        siteType: z.string(),
      })
      .strict(),
    reads: z.array(ReadSchema).max(MAX_REPORT_READS),
    msa: MsaSchema.optional(),
    location: LocationSchema,
    questions: QuestionsSchema.optional(),
  })
  .strict();

export type ReportV1 = z.infer<typeof ReportV1Schema>;
export type ReportRead = ReportV1["reads"][number];
export type ReportSite = ReportV1["site"];
export type ReportFootprint = ReportRead["footprint"];
export type ReportLocation = ReportV1["location"];
export type ReportMsa = NonNullable<ReportV1["msa"]>;
export type ReportQuestions = NonNullable<ReportV1["questions"]>;
export type ReportQuestion = ReportQuestions["parts"][number]["items"][number];

export interface ReportMeta {
  /** ISO 8601 timestamp (the UI passes the time the report was generated). */
  generatedAt: string;
  appVersion: string;
  data: ReportV1["data"];
  student: ReportV1["student"];
  site: ReportSite;
  /** sha256 → PNG data URL of the chromatogram around the junction (only reads whose trace is open). */
  chromatograms?: Readonly<Record<string, string>>;
  /** The site's multiple alignment, when it ran (the UI supplies it; not saved in the browser). */
  msa?: ReportMsa;
}

// ---- Building -----------------------------------------------------------------------------------------------

/** Site facts from the public index entry and locus (the locus id is parsed when the locus is not loaded). */
export function siteInfo(entry: IndexEntry, locus: Pick<Locus, "chrom" | "siteStart" | "siteEnd"> | null): ReportSite {
  const m = /^(.+):(\d+)-(\d+)$/.exec(entry.locusId);
  return {
    entryId: entry.entryId,
    population: entry.population,
    line: entry.line,
    locusId: entry.locusId,
    chrom: locus?.chrom ?? m?.[1] ?? "",
    siteStart: locus?.siteStart ?? Number(m?.[2] ?? 0),
    siteEnd: locus?.siteEnd ?? Number(m?.[3] ?? 0),
    parentOther: entry.parentOther,
    parentHeg4: entry.parentHeg4,
    donorParents: [...entry.donorParents],
    siteType: entry.siteSource,
  };
}

/** Settings that differ from the defaults, in DEFAULT_SETTINGS order (scoring as "scoring.<field>"). */
export function nonDefaultSettings(s: AnalysisSettings): ReportRead["nonDefaultSettings"] {
  const out: ReportRead["nonDefaultSettings"] = [];
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AnalysisSettings)[]) {
    if (key === "scoring") {
      for (const k of Object.keys(DEFAULT_SETTINGS.scoring) as (keyof AnalysisSettings["scoring"])[])
        if (s.scoring[k] !== DEFAULT_SETTINGS.scoring[k]) out.push({ setting: `scoring.${k}`, value: s.scoring[k], default: DEFAULT_SETTINGS.scoring[k] });
    } else if (s[key] !== DEFAULT_SETTINGS[key]) out.push({ setting: key, value: s[key], default: DEFAULT_SETTINGS[key] });
  }
  return out;
}

const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * The best alignment around the junction as monospace text: a title, the genome range, then the expected allele
 * (mPing bases in lower case), match marks (| same, × different, blank where the read does not reach), the read,
 * and a TSD marker row. TSD ± `flank` allele bases; null when no alignment was possible.
 */
export function alignmentExcerpt(result: CallResult, chrom: string, flank = EXCERPT_FLANK): string | null {
  const best = result.best;
  if (!best || !result.alleles) return null;
  const allele = best.kind === "empty" ? result.alleles.empty : result.alleles.inserted[best.insertedIndex ?? 0];
  if (!allele) return null;
  const layout = alignmentRows(best.alignment, result.reads[best.orientation], allele, junctionWindow(allele, best.alignment, flank));
  const cols = layout.columns;
  const title = `Your read vs ${best.kind === "empty" ? "the empty site" : "the site with mPing"} (${best.orientation === "reverse" ? "reverse orientation: reverse-complemented" : "forward orientation"})`;
  const range = layout.firstGpos !== null && layout.lastGpos !== null ? `${chrom}:${fmt(layout.firstGpos)} … ${chrom}:${fmt(layout.lastGpos)}` : chrom;
  const row = (label: string, cells: string) => `${label.padEnd(11)}${cells}`;
  return [
    title,
    range,
    row("Expected", cols.map((c) => (c.inElement ? c.allele.toLowerCase() : c.allele)).join("")),
    row("", cols.map((c) => (c.kind === "match" ? "|" : c.kind === "uncovered" ? " " : "×")).join("")),
    row("Your read", cols.map((c) => c.read).join("")),
    row("TSD", cols.map((c) => (c.inTsd ? "^" : " ")).join("")),
  ].join("\n");
}

const statusOf = (phase: "evidence" | "submitted" | "revealed" | "complete") => (phase === "evidence" ? "not_started" : phase);

function footprintSection(r: ReadWork): ReportFootprint {
  const s = r.interpretation;
  const status = statusOf(s.phase);
  const auto = visibleAutomaticCall(s);
  const student = status !== "not_started" && s.studentCall ? { call: s.studentCall, justification: s.justification ?? "" } : null;
  return {
    status: student ? status : "not_started",
    student,
    app: auto && student ? { call: auto.call, tentativeCall: auto.tentativeCall, reasons: [...auto.reasons], notes: [...(auto.notes ?? [])], signature: auto.signature ?? "" } : null,
    agreement: auto && student ? footprintAgreement({ student, app: auto }) : null,
    reconciliation: auto && student ? (s.reconciliation ?? null) : null,
    finalCall: s.phase === "complete" && student ? (s.finalCall ?? null) : null,
  };
}

function locationSection(site: SiteWork): ReportLocation {
  const s = site.location;
  const app = locationWorkflow.visibleApp(s);
  const student = s.phase !== "evidence" && s.answer ? { category: s.answer.category, geneId: s.answer.geneId, justification: s.justification ?? "" } : null;
  const shown = app && student;
  const d = shown ? locationDifferences(student, app) : null;
  return {
    status: student ? statusOf(s.phase) : "not_started",
    student,
    app: shown ? { category: app.category, geneId: app.geneId, geneIds: [...app.geneIds], distanceBp: app.distanceBp, explanation: site.locationExplanation } : null,
    agreement: d ? (d.category || d.gene ? "disagree" : "agree") : null,
    reconciliation: shown ? (s.reconciliation ?? null) : null,
    final: s.phase === "complete" && student && s.final ? { category: s.final.category, geneId: s.final.geneId } : null,
  };
}

const validPng = (u: string | undefined): string | null =>
  u !== undefined && u.length <= MAX_CHROMATOGRAM_DATA_URL_CHARS && PNG_DATA_URL.test(u) ? u : null;

function readSection(r: ReadWork, meta: ReportMeta): ReportRead {
  return {
    fileName: r.fileName,
    sha256: r.sha256,
    sampleName: r.sampleName,
    bases: r.bases,
    example: r.demoId !== null,
    orientation: r.orientation,
    orientationChosenBy: r.orientationChosenBy,
    trim: { firstBase: r.trim.start + 1, lastBase: r.trim.end, keptBases: Math.max(0, r.trim.end - r.trim.start) },
    nonDefaultSettings: nonDefaultSettings(r.settings),
    troubleshooting: r.toolLog.map((t) => ({ n: t.n, tool: t.tool, detail: t.detail })),
    alignmentExcerpt: r.alignmentExcerpt,
    chromatogramPng: validPng(meta.chromatograms?.[r.sha256]),
    footprint: footprintSection(r),
  };
}

/** The questions shown for this site (by part, content order) with the student's answers. Hidden outcome branches
 *  are left out, exactly as on screen. */
export function questionsSection(site: SiteWork, content: QuestionContent = CONTENT): ReportQuestions {
  const shown = visibleQuestions(content, questionState(site));
  const parts: ReportQuestions["parts"] = [];
  for (const part of PART_IDS) {
    const qs = shown.filter((q) => q.part === part);
    if (qs.length === 0) continue;
    parts.push({
      part,
      title: partTitle(content, part),
      items: qs.map((q) => {
        const text = site.answers[q.id]?.text.trim() ?? "";
        return {
          id: q.id,
          text: q.text,
          tool: q.toolId ? (content.tools.find((t) => t.id === q.toolId)?.name ?? null) : null,
          kind: q.kind,
          answer: text === "" ? null : text,
          answered: isAnswered(text),
        };
      }),
    });
  }
  return { parts };
}

export function buildReport(site: SiteWork, meta: ReportMeta): ReportV1 {
  const reads = site.reads.map((r) => readSection(r, meta));
  return {
    schema: REPORT_SCHEMA_ID,
    version: REPORT_VERSION,
    generatedAt: meta.generatedAt,
    example: reads.some((r) => r.example),
    app: { name: APP_NAME, version: meta.appVersion },
    data: {
      assembly: meta.data.assembly,
      dataVersion: meta.data.dataVersion,
      manifestHashes: Object.fromEntries(Object.entries(meta.data.manifestHashes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    },
    student: { name: meta.student.name.trim(), section: meta.student.section.trim() },
    site: { ...meta.site, donorParents: [...meta.site.donorParents] },
    reads,
    ...(meta.msa ? { msa: { ...meta.msa, sequences: [...meta.msa.sequences] } } : {}),
    location: locationSection(site),
    questions: questionsSection(site),
  };
}

/** Reads with a submitted call (full sections) vs files opened but never interpreted (a compact list), in order. */
export function partitionReads<R extends Pick<ReportRead, "footprint">>(reads: readonly R[]): { interpreted: R[]; notInterpreted: R[] } {
  return {
    interpreted: reads.filter((r) => r.footprint.status !== "not_started"),
    notInterpreted: reads.filter((r) => r.footprint.status === "not_started"),
  };
}

// ---- Serialising and re-opening --------------------------------------------------------------------------------

/** Pretty JSON with the schema's key order (manifest hashes sorted by file name). */
export function reportToJson(r: ReportV1): string {
  const p = ReportV1Schema.parse(r);
  const hashes = Object.fromEntries(Object.entries(p.data.manifestHashes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${JSON.stringify({ ...p, data: { ...p.data, manifestHashes: hashes } }, null, 2)}\n`;
}

/** `mping-report_<line>_<locus>.json`, with anything but letters, digits, _ and - replaced by "-". */
export function reportFileName(r: Pick<ReportV1, "site">): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "-");
  return `mping-report_${safe(r.site.line)}_${safe(r.site.locusId)}.json`;
}

export type ParseReportResult = { ok: true; report: ReportV1 } | { ok: false; error: string };

/** Validate a saved report (text or parsed JSON). Errors are written for students and instructors. */
export function parseReport(input: unknown): ParseReportResult {
  let raw = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      return { ok: false, error: "This is not a report file: it could not be read as JSON. Pick the .json file downloaded from the report page." };
    }
  }
  const head = raw as { schema?: unknown; version?: unknown } | null;
  if (typeof raw !== "object" || raw === null || head?.schema !== REPORT_SCHEMA_ID)
    return { ok: false, error: "This file is not an mPing Excision Explorer report. Pick the .json file downloaded from the report page." };
  if (head.version !== REPORT_VERSION)
    return {
      ok: false,
      error: `This report is version ${String(head.version)}, which this copy of the app cannot read${typeof head.version === "number" && head.version > REPORT_VERSION ? " (it was made by a newer version of the app; reload the page to get the latest version)" : ""}.`,
    };
  const parsed = ReportV1Schema.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path.join(".") || "the report";
    return { ok: false, error: `This report file has been changed or damaged, so it cannot be shown (problem at ${where}). Ask the student to download it again.` };
  }
  return { ok: true, report: parsed.data };
}
