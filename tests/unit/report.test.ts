import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";
import { classifyEntry, type CallResult, type CallType } from "@/core/classify";
import { initialInterpretation, interpretationReducer as reduce, type InterpretationState } from "@/core/interpretation";
import { locationWorkflow as W, type AppLocation, type LocationState } from "@/core/locationAnswer";
import { emptyWork, setSiteAnswer, setSiteLocation, upsertRead, type ReadWork, type SiteWork } from "@/core/persistence";
import {
  alignmentExcerpt,
  buildReport,
  footprintAgreement,
  locationAgreement,
  MAX_CHROMATOGRAM_DATA_URL_CHARS,
  MAX_REPORT_FILE_BYTES,
  nonDefaultSettings,
  parseReport,
  partitionReads,
  REPORT_SCHEMA_ID,
  reportFileName,
  ReportV1Schema,
  reportToJson,
  siteInfo,
  type ReportMeta,
} from "@/core/report";
import { DemosSchema, IndexSchema, LocusSchema, MpingSchema } from "@/core/schema";
import { DEFAULT_SETTINGS } from "@/core/settings";

const DATA = "public/data";
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
const index = IndexSchema.parse(readJson(join(DATA, "index.json")));
const mping = MpingSchema.parse(readJson(join(DATA, "mping.json"))).sequence;
const demos = DemosSchema.parse(readJson("public/demo/demos.json")).demos;

function analyseDemo(id: string) {
  const d = demos.find((x) => x.id === id)!;
  const entry = index.entries.find((e) => e.entryId === d.entryId)!;
  const locus = LocusSchema.parse(readJson(join(DATA, "loci", entry.locusFile)));
  const buf = readFileSync(join("public/demo", d.file));
  const trace = parseAbif(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, d.file);
  return { d, entry, locus, trace, result: classifyEntry({ trace, locus, entry, mping }) };
}

const TEXT = "The read runs cleanly across the junction with no extra bases.";
const SHA_F = "f".repeat(64);
const SHA_R = "e".repeat(64);
const PNG = "data:image/png;base64,iVBORw0KGgo=";

function interp(student: CallType, r: CallResult | null, finish = true): InterpretationState {
  let s = reduce(initialInterpretation(), { type: "submit", call: student, justification: TEXT });
  if (!r) return s;
  s = reduce(s, { type: "reveal", automatic: r });
  if (s.studentCall !== r.call) s = reduce(s, { type: "reconcile", text: "The app saw low quality that I missed at the site.", finalCall: r.call });
  return finish ? reduce(s, { type: "complete" }) : s;
}

function readWork(a: ReturnType<typeof analyseDemo>, sha: string, interpretation: InterpretationState, over: Partial<ReadWork> = {}): ReadWork {
  return {
    sha256: sha,
    fileName: a.d.file,
    sampleName: a.trace.sampleName,
    bases: a.trace.bases.length,
    demoId: a.d.id,
    orientation: a.result.best?.orientation ?? null,
    orientationChosenBy: "app",
    trim: a.result.trim,
    settings: DEFAULT_SETTINGS,
    toolLog: [],
    alignmentExcerpt: alignmentExcerpt(a.result, a.locus.chrom),
    interpretation,
    ...over,
  };
}

const app = (over: Partial<AppLocation> = {}): AppLocation => ({
  category: "1kb_upstream", geneId: "LOC_Os05g26000", geneIds: ["LOC_Os05g26000"], transcriptId: null, distanceBp: 420, nearer: null, ...over,
});
function locationDone(): LocationState {
  let s = W.reducer(W.initial(), { type: "submit", answer: { category: "intron", geneId: "LOC_Os05g26000" }, justification: TEXT });
  s = W.reducer(s, { type: "reveal", app: app() });
  s = W.reducer(s, { type: "reconcile", text: "The gene points left, so its start is on the right.", final: { category: "1kb_upstream", geneId: "LOC_Os05g26000" } });
  return W.reducer(s, { type: "complete" });
}

function meta(a: ReturnType<typeof analyseDemo>, over: Partial<ReportMeta> = {}): ReportMeta {
  return {
    generatedAt: "2026-12-15T10:00:00.000Z",
    appVersion: "abc1234",
    data: { assembly: "MSU7", dataVersion: "v1", manifestHashes: { "mping.fa": "1".repeat(64), "b.tsv": "2".repeat(64) } },
    student: { name: "Ada Lovelace", section: "Lab 3" },
    site: siteInfo(a.entry, a.locus),
    chromatograms: {},
    ...over,
  };
}

const site = (reads: ReadWork[], location?: LocationState, explanation: string | null = null): SiteWork => {
  const entryId = "Pop3|B_138|Chr5:15213006-15213008";
  let w = emptyWork();
  for (const r of reads) w = upsertRead(w, entryId, r);
  if (location) w = setSiteLocation(w, entryId, location, explanation);
  return w.sites[entryId] ?? { entryId, reads: [], location: W.initial(), locationExplanation: null, answers: {} };
};

describe("buildReport", () => {
  const demo1 = analyseDemo("demo-1");

  it("complete site (footprint + location): every section, answers, reconciliation and final", () => {
    const r = buildReport(
      site([readWork(demo1, SHA_R, interp("deletion_footprint", demo1.result), { demoId: null, toolLog: [{ n: 1, tool: "trim", detail: "kept bases 30–600" }], settings: { ...DEFAULT_SETTINGS, minJunctionQ: 25 } })], locationDone(), "The site lies 420 bp to the right of LOC_Os05g26000."),
      meta(demo1, { chromatograms: { [SHA_R]: PNG } }),
    );
    expect(r.schema).toBe(REPORT_SCHEMA_ID);
    expect(r.version).toBe(1);
    expect(r.example).toBe(false);
    expect(r.app).toEqual({ name: "mPing Excision Explorer", version: "abc1234" });
    expect(r.site).toMatchObject({ line: "B_138", population: "Pop3", chrom: "Chr5", siteStart: 15213006, siteEnd: 15213008, donorParents: ["HEG4"], siteType: "nonreference" });
    const read = r.reads[0]!;
    expect(read).toMatchObject({ fileName: demo1.d.file, sha256: SHA_R, sampleName: demo1.trace.sampleName, orientation: "reverse", orientationChosenBy: "app", chromatogramPng: PNG });
    expect(read.trim).toEqual({ firstBase: demo1.result.trim.start + 1, lastBase: demo1.result.trim.end, keptBases: demo1.result.trim.end - demo1.result.trim.start });
    expect(read.nonDefaultSettings).toEqual([{ setting: "minJunctionQ", value: 25, default: 20 }]);
    expect(read.troubleshooting).toEqual([{ n: 1, tool: "trim", detail: "kept bases 30–600" }]);
    expect(read.alignmentExcerpt).toContain("Your read");
    expect(read.footprint).toEqual({
      status: "complete",
      student: { call: "deletion_footprint", justification: TEXT },
      app: { call: "precise_excision", tentativeCall: "precise_excision", reasons: [], notes: demo1.result.notes, signature: "Perfect" },
      agreement: "disagree",
      reconciliation: "The app saw low quality that I missed at the site.",
      finalCall: "precise_excision",
    });
    expect(r.location).toEqual({
      status: "complete",
      student: { category: "intron", geneId: "LOC_Os05g26000", justification: TEXT },
      app: { category: "1kb_upstream", geneId: "LOC_Os05g26000", geneIds: ["LOC_Os05g26000"], distanceBp: 420, explanation: "The site lies 420 bp to the right of LOC_Os05g26000." },
      agreement: "disagree",
      reconciliation: "The gene points left, so its start is on the right.",
      final: { category: "1kb_upstream", geneId: "LOC_Os05g26000" },
    });
    expect(ReportV1Schema.safeParse(r).success).toBe(true);
  });

  it("footprint only: location section is marked incomplete with nothing filled in", () => {
    const r = buildReport(site([readWork(demo1, SHA_R, interp("precise_excision", demo1.result))]), meta(demo1));
    expect(r.reads[0]!.footprint.status).toBe("complete");
    expect(r.reads[0]!.footprint.agreement).toBe("agree");
    expect(r.reads[0]!.footprint.reconciliation).toBeNull();
    expect(r.location).toEqual({ status: "not_started", student: null, app: null, agreement: null, reconciliation: null, final: null });
    expect(r.reads[0]!.chromatogramPng).toBeNull();
  });

  it("demo traces mark the report as an example", () => {
    const r = buildReport(site([readWork(demo1, SHA_R, interp("precise_excision", demo1.result))]), meta(demo1));
    expect(r.example).toBe(true);
    expect(r.reads[0]!.example).toBe(true);
  });

  it("two reads (F + R) for one site, each with its own footprint section", () => {
    const f = analyseDemo("demo-6"), rv = analyseDemo("demo-5");
    expect(f.d.entryId).toBe(rv.d.entryId);
    const r = buildReport(
      site([readWork(f, SHA_F, interp("insertion_footprint", f.result)), readWork(rv, SHA_R, interp("inconclusive", rv.result, false))]),
      meta(f, { chromatograms: { [SHA_F]: PNG } }),
    );
    expect(r.reads.map((x) => x.sha256)).toEqual([SHA_F, SHA_R]);
    expect(r.reads.map((x) => x.footprint.status)).toEqual(["complete", "revealed"]);
    expect(r.reads.map((x) => x.chromatogramPng)).toEqual([PNG, null]);
    expect(r.reads[1]!.footprint.app?.call).toBe("inconclusive");
    expect(r.reads[1]!.footprint.app?.reasons.length).toBeGreaterThan(0);
    expect(r.reads[1]!.footprint.finalCall).toBeNull();
  });

  it("contains only what the student saw: no app answer before the reveal", () => {
    // A submitted call (waiting for the analysis) and a location answer not yet revealed.
    const loc = W.reducer(W.initial(), { type: "submit", answer: { category: "CDS", geneId: "LOC_Os05g26000" }, justification: TEXT });
    const sneaky = { ...interp("precise_excision", null), automaticCall: { call: "deletion_footprint" as CallType, tentativeCall: "deletion_footprint" as CallType, reasons: [] } };
    const r = buildReport(site([readWork(demo1, SHA_R, sneaky)], { ...loc, app: app() }, "should not appear"), meta(demo1));
    expect(r.reads[0]!.footprint).toMatchObject({ status: "submitted", app: null, agreement: null, finalCall: null });
    expect(r.location).toMatchObject({ status: "submitted", app: null, agreement: null });
    const json = reportToJson(r);
    expect(json).not.toContain("deletion_footprint");
    expect(json).not.toContain("should not appear");
    expect(json).not.toContain("1kb_upstream");
  });

  it("drops chromatogram images that are too large or not PNG data URLs", () => {
    const big = "data:image/png;base64," + "A".repeat(MAX_CHROMATOGRAM_DATA_URL_CHARS);
    const r = buildReport(site([readWork(demo1, SHA_R, interp("precise_excision", demo1.result))]), meta(demo1, { chromatograms: { [SHA_R]: big } }));
    expect(r.reads[0]!.chromatogramPng).toBeNull();
    const r2 = buildReport(site([readWork(demo1, SHA_R, interp("precise_excision", demo1.result))]), meta(demo1, { chromatograms: { [SHA_R]: "javascript:alert(1)" } }));
    expect(r2.reads[0]!.chromatogramPng).toBeNull();
  });
});

describe("files opened but not interpreted", () => {
  it("stay in reads (status not_started) and partitionReads separates them, keeping order", () => {
    const f = analyseDemo("demo-6"), rv = analyseDemo("demo-5"), d1 = analyseDemo("demo-1");
    const opened = readWork(rv, SHA_R, initialInterpretation());
    const r = buildReport(site([readWork(f, SHA_F, interp("insertion_footprint", f.result)), opened, readWork(d1, "d".repeat(64), interp("precise_excision", null))]), meta(f));
    expect(r.reads).toHaveLength(3);
    expect(r.reads[1]!.footprint).toEqual({ status: "not_started", student: null, app: null, agreement: null, reconciliation: null, finalCall: null });
    const { interpreted, notInterpreted } = partitionReads(r.reads);
    expect(interpreted.map((x) => x.sha256)).toEqual([SHA_F, "d".repeat(64)]); // a submitted call counts as interpreted
    expect(notInterpreted.map((x) => x.sha256)).toEqual([SHA_R]);
    expect(ReportV1Schema.safeParse(r).success).toBe(true);
  });
});

describe("helpers", () => {
  it("nonDefaultSettings lists only changed values, nested scoring included, in a fixed order", () => {
    expect(nonDefaultSettings(DEFAULT_SETTINGS)).toEqual([]);
    expect(nonDefaultSettings({ ...DEFAULT_SETTINGS, maxSecondaryRatio: 0.4, scoring: { ...DEFAULT_SETTINGS.scoring, gapOpen: 7 } })).toEqual([
      { setting: "maxSecondaryRatio", value: 0.4, default: 0.3 },
      { setting: "scoring.gapOpen", value: 7, default: 5 },
    ]);
  });

  it("alignmentExcerpt shows the TSD ± 30 bases as text rows", () => {
    const { result, locus } = analyseDemo("demo-2");
    const text = alignmentExcerpt(result, locus.chrom)!;
    const lines = text.split("\n");
    expect(lines[0]).toMatch(/^Your read vs the empty site \((forward|reverse)/);
    expect(text).toMatch(/Chr1:[\d,]+ … Chr1:[\d,]+/);
    const exp = lines.find((l) => l.startsWith("Expected"))!;
    const rd = lines.find((l) => l.startsWith("Your read  "))!;
    const tsd = lines.find((l) => l.startsWith("TSD"))!;
    expect(exp.length).toBe(rd.length);
    expect(tsd).toContain("^^^");
    expect(rd).toContain("-"); // the 14-bp deletion
    const cols = exp.length - "Expected   ".length;
    expect(cols).toBeGreaterThanOrEqual(3 + 2 * 30 - 1);
    expect(cols).toBeLessThan(3 + 2 * 30 + 20);
  });

  it("reportFileName uses line and locus, filesystem-safe", () => {
    const a = analyseDemo("demo-1");
    const r = buildReport(site([]), meta(a));
    expect(reportFileName(r)).toBe("mping-report_B_138_Chr5-15213006-15213008.json");
  });
});

describe("JSON round trip and parseReport", () => {
  const a = analyseDemo("demo-1");
  const report = buildReport(site([readWork(a, SHA_R, interp("precise_excision", a.result), { toolLog: [{ n: 1, tool: "orientation", detail: "forced forward" }] })], locationDone(), "Explained."), meta(a, { chromatograms: { [SHA_R]: PNG } }));

  it("round-trips byte for byte with a deterministic key order", () => {
    const json = reportToJson(report);
    const back = parseReport(json);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.report).toEqual(report);
    expect(reportToJson(back.report)).toBe(json);
    expect(Object.keys(JSON.parse(json))).toEqual(["schema", "version", "generatedAt", "example", "app", "data", "student", "site", "reads", "location", "questions"]);
    // Key order does not depend on the order fields were written in.
    const shuffled = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(json)).reverse()));
    const again = parseReport(shuffled);
    expect(again.ok && reportToJson(again.report)).toBe(json);
  });

  it("rejects non-JSON, other files, unknown versions and tampered reports with friendly messages", () => {
    const bad = (x: string) => {
      const r = parseReport(x);
      expect(r.ok).toBe(false);
      return r.ok ? "" : r.error;
    };
    expect(bad("{nope")).toMatch(/not a report file/i);
    expect(bad(JSON.stringify({ hello: 1 }))).toMatch(/not an mPing Excision Explorer report/);
    expect(bad(JSON.stringify({ ...JSON.parse(reportToJson(report)), version: 2 }))).toMatch(/version 2.*newer/);
    const t1 = JSON.parse(reportToJson(report));
    t1.reads[0].footprint.finalCall = "teleported";
    expect(bad(JSON.stringify(t1))).toMatch(/changed or damaged/);
    const t2 = JSON.parse(reportToJson(report));
    t2.answerKey = { footprint_signature: "Perfect" };
    expect(bad(JSON.stringify(t2))).toMatch(/changed or damaged/);
    // An app answer on a section that was never revealed is inconsistent.
    const t3 = JSON.parse(reportToJson(report));
    t3.location.status = "submitted";
    expect(bad(JSON.stringify(t3))).toMatch(/changed or damaged/);
  });
});

describe("review hardening", () => {
  const a = analyseDemo("demo-1");
  const good = () => JSON.parse(reportToJson(buildReport(site([readWork(a, SHA_R, interp("deletion_footprint", a.result))], locationDone(), "Explained."), meta(a))));
  const errorOf = (x: unknown) => {
    const r = parseReport(JSON.stringify(x));
    return r.ok ? null : r.error;
  };

  it("agreement is derived from the calls, and a stored agreement that contradicts them is rejected", () => {
    const r = good();
    expect(footprintAgreement(r.reads[0].footprint)).toBe("disagree");
    expect(locationAgreement(r.location)).toBe("disagree");
    r.reads[0].footprint.agreement = "agree";
    expect(errorOf(r)).toMatch(/changed or damaged/);
    const l = good();
    l.location.agreement = "agree";
    expect(errorOf(l)).toMatch(/changed or damaged/);
    expect(footprintAgreement({ student: null, app: null })).toBeNull();
  });

  it("limits: at most 50 reads, bounded app name and manifest entries, PNG magic number", () => {
    const many = good();
    many.reads = Array.from({ length: 51 }, () => many.reads[0]);
    expect(errorOf(many)).toMatch(/changed or damaged/);
    const name = good();
    name.app.name = "x".repeat(101);
    expect(errorOf(name)).toMatch(/changed or damaged/);
    const key = good();
    key.data.manifestHashes["k".repeat(201)] = "1".repeat(64);
    expect(errorOf(key)).toMatch(/changed or damaged/);
    const keys = good();
    for (let i = 0; i < 101; i++) keys.data.manifestHashes[`f${i}`] = "1".repeat(64);
    expect(errorOf(keys)).toMatch(/changed or damaged/);
    const gif = good();
    gif.reads[0].chromatogramPng = "data:image/png;base64,R0lGODlhAQABAAAAACw=";
    expect(errorOf(gif)).toMatch(/changed or damaged/);
    const built = buildReport(site([readWork(a, SHA_R, interp("precise_excision", a.result))]), meta(a, { chromatograms: { [SHA_R]: "data:image/png;base64,R0lGODlhAQABAAAAACw=" } }));
    expect(built.reads[0]!.chromatogramPng).toBeNull();
    expect(MAX_REPORT_FILE_BYTES).toBe(5 * 1024 * 1024);
  });
});

describe("optional multiple alignment (msa)", () => {
  const a = analyseDemo("demo-1");
  const MSA = {
    tool: "MUSCLE" as const,
    version: "5.2.linux32",
    package: "biowasm muscle/5.1.0",
    sequences: ["expected_empty", "expected_mPing_plus", "expected_mPing_minus", "read1_R_demo-1"],
    excerpt: "MUSCLE multiple alignment, TSD ± 30 columns\nempty     ACGTAA\nTSD          ^^^",
  };
  const without = buildReport(site([readWork(a, SHA_R, interp("precise_excision", a.result))]), meta(a));
  const withMsa = buildReport(site([readWork(a, SHA_R, interp("precise_excision", a.result))]), meta(a, { msa: MSA }));

  it("is absent unless given, so reports stay version 1 and old reports still parse", () => {
    expect("msa" in without).toBe(false);
    expect(without.version).toBe(1);
    const back = parseReport(reportToJson(without));
    expect(back.ok).toBe(true);
    expect(Object.keys(JSON.parse(reportToJson(without)))).not.toContain("msa");
  });

  it("round-trips between reads and location when given", () => {
    expect(withMsa.msa).toEqual(MSA);
    const json = reportToJson(withMsa);
    expect(Object.keys(JSON.parse(json))).toEqual(["schema", "version", "generatedAt", "example", "app", "data", "student", "site", "reads", "msa", "location", "questions"]);
    const back = parseReport(json);
    expect(back.ok && back.report.msa).toEqual(MSA);
  });

  it("rejects unknown fields and oversized excerpts", () => {
    const raw = JSON.parse(reportToJson(withMsa));
    expect(parseReport({ ...raw, msa: { ...raw.msa, extra: 1 } }).ok).toBe(false);
    expect(parseReport({ ...raw, msa: { ...raw.msa, excerpt: "x".repeat(20_001) } }).ok).toBe(false);
    expect(parseReport({ ...raw, msa: { ...raw.msa, tool: "ClustalW" } }).ok).toBe(false);
  });
});

describe("guided questions in the report (optional field)", () => {
  const a = analyseDemo("demo-1");
  const LONG = "I looked at the peak heights and the quality bars along the read.";
  const withAnswers = (s: SiteWork, answers: Record<string, string>): SiteWork => {
    let w = { ...emptyWork(), sites: { [s.entryId]: s } };
    for (const [id, t] of Object.entries(answers)) w = setSiteAnswer(w, s.entryId, id, t, "2026-12-15T10:00:00.000Z");
    return w.sites[s.entryId]!;
  };
  const items = (r: ReturnType<typeof buildReport>) => r.questions!.parts.flatMap((p) => p.items);

  it("before any reveal: parts A, B, F and Optional only, nothing outcome-specific; answered/not answered per question", () => {
    const s = withAnswers(site([readWork(a, SHA_R, interp("precise_excision", null, false))]), { "B3-quality": LONG, "B3-trim": "too short", "X-mping": LONG });
    const r = buildReport(s, meta(a));
    expect(r.questions!.parts.map((p) => p.part)).toEqual(["A", "B", "F", "X"]);
    const all = items(r);
    expect(all.some((q) => /^[CDE]-/.test(q.id))).toBe(false);
    expect(all.find((q) => q.id === "B3-quality")).toMatchObject({ answer: LONG, answered: true, kind: "required" });
    expect(all.find((q) => q.id === "B3-trim")).toMatchObject({ answer: "too short", answered: false });
    expect(all.find((q) => q.id === "B4-junction")).toMatchObject({ answer: null, answered: false });
    expect(all.find((q) => q.id === "X-mping")).toMatchObject({ kind: "optional", answered: true });
    const tool = all.find((q) => q.id === "A-what.abif")!;
    expect(tool.tool).toMatch(/^AB1 \(ABIF\)/);
    expect(tool.text).toMatch(/^Look up this tool/);
  });

  it("after the footprint and location reveals: the branches for the student's own final answers", () => {
    const s = withAnswers(site([readWork(a, SHA_R, interp("precise_excision", a.result))], locationDone(), "Explained."), {});
    const ids = items(buildReport(s, meta(a))).map((q) => q.id);
    expect(ids).toEqual(expect.arrayContaining(["C-compare", "C-pe-meaning", "D-gene", "D-pe-impact", "E-experiment"]));
    expect(ids).not.toContain("C-fp-origin");
  });

  it("round-trips; reports without questions (older ones) still parse; tampering is rejected", () => {
    const r = buildReport(withAnswers(site([readWork(a, SHA_R, interp("precise_excision", a.result))]), { "B3-quality": LONG }), meta(a));
    const json = reportToJson(r);
    const back = parseReport(json);
    expect(back.ok && back.report.questions).toEqual(r.questions);
    const raw = JSON.parse(json);
    const { questions: _q, ...old } = raw;
    void _q;
    expect(parseReport(old).ok).toBe(true);
    const flip = JSON.parse(json);
    flip.questions.parts[0].items[0].answered = true; // no answer, so it cannot be answered
    expect(parseReport(flip).ok).toBe(false);
    const extra = JSON.parse(json);
    extra.questions.parts[0].items[0].hint = "x";
    expect(parseReport(extra).ok).toBe(false);
  });
});
