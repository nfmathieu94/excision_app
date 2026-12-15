import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";
import { localAlign } from "@/core/align";
import type { Allele, ExpectedAlleles } from "@/core/alleles";
import { classifyEntry, type Candidate } from "@/core/classify";
import { buildMsaInput, MSA_FLANK, msaSequenceName, msaWindow, toFasta, type MsaReadSource } from "@/core/msaInput";
import { DemosSchema, IndexSchema, LocusSchema, MpingSchema } from "@/core/schema";
import { reverseComplement, type OrientedRead } from "@/core/sequence";
import { makeRng, randomDna } from "../helpers/random-seq";

// Synthetic site: 400 bp left flank, TSD "TAA", 400 bp right flank; genome positions 1001…; a 60-bp "mPing".
const rng = makeRng(42);
const L = randomDna(400, rng);
const R = randomDna(400, rng);
const E = randomDna(60, rng);
const TSD = "TAA";
const G0 = 1001;

function mkAllele(kind: Allele["kind"], label: string, seq: string, gpos: (number | null)[], element?: { start: number; end: number }): Allele {
  return { kind, label, seq, gpos, tsd: { start: 400, end: 403 }, ...(element ? { element } : {}), warnings: [] };
}
const emptyGpos = Array.from({ length: 803 }, (_, i) => G0 + i);
const insGpos = (el: string) => [...emptyGpos.slice(0, 403), ...Array.from(el, () => null), ...emptyGpos.slice(400)];
const alleles: ExpectedAlleles = {
  parent: "HEG4",
  empty: mkAllele("empty", "HEG4 empty site", L + TSD + R, emptyGpos),
  inserted: [
    mkAllele("inserted", "HEG4 with mPing (+)", L + TSD + E + TSD + R, insGpos(E), { start: 403, end: 463 }),
    mkAllele("inserted", "HEG4 with mPing (-)", L + TSD + reverseComplement(E) + TSD + R, insGpos(E), { start: 403, end: 463 }),
  ],
  masked: [],
  applied: [],
};

const oriented = (seq: string, orientation: OrientedRead["orientation"]): OrientedRead => ({
  orientation,
  seq,
  quals: Array.from(seq, () => 40),
  secondary: Array.from(seq, () => 0),
  originalIndex: Array.from(seq, (_, i) => i),
});

/** A read (given in genome orientation) as the classifier would return it, best = alignment to `target`. */
function source(fileName: string, genomeSeq: string, orientation: OrientedRead["orientation"] = "forward", target: "empty" | 0 | 1 = "empty"): MsaReadSource {
  const fwd = orientation === "forward" ? genomeSeq : reverseComplement(genomeSeq);
  const reads = { forward: oriented(fwd, "forward"), reverse: oriented(reverseComplement(fwd), "reverse") };
  const allele = target === "empty" ? alleles.empty : alleles.inserted[target]!;
  const best: Candidate = {
    kind: allele.kind,
    ...(target === "empty" ? {} : { insertedIndex: target }),
    label: allele.label,
    orientation,
    alignment: localAlign(reads[orientation].seq, allele.seq),
  };
  return { fileName, result: { best, reads, alleles } };
}

describe("msaSequenceName", () => {
  it("numbers reads, marks the strand used and keeps a safe file stem", () => {
    expect(msaSequenceName(0, "forward", "demo-5-B_151-Chr5_15210313-15210315-F.ab1")).toBe("read1_F_demo-5-B_151-Chr5_15210313-15210315-F");
    expect(msaSequenceName(1, "reverse", "my read (2).AB1")).toBe("read2_R_my_read_2_");
    expect(msaSequenceName(2, "forward", `${"x".repeat(80)}.ab1`)).toBe(`read3_F_${"x".repeat(40)}`);
    expect(msaSequenceName(3, "forward", ".ab1")).toBe("read4_F");
  });
});

describe("msaWindow", () => {
  it("is TSD ± flank on the empty allele", () => {
    expect(msaWindow(alleles.empty, MSA_FLANK)).toEqual({ start: 250, end: 553 });
  });
  it("spans both TSD copies and the whole element on an inserted allele", () => {
    expect(msaWindow(alleles.inserted[0]!, MSA_FLANK)).toEqual({ start: 250, end: 466 + 150 });
  });
  it("is clamped to the allele", () => {
    expect(msaWindow(alleles.empty, 1000)).toEqual({ start: 0, end: 803 });
  });
});

describe("buildMsaInput", () => {
  it("orders the expected alleles first, then reads in the given order, all cropped to TSD ± 150", () => {
    const read = L.slice(250) + TSD + "T" + R.slice(0, 300); // one extra T after the TSD
    const input = buildMsaInput([source("a.ab1", read)], alleles);
    expect(input.sequences.map((s) => s.name)).toEqual(["expected_empty", "expected_mPing_plus", "expected_mPing_minus", "read1_F_a"]);
    const [empty, plus, minus, r1] = input.sequences;
    expect(empty!.seq).toBe(L.slice(250) + TSD + R.slice(0, 150));
    expect(empty!.gpos[0]).toBe(G0 + 250);
    expect(empty!.tsd.flatMap((t, i) => (t ? [i] : []))).toEqual([150, 151, 152]);
    expect(plus!.seq).toBe(L.slice(250) + TSD + E + TSD + R.slice(0, 150));
    expect(plus!.element.filter(Boolean)).toHaveLength(60);
    expect(plus!.tsd.flatMap((t, i) => (t ? [i] : []))).toEqual([150, 151, 152, 213, 214, 215]);
    expect(minus!.seq).toBe(L.slice(250) + TSD + reverseComplement(E) + TSD + R.slice(0, 150));
    expect(r1!.seq).toBe(L.slice(250) + TSD + "T" + R.slice(0, 150));
    expect(r1!.role).toBe("read");
    expect(r1!.coverage).toEqual({ covered: 303, total: 303, startsInside: false, endsInside: false });
    expect(r1!.note).toBeUndefined();
    expect(input.skipped).toEqual([]);
  });

  it("keeps the covered part of a read that does not span the window and says so", () => {
    const read = L.slice(320) + TSD + R.slice(0, 300);
    const r = buildMsaInput([source("short.ab1", read)], alleles).sequences.at(-1)!;
    expect(r.seq).toBe(L.slice(320) + TSD + R.slice(0, 150));
    expect(r.coverage).toEqual({ covered: 233, total: 303, startsInside: true, endsInside: false });
    expect(r.note).toMatch(/covers 233 of the 303 bases/);
  });

  it("uses the reverse-complemented read for a reverse read (genome orientation)", () => {
    const read = L.slice(200) + TSD + R.slice(0, 200);
    const r = buildMsaInput([source("rev.ab1", read, "reverse")], alleles).sequences.at(-1)!;
    expect(r.name).toBe("read1_R_rev");
    expect(r.orientation).toBe("reverse");
    expect(r.seq).toBe(L.slice(250) + TSD + R.slice(0, 150));
  });

  it("crops a read whose best alignment is to an inserted allele in that allele's window (mPing kept)", () => {
    const read = L.slice(200) + TSD + E + TSD + R.slice(0, 200);
    const r = buildMsaInput([source("ins.ab1", read, "forward", 0)], alleles).sequences.at(-1)!;
    expect(r.seq).toBe(L.slice(250) + TSD + E + TSD + R.slice(0, 150));
    expect(r.coverage).toEqual({ covered: 366, total: 366, startsInside: false, endsInside: false });
  });

  it("numbers reads by their position in the site's read list when given", () => {
    const r = { ...source("b.ab1", L.slice(250) + TSD + R.slice(0, 300)), readNumber: 3 };
    const s = buildMsaInput([r], alleles).sequences.at(-1)!;
    expect(s).toMatchObject({ name: "read3_F_b", shortName: "read3_F", label: "Read 3 (F)" });
  });

  it("names a single reference-site inserted allele expected_mPing", () => {
    const one: ExpectedAlleles = { ...alleles, inserted: [{ ...alleles.inserted[0]!, label: "HEG4 with mPing (reference)" }] };
    expect(buildMsaInput([], one).sequences.map((s) => s.name)).toEqual(["expected_empty", "expected_mPing"]);
  });

  it("skips reads without an alignment, with a reason", () => {
    const bad: MsaReadSource = { fileName: "bad.ab1", result: { ...source("bad.ab1", L).result, best: null } };
    const input = buildMsaInput([bad, source("ok.ab1", L.slice(250) + TSD + R.slice(0, 300))], alleles);
    expect(input.sequences.map((s) => s.name).at(-1)).toBe("read1_F_ok");
    expect(input.skipped).toEqual([{ fileName: "bad.ab1", reason: expect.stringMatching(/could not be lined up/) }]);
  });

  it("writes upper-case FASTA wrapped at 60 columns, the same every time", () => {
    const reads = [source("a.ab1", L.slice(250) + TSD + R.slice(0, 300))];
    const a = buildMsaInput(reads, alleles).fasta;
    expect(a).toBe(buildMsaInput(reads, alleles).fasta);
    expect(a.startsWith(">expected_empty\n")).toBe(true);
    expect(a.split("\n").every((l) => l.startsWith(">") || l.length <= 60)).toBe(true);
    expect(a.endsWith("\n")).toBe(true);
  });
});

describe("toFasta", () => {
  it("upper-cases, maps non-IUPAC characters to N and wraps", () => {
    expect(toFasta([{ name: "x", seq: "acgt*rY" }], 4)).toBe(">x\nACGT\nNRY\n");
  });
});

describe("real demo reads (demo-5 F + demo-6 R, same site)", () => {
  const DATA = "public/data";
  const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
  const index = IndexSchema.parse(readJson(join(DATA, "index.json")));
  const mping = MpingSchema.parse(readJson(join(DATA, "mping.json"))).sequence;
  const demos = DemosSchema.parse(readJson("public/demo/demos.json")).demos;
  const run = (id: string): MsaReadSource => {
    const d = demos.find((x) => x.id === id)!;
    const entry = index.entries.find((e) => e.entryId === d.entryId)!;
    const locus = LocusSchema.parse(readJson(join(DATA, "loci", entry.locusFile)));
    const buf = readFileSync(join("public/demo", d.file));
    const trace = parseAbif(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, d.file);
    return { fileName: d.file, result: classifyEntry({ trace, locus, entry, mping }) };
  };

  it("gives both reads (F and R) plus the expected alleles, each holding the TSD", () => {
    const reads = [run("demo-5"), run("demo-6")];
    const input = buildMsaInput(reads, reads[0]!.result.alleles!);
    const names = input.sequences.map((s) => s.name);
    expect(names.slice(0, 1)).toEqual(["expected_empty"]);
    expect(names.filter((n) => n.startsWith("expected_mPing")).length).toBeGreaterThanOrEqual(1);
    expect(names.filter((n) => n.startsWith("read"))).toEqual([
      "read1_F_demo-5-B_151-Chr5_15210313-15210315-F",
      "read2_R_demo-6-B_151-Chr5_15210313-15210315-R",
    ]);
    const empty = input.sequences[0]!;
    expect(empty.tsd.filter(Boolean)).toHaveLength(3);
    expect(empty.seq.length).toBe(303);
    for (const s of input.sequences.filter((x) => x.role === "read")) expect(s.seq.length).toBeGreaterThan(200);
  });
});
