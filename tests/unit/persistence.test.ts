import { describe, expect, it } from "vitest";
import { initialInterpretation, interpretationReducer } from "@/core/interpretation";
import { locationWorkflow } from "@/core/locationAnswer";
import { DEFAULT_SETTINGS } from "@/core/settings";
import {
  BACKUP_KEY,
  clearWork,
  deserialiseWork,
  emptyWork,
  frozenEvidence,
  mergeWork,
  saveWorkMerged,
  storageWarning,
  withFrozenEvidence,
  interpretationKey,
  loadWork,
  migrateWork,
  MIGRATIONS,
  setSiteAnswer,
  answerTexts,
  removeSiteWork,
  restoredInterpretations,
  saveWork,
  serialiseWork,
  setSiteLocation,
  siteFootprintComplete,
  snapshotBasis,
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
    const r = migrateWork(v0, { ...MIGRATIONS, 0: (old) => ({ version: 1, student: { name: String((old as { name: string }).name), section: "" }, lastEntryId: null, sites: {} }) });
    expect(r).toEqual({ ok: true, value: { ...emptyWork(), student: { name: "Ada", section: "" } }, migrated: true });
    const back = deserialiseWork(JSON.stringify(v0), { ...MIGRATIONS, 0: () => ({ version: 1, student: { name: "", section: "" }, lastEntryId: null, sites: {} }) });
    expect(back.status).toBe("migrated");
  });

  it("rejects versions with no migration path", () => {
    expect(migrateWork({ version: 0 }).ok).toBe(false);
    expect(migrateWork({ nope: 1 }).ok).toBe(false);
    expect(deserialiseWork(JSON.stringify({ version: -3 })).status).toBe("corrupt");
  });
});

const TEXT2 = "The second tab saw a clean junction with nothing extra.";
const evidenceInterp = initialInterpretation();
const revealedInterp = () => read().interpretation;
const completeInterp = () => interpretationReducer(read().interpretation, { type: "complete" });

describe("frozen evidence (the report keeps what the call was made on)", () => {
  it("after the reveal, later trim/settings/orientation/excerpt changes do not alter the saved evidence", () => {
    const atReveal = read();
    const frozen = frozenEvidence(upsertRead(emptyWork(), ENTRY, atReveal)).get(interpretationKey(ENTRY, SHA))!;
    expect(frozen).toEqual({ trim: atReveal.trim, settings: atReveal.settings, alignmentExcerpt: atReveal.alignmentExcerpt, orientation: "reverse", orientationChosenBy: "app" });
    const later = read({ trim: { start: 40, end: 500 }, settings: { ...DEFAULT_SETTINGS, minJunctionQ: 30 }, orientation: "forward", orientationChosenBy: "student", alignmentExcerpt: "changed", toolLog: [{ n: 1, tool: "trim", detail: "kept bases 41–500" }] });
    const kept = withFrozenEvidence(later, frozen);
    expect(kept).toEqual({ ...later, ...frozen }); // the troubleshooting log and interpretation stay live
    expect(kept.toolLog).toEqual(later.toolLog);
  });

  it("before the reveal the live evidence is used; reads not yet revealed have no frozen evidence", () => {
    const before = read({ interpretation: evidenceInterp });
    expect(withFrozenEvidence(before, { trim: { start: 0, end: 1 }, settings: DEFAULT_SETTINGS, alignmentExcerpt: null, orientation: null, orientationChosenBy: "app" })).toEqual(before);
    expect(withFrozenEvidence(before, undefined)).toEqual(before);
    expect(frozenEvidence(upsertRead(emptyWork(), ENTRY, before)).size).toBe(0);
  });
});

describe("snapshotBasis (the report's chromatogram is drawn on the evidence the call was made on)", () => {
  const live = { trim: { start: 40, end: 500 }, orientation: "forward" as const, highlight: { start: 90, end: 99 } };
  const frozen = { trim: { start: 15, end: 670 }, orientation: "reverse" as const, highlight: { start: 100, end: 110 } };

  it("revealed or complete reads use the frozen trim, orientation and highlight, not the live ones", () => {
    for (const phase of ["revealed", "complete"] as const) expect(snapshotBasis(phase, live, frozen)).toEqual({ ...frozen, frozen: true });
  });

  it("reads not yet revealed use the live trim, orientation and highlight", () => {
    for (const phase of ["evidence", "submitted"] as const) expect(snapshotBasis(phase, live, frozen)).toEqual({ ...live, frozen: false });
  });

  it("a revealed read with no frozen evidence in memory falls back to live; a missing frozen highlight keeps the live one", () => {
    expect(snapshotBasis("revealed", live, undefined)).toEqual({ ...live, frozen: false });
    expect(snapshotBasis("revealed", live, { trim: frozen.trim, orientation: frozen.orientation })).toEqual({ ...frozen, highlight: live.highlight, frozen: true });
  });

  it("does not alias the caller's trim objects", () => {
    expect(snapshotBasis("revealed", live, frozen).trim).not.toBe(frozen.trim);
  });
});

describe("mergeWork (two tabs: furthest phase wins, revealed/complete never downgraded)", () => {
  const loc = (phase: "evidence" | "revealed") => {
    if (phase === "evidence") return locationWorkflow.initial();
    const s = locationWorkflow.reducer(locationWorkflow.initial(), { type: "submit", answer: { category: "intron", geneId: "G1" }, justification: TEXT });
    return locationWorkflow.reducer(s, { type: "reveal", app: { category: "intron", geneId: "G1", geneIds: ["G1"], transcriptId: null, distanceBp: null, nearer: null } });
  };

  it("a pre-reveal tab cannot overwrite a revealed read or location", () => {
    const stored = setSiteLocation(upsertRead(emptyWork(), ENTRY, read({ interpretation: revealedInterp() })), ENTRY, loc("revealed"), "Explained.");
    const mine = setSiteLocation(upsertRead(emptyWork(), ENTRY, read({ interpretation: evidenceInterp, trim: { start: 1, end: 2 } })), ENTRY, loc("evidence"), null);
    const m = mergeWork(stored, mine);
    expect(m.sites[ENTRY]!.reads[0]!.interpretation.phase).toBe("revealed");
    expect(m.sites[ENTRY]!.reads[0]!.trim).toEqual(read().trim); // the whole winning record
    expect(m.sites[ENTRY]!.location.phase).toBe("revealed");
    expect(m.sites[ENTRY]!.locationExplanation).toBe("Explained.");
  });

  it("the further tab wins either way; equal phases keep the record with more actions, then mine", () => {
    const stored = upsertRead(emptyWork(), ENTRY, read({ interpretation: revealedInterp() }));
    const mine = upsertRead(emptyWork(), ENTRY, read({ interpretation: completeInterp() }));
    expect(mergeWork(stored, mine).sites[ENTRY]!.reads[0]!.interpretation.phase).toBe("complete");
    expect(mergeWork(mine, stored).sites[ENTRY]!.reads[0]!.interpretation.phase).toBe("complete");
    const resumed = { ...revealedInterp(), log: [...revealedInterp().log, { step: 3, action: "resume" as const }] };
    expect(mergeWork(upsertRead(emptyWork(), ENTRY, read({ interpretation: resumed })), stored).sites[ENTRY]!.reads[0]!.interpretation.log).toHaveLength(3);
    const a = read({ toolLog: [] }), b = read({ toolLog: [{ n: 1, tool: "x", detail: "mine" }] });
    expect(mergeWork(upsertRead(emptyWork(), ENTRY, a), upsertRead(emptyWork(), ENTRY, b)).sites[ENTRY]!.reads[0]!.toolLog).toEqual(b.toolLog);
  });

  it("keeps sites and reads only one tab has; mine's student, last site and read order first", () => {
    const other = read({ sha256: "b".repeat(64), fileName: "other.ab1", interpretation: interpretationReducer(initialInterpretation(), { type: "submit", call: "inconclusive", justification: TEXT2 }) });
    const stored = { ...upsertRead(upsertRead(emptyWork(), "site-B", read()), ENTRY, other), student: { name: "Old", section: "" }, lastEntryId: "site-B" };
    const mine = { ...upsertRead(emptyWork(), ENTRY, read()), student: { name: "Ada", section: "L1" }, lastEntryId: ENTRY };
    const m = mergeWork(stored, mine);
    expect(Object.keys(m.sites).sort()).toEqual([ENTRY, "site-B"].sort());
    expect(m.sites[ENTRY]!.reads.map((r) => r.fileName)).toEqual(["B_138_R.ab1", "other.ab1"]);
    expect(m.student).toEqual({ name: "Ada", section: "L1" });
    expect(m.lastEntryId).toBe(ENTRY);
  });
});

describe("saveWorkMerged", () => {
  it("re-reads storage and merges before writing", () => {
    const s = fakeStorage();
    saveWork(s, upsertRead(emptyWork(), ENTRY, read({ interpretation: completeInterp() })));
    const r = saveWorkMerged(s, upsertRead(emptyWork(), ENTRY, read({ interpretation: evidenceInterp })));
    expect(r.status).toBe("saved");
    expect(loadWork(s).work.sites[ENTRY]!.reads[0]!.interpretation.phase).toBe("complete");
    expect(r.work.sites[ENTRY]!.reads[0]!.interpretation.phase).toBe("complete");
  });

  it("writes over damaged data, refuses to overwrite a newer version (blocked), reports quota errors (failed)", () => {
    const damaged = fakeStorage({ [STORAGE_KEY]: "{oops" });
    expect(saveWorkMerged(damaged, upsertRead(emptyWork(), ENTRY, read())).status).toBe("saved");
    const future = JSON.stringify({ version: WORK_VERSION + 1 });
    const newer = fakeStorage({ [STORAGE_KEY]: future });
    expect(saveWorkMerged(newer, emptyWork()).status).toBe("blocked");
    expect(newer.data.get(STORAGE_KEY)).toBe(future);
    // Storage that fills up mid-session: reads work, writes throw.
    const full = fakeStorage();
    full.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    expect(saveWorkMerged(full, upsertRead(emptyWork(), ENTRY, read())).status).toBe("failed");
    expect(saveWorkMerged(null, emptyWork()).status).toBe("failed");
    expect(saveWorkMerged(throwing, emptyWork()).status).toBe("failed");
  });
});

describe("storageWarning (the notice shown to the student)", () => {
  it("is null when saving works and explains each failure", () => {
    expect(storageWarning("ok", null)).toBeNull();
    expect(storageWarning("empty", null)).toBeNull();
    expect(storageWarning("unsupported", null)).toMatch(/newer version/);
    expect(storageWarning("ok", "blocked")).toMatch(/newer version/);
    expect(storageWarning("unavailable", null)).toMatch(/not letting the app save/);
    expect(storageWarning("ok", "failed")).toMatch(/not letting the app save/); // quota error mid-session
    expect(storageWarning("corrupt", null)).toMatch(/could not be read/);
    expect(storageWarning("corrupt", "failed")).toMatch(/not letting the app save/);
  });
});

describe("guided-question answers (version 2)", () => {
  const T0 = "2026-12-15T10:00:00.000Z";
  const T1 = "2026-12-15T10:00:01.000Z";
  const T2 = "2026-12-15T10:00:02.000Z";

  it("stores answers per site with the time of the edit, creating the site record when needed, and round-trips them", () => {
    let w = setSiteAnswer(emptyWork(), ENTRY, "B3-quality", TEXT, T0);
    w = setSiteAnswer(w, ENTRY, "A-what.abif", "It reads the file.", T1);
    w = setSiteAnswer(w, "other", "B3-quality", TEXT2, T1);
    expect(w.sites[ENTRY]!.answers).toEqual({ "B3-quality": { text: TEXT, updatedAt: T0 }, "A-what.abif": { text: "It reads the file.", updatedAt: T1 } });
    expect(answerTexts(w.sites[ENTRY])).toEqual({ "B3-quality": TEXT, "A-what.abif": "It reads the file." });
    expect(answerTexts(undefined)).toEqual({});
    expect(w.sites[ENTRY]!.reads).toEqual([]);
    // Reads and locations added later keep the answers.
    w = upsertRead(w, ENTRY, read());
    w = setSiteLocation(w, ENTRY, locationWorkflow.initial(), null);
    expect(w.sites[ENTRY]!.answers["B3-quality"]!.text).toBe(TEXT);
    expect(deserialiseWork(serialiseWork(w))).toEqual({ work: w, status: "ok" });
    expect(WORK_VERSION).toBe(2);
    expect(JSON.parse(serialiseWork(w)).version).toBe(2);
  });

  it("answers stay editable (overwriting, including clearing)", () => {
    let w = setSiteAnswer(emptyWork(), ENTRY, "B3-quality", TEXT, T0);
    w = setSiteAnswer(w, ENTRY, "B3-quality", "", T1);
    expect(w.sites[ENTRY]!.answers["B3-quality"]).toEqual({ text: "", updatedAt: T1 });
  });

  it("rejects malformed answers in storage (bad id, non-string, too long, bad time)", () => {
    const base = JSON.parse(serialiseWork(setSiteAnswer(emptyWork(), ENTRY, "B3-quality", TEXT, T0)));
    for (const bad of [
      { "<script>": { text: "x", updatedAt: T0 } },
      { "B3-quality": { text: 5, updatedAt: T0 } },
      { "B3-quality": { text: "x".repeat(20_001), updatedAt: T0 } },
      { "B3-quality": { text: "x", updatedAt: "yesterday" } },
      { "B3-quality": "plain text" },
    ]) {
      base.sites[ENTRY].answers = bad;
      expect(deserialiseWork(JSON.stringify(base)).status).toBe("corrupt");
    }
  });

  it("migrates version-1 work without losing anything: every site gains empty answers", () => {
    let v2 = upsertRead(emptyWork(), ENTRY, read());
    const loc = locationWorkflow.reducer(locationWorkflow.initial(), { type: "submit", answer: { category: "intron", geneId: "LOC_Os05g01" }, justification: TEXT });
    v2 = setSiteLocation(v2, ENTRY, loc, "an explanation");
    v2 = upsertRead(v2, "other", read({ fileName: "x.ab1" }));
    v2 = { ...v2, student: { name: "Ada", section: "Lab 2" }, lastEntryId: ENTRY };
    // The same work as the previous app version stored it (no answers field, version 1).
    const v1 = JSON.parse(serialiseWork(v2));
    v1.version = 1;
    for (const site of Object.values(v1.sites) as Record<string, unknown>[]) delete site.answers;
    const s = fakeStorage({ [STORAGE_KEY]: JSON.stringify(v1) });
    const r = loadWork(s);
    expect(r.status).toBe("migrated");
    expect(r.work).toEqual(v2);
    expect(Object.values(r.work.sites).every((x) => JSON.stringify(x.answers) === "{}")).toBe(true);
    // The next save writes version 2 under the same key (the stored v1 data is merged, not dropped).
    const saved = saveWorkMerged(s, setSiteAnswer(r.work, ENTRY, "B3-quality", TEXT, T0));
    expect(saved.status).toBe("saved");
    const now = JSON.parse(s.data.get(STORAGE_KEY)!);
    expect(now.version).toBe(2);
    expect(now.sites[ENTRY].answers["B3-quality"].text).toBe(TEXT);
    expect(now.sites[ENTRY].reads).toHaveLength(1);
    expect(now.sites.other.reads[0].fileName).toBe("x.ab1");
  });

  it("the v1 migration leaves damaged payloads to the schema (no crash)", () => {
    expect(deserialiseWork(JSON.stringify({ version: 1, sites: { x: { reads: "nope" } } })).status).toBe("corrupt");
    expect(deserialiseWork(JSON.stringify({ version: 1, sites: null })).status).toBe("corrupt");
    expect(deserialiseWork(JSON.stringify({ version: 1, sites: { x: null } })).status).toBe("corrupt");
  });

  it("mergeWork keeps both tabs' questions and, per question, the newest edit (a tie keeps mine)", () => {
    let stored = setSiteAnswer(emptyWork(), ENTRY, "B3-quality", TEXT2, T2);
    stored = setSiteAnswer(stored, ENTRY, "B3-trim", TEXT2, T0);
    let mine = setSiteAnswer(emptyWork(), ENTRY, "B3-quality", TEXT, T1);
    mine = setSiteAnswer(mine, ENTRY, "B3-trim", TEXT, T1);
    mine = setSiteAnswer(mine, ENTRY, "B4-junction", TEXT, T0);
    expect(answerTexts(mergeWork(stored, mine).sites[ENTRY])).toEqual({ "B3-quality": TEXT2, "B3-trim": TEXT, "B4-junction": TEXT });
    const tie = mergeWork(setSiteAnswer(emptyWork(), ENTRY, "B3-quality", TEXT2, T1), setSiteAnswer(emptyWork(), ENTRY, "B3-quality", TEXT, T1));
    expect(answerTexts(tie.sites[ENTRY])).toEqual({ "B3-quality": TEXT });
  });

  it("two tabs: a stale tab's save never overwrites a newer answer, and the other tab picks up the newer one", () => {
    const s = fakeStorage();
    // Both tabs start from the same saved answer.
    const start = setSiteAnswer(emptyWork(), ENTRY, "B3-quality", "First draft of my answer here.", T0);
    expect(saveWorkMerged(s, start).status).toBe("saved");
    let tabA = loadWork(s).work;
    let tabB = loadWork(s).work;
    // Tab A edits the answer; tab B (stale) edits a different question afterwards and saves its whole work.
    tabA = setSiteAnswer(tabA, ENTRY, "B3-quality", TEXT, T1);
    saveWorkMerged(s, tabA);
    tabB = setSiteAnswer(tabB, ENTRY, "B3-trim", TEXT2, T2);
    const r = saveWorkMerged(s, tabB);
    expect(answerTexts(loadWork(s).work.sites[ENTRY])).toEqual({ "B3-quality": TEXT, "B3-trim": TEXT2 });
    expect(answerTexts(r.work.sites[ENTRY])).toEqual({ "B3-quality": TEXT, "B3-trim": TEXT2 });
    // Tab A's storage listener merges what is stored into its own work: it now shows tab B's answer too.
    tabA = mergeWork(loadWork(s).work, tabA);
    expect(answerTexts(tabA.sites[ENTRY])).toEqual({ "B3-quality": TEXT, "B3-trim": TEXT2 });
  });
});
