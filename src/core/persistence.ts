// Per-site work saved in the student's own browser (localStorage), so answers and reports survive a reload.
// Pure, apart from `browserStorage()`, a thin adapter over window.localStorage. Every storage access is wrapped in
// try/catch: the app must work when storage is missing, full, blocked (private windows) or holds damaged data.
//
// What is stored (nothing leaves the browser): per site (entryId), every read analysed for it — file name, SHA-256,
// sample name, base count, demo id, orientation, trim, settings, troubleshooting log, the alignment excerpt text and
// the footprint interpretation state — plus the site's location answer state and the explanation shown at its
// reveal, the student's name/section (typed in the report view) and the last site picked. Never the trace itself
// (no channels, qualities or chromatogram images): to see a chromatogram again the student reopens the .ab1 file.
//
// Versioning: the key carries the major version (STORAGE_KEY) and the payload a `version` number. `migrateWork`
// upgrades older payloads step by step through MIGRATIONS (empty while only version 1 exists); newer payloads are
// refused without being overwritten on load.
import { z } from "zod";
import type { Orientation } from "./classify";
import type { InterpretationState } from "./interpretation";
import { LOCATION_CATEGORIES } from "./location";
import type { LocationState } from "./locationAnswer";
import { CALL_TYPES } from "./presentation";
import type { AnalysisSettings } from "./settings";

export const WORK_VERSION = 1;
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
}

export interface SavedWork {
  version: typeof WORK_VERSION;
  student: { name: string; section: string };
  lastEntryId: string | null;
  sites: Record<string, SiteWork>;
}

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

const emptySite = (entryId: string): SiteWork => ({ entryId, reads: [], location: { phase: "evidence", log: [] }, locationExplanation: null });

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

// ---- Versioning ---------------------------------------------------------------------------------------------

export type Migration = (old: unknown) => unknown;
/** MIGRATIONS[v] turns a version-v payload into version v + 1. None yet (version 1 is the first). */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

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

