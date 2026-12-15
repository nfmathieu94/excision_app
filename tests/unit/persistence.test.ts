import { describe, expect, it } from "vitest";
import { initialInterpretation, interpretationReducer } from "@/core/interpretation";
import { locationWorkflow } from "@/core/locationAnswer";
import { DEFAULT_SETTINGS } from "@/core/settings";
import {
  BACKUP_KEY,
  clearWork,
  deserialiseWork,
  emptyWork,
  interpretationKey,
  loadWork,
  migrateWork,
  removeSiteWork,
  restoredInterpretations,
  saveWork,
  serialiseWork,
  setSiteLocation,
  siteFootprintComplete,
  STORAGE_KEY,
  upsertRead,
  WORK_VERSION,
  type ReadWork,
  type StorageAdapter,
} from "@/core/persistence";

const ENTRY = "Pop3|B_138|Chr5:15213006-15213008";
const SHA = "a".repeat(64);
const TEXT = "The read joins the two flanks with nothing extra.";

function fakeStorage(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  const s: StorageAdapter & { data: Map<string, string> } = {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
  return s;
}
const throwing: StorageAdapter = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

function read(over: Partial<ReadWork> = {}): ReadWork {
  const submitted = interpretationReducer(initialInterpretation(), { type: "submit", call: "precise_excision", justification: TEXT });
  return {
    sha256: SHA,
    fileName: "B_138_R.ab1",
    sampleName: "B_138_R",
    bases: 700,
    demoId: null,
    orientation: "reverse",
    orientationChosenBy: "app",
    trim: { start: 20, end: 650 },
    settings: DEFAULT_SETTINGS,
    toolLog: [{ n: 1, tool: "trim", detail: "kept bases 21–650" }],
    alignmentExcerpt: "Expected  ACGT\n          ||||\nYour read ACGT",
    interpretation: interpretationReducer(submitted, { type: "reveal", automatic: { call: "precise_excision", tentativeCall: "precise_excision", reasons: [], signature: "Perfect", notes: [] } }),
    ...over,
  };
}

describe("work persistence", () => {
  it("round-trips per-site work (reads, interpretations, location, student)", () => {
    let w = upsertRead(emptyWork(), ENTRY, read());
    const loc = locationWorkflow.reducer(locationWorkflow.initial(), { type: "submit", answer: { category: "intron", geneId: "LOC_Os05g01" }, justification: TEXT });
    w = setSiteLocation(w, ENTRY, loc, null);
    w = { ...w, student: { name: "Ada", section: "Lab 2" }, lastEntryId: ENTRY };
    const back = deserialiseWork(serialiseWork(w));
    expect(back.status).toBe("ok");
    expect(back.work).toEqual(w);
    expect(JSON.parse(serialiseWork(w)).version).toBe(WORK_VERSION);
  });

  it("never stores trace contents: only the listed metadata fields", () => {
    const w = upsertRead(emptyWork(), ENTRY, read());
    const stored = JSON.parse(serialiseWork(w));
    expect(Object.keys(stored.sites[ENTRY].reads[0]).sort()).toEqual(
      ["alignmentExcerpt", "bases", "demoId", "fileName", "interpretation", "orientation", "orientationChosenBy", "sampleName", "settings", "sha256", "toolLog", "trim"].sort(),
    );
    expect(serialiseWork(w)).not.toMatch(/channels|quals|peaks|data:image/);
  });

  it("upsertRead replaces the same read (by SHA-256) and appends a new one in order", () => {
    let w = upsertRead(emptyWork(), ENTRY, read());
    w = upsertRead(w, ENTRY, read({ trim: { start: 1, end: 600 } }));
    expect(w.sites[ENTRY]!.reads).toHaveLength(1);
    expect(w.sites[ENTRY]!.reads[0]!.trim).toEqual({ start: 1, end: 600 });
    w = upsertRead(w, ENTRY, read({ sha256: "b".repeat(64), fileName: "B_138_F.ab1" }));
    expect(w.sites[ENTRY]!.reads.map((r) => r.fileName)).toEqual(["B_138_R.ab1", "B_138_F.ab1"]);
  });

  it("restores interpretations keyed by site + read, and knows when a site's footprint is complete", () => {
    const done = interpretationReducer(read().interpretation, { type: "complete" });
    const w = upsertRead(emptyWork(), ENTRY, read({ interpretation: done }));
    const m = restoredInterpretations(w);
    expect(m.get(interpretationKey(ENTRY, SHA))?.phase).toBe("complete");
    expect(siteFootprintComplete(w.sites[ENTRY])).toBe(true);
    expect(siteFootprintComplete(upsertRead(emptyWork(), ENTRY, read()).sites[ENTRY])).toBe(false);
    expect(siteFootprintComplete(undefined)).toBe(false);
  });

  it("removeSiteWork drops one site only", () => {
    let w = upsertRead(emptyWork(), ENTRY, read());
    w = upsertRead(w, "other", read());
    expect(Object.keys(removeSiteWork(w, ENTRY).sites)).toEqual(["other"]);
  });
});

describe("storage adapter", () => {
  it("save → load → clear with a fake storage", () => {
    const s = fakeStorage();
    expect(loadWork(s)).toEqual({ work: emptyWork(), status: "empty" });
    const w = upsertRead(emptyWork(), ENTRY, read());
    expect(saveWork(s, w)).toBe(true);
    expect(s.data.has(STORAGE_KEY)).toBe(true);
    expect(STORAGE_KEY).toMatch(/v1$/);
    expect(loadWork(s)).toEqual({ work: w, status: "ok" });
    expect(clearWork(s)).toBe(true);
    expect(s.data.has(STORAGE_KEY)).toBe(false);
    expect(loadWork(s).status).toBe("empty");
  });

  it("keeps working when storage throws or is missing", () => {
    expect(loadWork(throwing)).toEqual({ work: emptyWork(), status: "unavailable" });
    expect(saveWork(throwing, emptyWork())).toBe(false);
    expect(clearWork(throwing)).toBe(false);
    expect(loadWork(null)).toEqual({ work: emptyWork(), status: "unavailable" });
    expect(saveWork(null, emptyWork())).toBe(false);
  });

  it("corrupted JSON or a bad shape loads as empty and keeps a backup copy", () => {
    for (const bad of ["{not json", JSON.stringify({ version: 1, sites: { x: { reads: "nope" } } })]) {
      const s = fakeStorage({ [STORAGE_KEY]: bad });
      const r = loadWork(s);
      expect(r).toEqual({ work: emptyWork(), status: "corrupt" });
      expect(s.data.get(BACKUP_KEY)).toBe(bad);
    }
  });

  it("refuses work saved by a newer version (not overwritten by load)", () => {
    const future = JSON.stringify({ version: WORK_VERSION + 1, anything: true });
    const s = fakeStorage({ [STORAGE_KEY]: future });
    expect(loadWork(s).status).toBe("unsupported");
    expect(s.data.get(STORAGE_KEY)).toBe(future);
  });
});

describe("migration stub", () => {
  it("passes current-version data through unchanged", () => {
    const raw = JSON.parse(serialiseWork(emptyWork()));
    expect(migrateWork(raw)).toEqual({ ok: true, value: raw, migrated: false });
  });

  it("applies registered migrations step by step up to the current version", () => {
    const v0 = { version: 0, name: "Ada" };
    const r = migrateWork(v0, { 0: (old) => ({ ...emptyWork(), student: { name: String((old as { name: string }).name), section: "" } }) });
    expect(r).toEqual({ ok: true, value: { ...emptyWork(), student: { name: "Ada", section: "" } }, migrated: true });
    const back = deserialiseWork(JSON.stringify(v0), { 0: () => emptyWork() });
    expect(back.status).toBe("migrated");
  });

  it("rejects versions with no migration path", () => {
    expect(migrateWork({ version: 0 }).ok).toBe(false);
    expect(migrateWork({ nope: 1 }).ok).toBe(false);
    expect(deserialiseWork(JSON.stringify({ version: -3 })).status).toBe("corrupt");
  });
});
