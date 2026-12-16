// Per-site work saved in the student's own browser (localStorage), so answers and reports survive a reload.
// Pure, apart from `browserStorage()`, a thin adapter over window.localStorage. Every storage access is wrapped in
// try/catch: the app must work when storage is missing, full, blocked (private windows) or holds damaged data.
//
// What is stored (nothing leaves the browser): per site (entryId), every read analysed for it — file name, SHA-256,
// sample name, base count, demo id, orientation, trim, settings, troubleshooting log, the alignment excerpt text and
// the footprint interpretation state — plus the site's location answer state and the explanation shown at its
// reveal, the site's guided-question answers (question id → text and time of the last edit), the student's name/section (typed in the report view) and the last site picked. Never the trace itself
// (no channels, qualities or chromatogram images): to see a chromatogram again the student reopens the .ab1 file.
//
// Versioning: the key carries the major version (STORAGE_KEY) and the payload a `version` number. `migrateWork`
// upgrades older payloads step by step through MIGRATIONS; newer payloads are refused without being overwritten on
// load. Version 2 (guided questions) added `answers` to every site; the key stays "…:v1" (it changes only if the
// layout changes so much that a migration is impossible), so version-1 work is found and upgraded in place.
import { z } from "zod";
import type { Orientation } from "./classify";
import type { InterpretationState } from "./interpretation";
import { LOCATION_CATEGORIES } from "./location";
import { QUESTION_ID } from "./questionId";
import type { LocationState } from "./locationAnswer";
import { CALL_TYPES } from "./presentation";
import type { AnalysisSettings } from "./settings";

export const WORK_VERSION = 2;
export const STORAGE_KEY = "mping-excision-explorer:work:v1";
/** A damaged payload is copied here before it is replaced, so nothing is lost silently. */
export const BACKUP_KEY = `${STORAGE_KEY}:corrupt-backup`;

export interface ToolLogEntry {
  n: number;
  tool: string;
  detail: string;
}

export interface ReadWork {
  sha256: string;
  fileName: string;
  sampleName: string;
  bases: number;
  demoId: string | null;
  orientation: Orientation | null;
  orientationChosenBy: "app" | "student";
  /** 0-based half-open base range of the forward trace. */
  trim: { start: number; end: number };
  settings: AnalysisSettings;
  toolLog: ToolLogEntry[];
  /** Plain-text alignment around the TSD (see report.ts alignmentExcerpt); null when no alignment was possible. */
  alignmentExcerpt: string | null;
  interpretation: InterpretationState;
}

export interface SiteWork {
  entryId: string;
  /** In the order the reads were first analysed. */
  reads: ReadWork[];
  location: LocationState;
  /** The explanation shown with the app's location at its reveal (needs the gene models, so it is kept). */
  locationExplanation: string | null;
  /** Guided-question answers for this site: question id → the student's text (editable at any time) and when it was
   *  last edited (ISO 8601, UTC), so two tabs merge each question by its newest edit. */
  answers: Record<string, AnswerWork>;
}

export interface AnswerWork {
  text: string;
  updatedAt: string;
}

export interface SavedWork {
  version: typeof WORK_VERSION;
  student: { name: string; section: string };
  lastEntryId: string | null;
  sites: Record<string, SiteWork>;
}

/** Longest answer kept (the report allows the same). */
export const MAX_ANSWER_CHARS = 20_000;

// ---- Schemas (validate what comes back from storage) -------------------------------------------------------------

const CallTypeSchema = z.enum(CALL_TYPES as unknown as [string, ...string[]]);
const CategorySchema = z.enum(LOCATION_CATEGORIES as unknown as [string, ...string[]]);
const Count = z.number().int().nonnegative();
const LogSchema = z.array(z.object({ step: z.number().int().positive(), action: z.string().min(1) }).strict());
const PhaseSchema = z.enum(["evidence", "submitted", "revealed", "complete"]);

const InterpretationSchema = z
  .object({
    phase: PhaseSchema,
    studentCall: CallTypeSchema.optional(),
    justification: z.string().optional(),
    automaticCall: z
      .object({
        call: CallTypeSchema,
        tentativeCall: CallTypeSchema,
        reasons: z.array(z.string()),
        signature: z.string().optional(),
        notes: z.array(z.string()).optional(),
      })
      .strict()
      .optional(),
    reconciliation: z.string().optional(),
    finalCall: CallTypeSchema.optional(),
    log: LogSchema,
  })
  .strict();

const LocationAnswerSchema = z.object({ category: CategorySchema, geneId: z.string().nullable() }).strict();
const AppLocationSchema = z
  .object({
    category: CategorySchema,
    geneId: z.string().nullable(),
    geneIds: z.array(z.string()),
    transcriptId: z.string().nullable(),
    distanceBp: z.number().nullable(),
    nearer: z
      .object({ geneId: z.string(), distanceBp: z.number(), direction: z.enum(["upstream", "downstream"]) })
      .strict()
      .nullable(),
  })
  .strict();
const LocationStateSchema = z
  .object({
    phase: PhaseSchema,
    answer: LocationAnswerSchema.optional(),
    justification: z.string().optional(),
    app: AppLocationSchema.optional(),
    reconciliation: z.string().optional(),
    final: LocationAnswerSchema.optional(),
    log: LogSchema,
  })
  .strict();

const SettingsSchema = z
  .object({
    trimCutoff: z.number(),
    minReadLength: z.number(),
    eventFlank: z.number(),
    qualityFlank: z.number(),
    minAnchor: z.number(),
    minJunctionQ: z.number(),
    minFarEventQ: z.number(),
    minHomopolymerRun: z.number(),
    maxSecondaryRatio: z.number(),
    maxMixedPositions: z.number(),
    minFlankIdentity: z.number(),
    minAlleleScoreMargin: z.number(),
    scoring: z.object({ match: z.number(), mismatch: z.number(), gapOpen: z.number(), gapExtend: z.number() }).strict(),
  })
  .strict();

const ReadWorkSchema = z
  .object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    fileName: z.string(),
    sampleName: z.string(),
    bases: Count,
    demoId: z.string().nullable(),
    orientation: z.enum(["forward", "reverse"]).nullable(),
    orientationChosenBy: z.enum(["app", "student"]),
    trim: z.object({ start: Count, end: Count }).strict(),
    settings: SettingsSchema,
    toolLog: z.array(z.object({ n: z.number().int().positive(), tool: z.string(), detail: z.string() }).strict()),
    alignmentExcerpt: z.string().nullable(),
    interpretation: InterpretationSchema,
  })
  .strict();

const SiteWorkSchema = z
  .object({
    entryId: z.string().min(1),
    reads: z.array(ReadWorkSchema),
    location: LocationStateSchema,
    locationExplanation: z.string().nullable(),
    // Like every other field, one malformed answer makes the whole payload invalid: the load reports "corrupt",
    // keeps a backup copy (BACKUP_KEY) and starts afresh, rather than silently dropping parts of the work.
    answers: z.record(
      z.string().regex(QUESTION_ID).max(100),
      z.object({ text: z.string().max(MAX_ANSWER_CHARS), updatedAt: z.iso.datetime() }).strict(),
    ),
  })
  .strict();

export const SavedWorkSchema = z
  .object({
    version: z.literal(WORK_VERSION),
    student: z.object({ name: z.string(), section: z.string() }).strict(),
    lastEntryId: z.string().nullable(),
    sites: z.record(z.string(), SiteWorkSchema),
  })
  .strict();

// ---- Pure helpers ---------------------------------------------------------------------------------------------

export function emptyWork(): SavedWork {
  return { version: WORK_VERSION, student: { name: "", section: "" }, lastEntryId: null, sites: {} };
}

export const emptySite = (entryId: string): SiteWork => ({ entryId, reads: [], location: { phase: "evidence", log: [] }, locationExplanation: null, answers: {} });

/** Add a read to a site, or replace the read with the same SHA-256 (keeping its place). */
export function upsertRead(w: SavedWork, entryId: string, read: ReadWork): SavedWork {
  const site = w.sites[entryId] ?? emptySite(entryId);
  const i = site.reads.findIndex((r) => r.sha256 === read.sha256);
  const reads = i < 0 ? [...site.reads, read] : site.reads.map((r, k) => (k === i ? read : r));
  return { ...w, sites: { ...w.sites, [entryId]: { ...site, reads } } };
}

/** Record a site's location state; `explanation` undefined keeps the stored one. */
export function setSiteLocation(w: SavedWork, entryId: string, location: LocationState, explanation?: string | null): SavedWork {
  const site = w.sites[entryId] ?? emptySite(entryId);
  return {
    ...w,
    sites: { ...w.sites, [entryId]: { ...site, location, locationExplanation: explanation === undefined ? site.locationExplanation : explanation } },
  };
}

/** Record the student's text for one guided question at a site (answers stay editable; "" clears). `updatedAt` is
 *  the time of the edit (ISO 8601; the UI passes the current time, which keeps this module free of clocks). */
export function setSiteAnswer(w: SavedWork, entryId: string, questionId: string, text: string, updatedAt: string): SavedWork {
  const site = w.sites[entryId] ?? emptySite(entryId);
  return { ...w, sites: { ...w.sites, [entryId]: { ...site, answers: { ...site.answers, [questionId]: { text, updatedAt } } } } };
}

/** A site's answers as question id → text. */
export function answerTexts(site: SiteWork | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(site?.answers ?? {}).map(([id, a]) => [id, a.text]));
}

/** Per question, the newer edit wins (by updatedAt); a tie keeps mine. */
function mergeAnswers(stored: Record<string, AnswerWork>, mine: Record<string, AnswerWork>): Record<string, AnswerWork> {
  const out = { ...stored };
  for (const [id, a] of Object.entries(mine)) {
    const o = out[id];
    if (!o || Date.parse(a.updatedAt) >= Date.parse(o.updatedAt)) out[id] = a;
  }
  return out;
}

export function removeSiteWork(w: SavedWork, entryId: string): SavedWork {
  const sites = { ...w.sites };
  delete sites[entryId];
  return { ...w, sites };
}

/** The key App uses for one interpretation per site + read. */
export const interpretationKey = (entryId: string, sha256: string): string => `${entryId}|${sha256}`;

export function restoredInterpretations(w: SavedWork): Map<string, InterpretationState> {
  const m = new Map<string, InterpretationState>();
  for (const site of Object.values(w.sites)) for (const r of site.reads) m.set(interpretationKey(site.entryId, r.sha256), r.interpretation);
  return m;
}

/** At least one read of the site has a finished footprint interpretation (the genome step is open). */
export function siteFootprintComplete(site: SiteWork | undefined): boolean {
  return site?.reads.some((r) => r.interpretation.phase === "complete") ?? false;
}

// ---- Frozen evidence ------------------------------------------------------------------------------------------

/** What the footprint call was made on. Frozen at the reveal: later changes show in the app, not in the report. */
export type ReadEvidence = Pick<ReadWork, "trim" | "settings" | "alignmentExcerpt" | "orientation" | "orientationChosenBy">;

const isRevealed = (phase: string) => phase === "revealed" || phase === "complete";

export function evidenceOf(r: ReadEvidence): ReadEvidence {
  return { trim: { ...r.trim }, settings: r.settings, alignmentExcerpt: r.alignmentExcerpt, orientation: r.orientation, orientationChosenBy: r.orientationChosenBy };
}

/** What the report's chromatogram picture is drawn on: trim (shaded region), orientation, and the highlighted junction. */
export interface SnapshotBasis {
  trim: { start: number; end: number };
  orientation: Orientation | null;
  highlight?: { start: number; end: number };
}

/**
 * The basis for a read's report snapshot: the evidence frozen at the reveal once the call is revealed (so the picture
 * matches the trim printed in the report), the live state before that. A frozen entry without a highlight keeps the
 * live highlight (e.g. after a reload, when the reveal-time analysis is gone).
 */
export function snapshotBasis(phase: string, live: SnapshotBasis, frozen: SnapshotBasis | undefined): SnapshotBasis & { frozen: boolean } {
  const useFrozen = frozen !== undefined && isRevealed(phase);
  const src = useFrozen ? frozen : live;
  const highlight = useFrozen ? (frozen.highlight ?? live.highlight) : live.highlight;
  return { trim: { ...src.trim }, orientation: src.orientation, ...(highlight ? { highlight: { ...highlight } } : {}), frozen: useFrozen };
}

/** The read with its evidence replaced by the frozen evidence once its interpretation has been revealed. */
export function withFrozenEvidence(read: ReadWork, frozen: ReadEvidence | undefined): ReadWork {
  return frozen && isRevealed(read.interpretation.phase) ? { ...read, ...evidenceOf(frozen) } : read;
}

/** Frozen evidence of every revealed read in saved work (key: interpretationKey). */
export function frozenEvidence(w: SavedWork): Map<string, ReadEvidence> {
  const m = new Map<string, ReadEvidence>();
  for (const site of Object.values(w.sites))
    for (const r of site.reads) if (isRevealed(r.interpretation.phase)) m.set(interpretationKey(site.entryId, r.sha256), evidenceOf(r));
  return m;
}

// ---- Merging (two tabs) ---------------------------------------------------------------------------------------

const PHASE_RANK = { evidence: 0, submitted: 1, revealed: 2, complete: 3 } as const;
type Progress = { phase: keyof typeof PHASE_RANK; log: unknown[] };

/** True when `a` is further along than `b`: later phase, or the same phase with more recorded actions. Ties → false. */
export function isFurther(a: Progress, b: Progress): boolean {
  const d = PHASE_RANK[a.phase] - PHASE_RANK[b.phase];
  return d !== 0 ? d > 0 : a.log.length > b.log.length;
}

/**
 * Merge work saved by another tab (`stored`) with this tab's (`mine`). Per read (SHA-256) and per site location the
 * further state wins (see isFurther; ties keep mine), with its whole record, so a revealed or finished answer is never
 * downgraded by a tab that was still before the reveal. Sites and reads only one side has are kept. Student,
 * last site and read order come from mine. Advisory only: this is client-side data the student controls.
 */
export function mergeWork(stored: SavedWork, mine: SavedWork): SavedWork {
  const sites: Record<string, SiteWork> = { ...stored.sites };
  for (const [id, m] of Object.entries(mine.sites)) {
    const o = stored.sites[id];
    if (!o) {
      sites[id] = m;
      continue;
    }
    const reads = m.reads.map((r) => {
      const other = o.reads.find((x) => x.sha256 === r.sha256);
      return other && isFurther(other.interpretation, r.interpretation) ? other : r;
    });
    for (const r of o.reads) if (!reads.some((x) => x.sha256 === r.sha256)) reads.push(r);
    const theirs = isFurther(o.location, m.location);
    sites[id] = {
      entryId: id,
      reads,
      location: theirs ? o.location : m.location,
      locationExplanation: theirs ? o.locationExplanation : m.locationExplanation,
      // Answers are free text edited at any time: keep both tabs' questions; per question, the newest edit.
      answers: mergeAnswers(o.answers, m.answers),
    };
  }
  return { version: WORK_VERSION, student: mine.student, lastEntryId: mine.lastEntryId ?? stored.lastEntryId, sites };
}

// ---- Versioning ---------------------------------------------------------------------------------------------

export type Migration = (old: unknown) => unknown;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Version 1 → 2: every site gains an empty `answers` record; nothing else changes. Damaged shapes pass through
 *  untouched for the schema to reject. */
export function migrateV1toV2(old: unknown): unknown {
  if (!isRecord(old)) return old;
  const sites = isRecord(old.sites)
    ? Object.fromEntries(Object.entries(old.sites).map(([k, v]) => [k, isRecord(v) && !("answers" in v) ? { ...v, answers: {} } : v]))
    : old.sites;
  return { ...old, version: 2, sites };
}

/** MIGRATIONS[v] turns a version-v payload into version v + 1. */
export const MIGRATIONS: Readonly<Record<number, Migration>> = { 1: migrateV1toV2 };

export type MigrateResult = { ok: true; value: unknown; migrated: boolean } | { ok: false; reason: "corrupt" | "unsupported" };

export function migrateWork(raw: unknown, migrations: Readonly<Record<number, Migration>> = MIGRATIONS): MigrateResult {
  const version = (raw as { version?: unknown } | null)?.version;
  if (typeof raw !== "object" || raw === null || typeof version !== "number" || !Number.isInteger(version)) return { ok: false, reason: "corrupt" };
  if (version > WORK_VERSION) return { ok: false, reason: "unsupported" };
  let value: unknown = raw;
  for (let v = version; v < WORK_VERSION; v++) {
    const step = migrations[v];
    if (!step) return { ok: false, reason: "corrupt" };
    value = step(value);
  }
  return { ok: true, value, migrated: version !== WORK_VERSION };
}

export type LoadStatus = "empty" | "ok" | "migrated" | "corrupt" | "unsupported" | "unavailable";

export function serialiseWork(w: SavedWork): string {
  return JSON.stringify(w);
}

export function deserialiseWork(text: string | null, migrations?: Readonly<Record<number, Migration>>): { work: SavedWork; status: LoadStatus } {
  if (text === null || text === "") return { work: emptyWork(), status: "empty" };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { work: emptyWork(), status: "corrupt" };
  }
  const m = migrateWork(raw, migrations);
  if (!m.ok) return { work: emptyWork(), status: m.reason };
  const parsed = SavedWorkSchema.safeParse(m.value);
  if (!parsed.success) return { work: emptyWork(), status: "corrupt" };
  return { work: parsed.data as SavedWork, status: m.migrated ? "migrated" : "ok" };
}

// ---- Storage adapter ------------------------------------------------------------------------------------------

/** The subset of the Web Storage API used here (tests pass a fake). */
export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** window.localStorage, or null when it cannot be reached (blocked, sandboxed, not a browser). */
export function browserStorage(): StorageAdapter | null {
  try {
    return (globalThis as { localStorage?: StorageAdapter }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadWork(storage: StorageAdapter | null): { work: SavedWork; status: LoadStatus } {
  if (!storage) return { work: emptyWork(), status: "unavailable" };
  let text: string | null;
  try {
    text = storage.getItem(STORAGE_KEY);
  } catch {
    return { work: emptyWork(), status: "unavailable" };
  }
  const r = deserialiseWork(text);
  if (r.status === "corrupt" && text !== null) {
    try {
      storage.setItem(BACKUP_KEY, text);
    } catch {
      // Nothing more we can do; the app still works without the backup.
    }
  }
  return r;
}

/** False when the work could not be saved (storage missing, blocked or full). */
export function saveWork(storage: StorageAdapter | null, w: SavedWork): boolean {
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, serialiseWork(w));
    return true;
  } catch {
    return false;
  }
}

export function clearWork(storage: StorageAdapter | null): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(STORAGE_KEY);
    storage.removeItem(BACKUP_KEY);
    return true;
  } catch {
    return false;
  }
}


export type SaveResult = { status: "saved" | "failed" | "blocked"; work: SavedWork };

/**
 * Save after merging with what is in storage now (another tab may have saved since). Damaged data is replaced;
 * work from a newer app version is never overwritten ("blocked"); write errors (blocked storage, quota) → "failed".
 * `work` is what was (or would have been) written.
 */
export function saveWorkMerged(storage: StorageAdapter | null, w: SavedWork): SaveResult {
  if (!storage) return { status: "failed", work: w };
  let text: string | null;
  try {
    text = storage.getItem(STORAGE_KEY);
  } catch {
    return { status: "failed", work: w };
  }
  const current = deserialiseWork(text);
  if (current.status === "unsupported") return { status: "blocked", work: w };
  const merged = current.status === "ok" || current.status === "migrated" ? mergeWork(current.work, w) : w;
  return { status: saveWork(storage, merged) ? "saved" : "failed", work: merged };
}

/** The notice shown when work is not being saved (null when saving works). A later save problem overrides. */
export function storageWarning(initial: LoadStatus, problem: "failed" | "blocked" | null): string | null {
  if (problem === "blocked" || (problem === null && initial === "unsupported"))
    return "Your saved work was made by a newer version of the app. Reload the page to update; until then your work here is not saved.";
  if (problem === "failed" || initial === "unavailable")
    return "This browser is not letting the app save your work (for example a private window, or storage is full or blocked). Your answers will be lost when you close the page, so download your report first.";
  if (initial === "corrupt")
    return "Your saved work in this browser could not be read (it may be damaged), so the app started afresh. A copy of the old data was kept in the browser.";
  return null;
}
