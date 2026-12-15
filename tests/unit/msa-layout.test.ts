import { describe, expect, it } from "vitest";
import type { MsaSequence } from "@/core/msaInput";
import { buildMsaLayout, MsaParseError, msaDisplayItems, msaExcerpt, parseAlignedFasta } from "@/core/msaLayout";

// Hand-made site: empty ACG|TAA|GC (TSD at 3..6, genome 101..108); inserted with a 4-bp element "cccc" and the
// right TSD copy; one read with an extra T after the TSD that starts one base into the window.
const seqRow = (p: Partial<MsaSequence> & Pick<MsaSequence, "name" | "role" | "seq">): MsaSequence => ({
  shortName: p.name,
  label: p.name,
  gpos: Array.from(p.seq, () => null),
  tsd: Array.from(p.seq, () => false),
  element: Array.from(p.seq, () => false),
  ...p,
});
const flags = (n: number, on: number[]) => Array.from({ length: n }, (_, i) => on.includes(i));
const sequences: MsaSequence[] = [
  seqRow({ name: "expected_empty", shortName: "empty", role: "expected_empty", seq: "ACGTAAGC", gpos: [101, 102, 103, 104, 105, 106, 107, 108], tsd: flags(8, [3, 4, 5]) }),
  seqRow({
    name: "expected_mPing_plus", shortName: "mPing+", role: "expected_inserted", seq: "ACGTAACCCCTAAGC",
    gpos: [101, 102, 103, 104, 105, 106, null, null, null, null, 104, 105, 106, 107, 108],
    tsd: flags(15, [3, 4, 5, 10, 11, 12]), element: flags(15, [6, 7, 8, 9]),
  }),
  seqRow({ name: "read1_F_x", shortName: "read1_F", role: "read", seq: "CGTAATGC", fileName: "x.ab1" }),
];
const AFA = [">read1_F_x", "-CGTAA------TGC", ">expected_empty", "ACGTAA-------GC", ">expected_mPing_plus", "ACGTAACCCC", "TAAGC", ""].join("\n");

describe("parseAlignedFasta", () => {
  it("joins wrapped lines, ignores blank lines and CR, keeps the name up to the first space", () => {
    expect(parseAlignedFasta(">a desc\r\nAC-\r\nGT\n\n>b\nACCGT\n")).toEqual([
      { name: "a", aligned: "AC-GT" },
      { name: "b", aligned: "ACCGT" },
    ]);
  });
  it.each([
    ["", /no sequences/],
    ["ACGT\n>a\nAC\n", /before the first/],
    [">a\nACG\n>b\nAC\n", /same length/],
    [">a\nAC\n>a\nAC\n", /twice/],
    [">a\nA?C\n", /unexpected character/],
  ])("rejects %j", (text, msg) => {
    expect(() => parseAlignedFasta(text)).toThrow(MsaParseError);
    expect(() => parseAlignedFasta(text)).toThrow(msg);
  });
});

describe("buildMsaLayout", () => {
  const layout = buildMsaLayout({ sequences }, parseAlignedFasta(AFA));

  it("puts rows back in input order (MUSCLE reorders them)", () => {
    expect(layout.rows.map((r) => r.name)).toEqual(["expected_empty", "expected_mPing_plus", "read1_F_x"]);
  });

  it("marks each read cell against expected_empty; leading/trailing gaps are 'not reached'", () => {
    const read = layout.rows[2]!.cells.map((c) => c.kind);
    expect(read).toEqual([
      "uncovered", "match", "match", "match", "match", "match", "gap", "gap", "gap", "gap", "gap", "gap", "insertion", "match", "match",
    ]);
    expect(layout.rows[0]!.cells.every((c) => c.kind === "reference" || c.kind === "gap")).toBe(true);
    const ins = layout.rows[1]!.cells;
    expect(ins.slice(6, 13).map((c) => c.kind)).toEqual(Array(7).fill("insertion"));
    expect(ins.slice(6, 10).every((c) => c.element)).toBe(true);
    expect(ins.slice(10, 13).every((c) => c.tsd && !c.element)).toBe(true);
  });

  it("maps columns to genome positions through the empty-site row", () => {
    expect(layout.columns.map((c) => c.gpos)).toEqual([101, 102, 103, 104, 105, 106, null, null, null, null, null, null, null, 107, 108]);
    expect(layout).toMatchObject({ firstGpos: 101, lastGpos: 108 });
  });

  it("highlights TSD columns (both copies) and finds the empty site's TSD", () => {
    expect(layout.columns.flatMap((c, i) => (c.tsd ? [i] : []))).toEqual([3, 4, 5, 10, 11, 12]);
    expect(layout.tsdColumns).toEqual({ start: 3, end: 6 });
  });

  it("flags columns where a read differs from the empty site, and element-only columns", () => {
    expect(layout.columns.flatMap((c, i) => (c.readDiffers ? [i] : []))).toEqual([12]);
    expect(layout.columns.flatMap((c, i) => (c.elementOnly ? [i] : []))).toEqual([6, 7, 8, 9]);
  });

  it("counts mismatches and deletions too", () => {
    const seqs = [sequences[0]!, seqRow({ name: "r", role: "read", seq: "ACCTGC" })];
    const l = buildMsaLayout({ sequences: seqs }, parseAlignedFasta(">expected_empty\nACGTAAGC\n>r\nACCT--GC\n"));
    expect(l.rows[1]!.cells.map((c) => c.kind)).toEqual(["match", "match", "mismatch", "match", "deletion", "deletion", "match", "match"]);
  });

  it("refuses an alignment whose names or residues do not match the input", () => {
    expect(() => buildMsaLayout({ sequences }, parseAlignedFasta(AFA.replace(">read1_F_x", ">other")))).toThrow(/other/);
    expect(() => buildMsaLayout({ sequences }, parseAlignedFasta(AFA.replace("-CGTAA------TGC", "-CGTAA------TGA")))).toThrow(/changed/);
    expect(() => buildMsaLayout({ sequences }, parseAlignedFasta(">expected_empty\nACGTAAGC\n"))).toThrow(/missing/);
  });
});

describe("msaDisplayItems", () => {
  const layout = buildMsaLayout({ sequences }, parseAlignedFasta(AFA));
  it("collapses runs of element-only columns of at least minRun", () => {
    expect(msaDisplayItems(layout, 3)).toEqual([
      ...[0, 1, 2, 3, 4, 5].map((index) => ({ kind: "column", index })),
      { kind: "collapsed", start: 6, end: 10 },
      ...[10, 11, 12, 13, 14].map((index) => ({ kind: "column", index })),
    ]);
  });
  it("keeps short runs as columns", () => {
    expect(msaDisplayItems(layout, 5).every((d) => d.kind === "column")).toBe(true);
  });
});

/** Same wording as the panel's row. */
const DIFF = "Differs from empty site";

describe("msaExcerpt", () => {
  it("prints the rows around the empty site's TSD, with difference and TSD marker rows and the read files", () => {
    const text = msaExcerpt(buildMsaLayout({ sequences }, parseAlignedFasta(AFA)), "Chr5", 2);
    // Columns 1..7 (TSD at 3..5 ± 2); element bases in lower case; no read differs there.
    const row = (label: string, cells: string) => `${label.padEnd(DIFF.length + 2)}${cells}`;
    expect(text.split("\n")).toEqual([
      "MUSCLE multiple alignment, TSD ± 2 columns",
      "Chr5:102 … Chr5:106",
      row("empty", "CGTAA--"),
      row("mPing+", "CGTAAcc"),
      row("read1_F", "CGTAA--"),
      row(DIFF, "       "),
      row("TSD", "  ^^^  "),
      "read1_F = x.ab1",
    ]);
  });

  it("folds long runs of mPing-only columns into one marker of the same width on every row", () => {
    const text = msaExcerpt(buildMsaLayout({ sequences }, parseAlignedFasta(AFA)), "Chr5", 9, 3);
    const fold = "[4 mPing bases]";
    const blank = `[${" ".repeat(fold.length - 2)}]`;
    const row = (label: string, cells: string) => `${label.padEnd(DIFF.length + 2)}${cells}`;
    expect(text.split("\n").slice(1, 7)).toEqual([
      "Chr5:101 … Chr5:108",
      row("empty", `ACGTAA${blank}---GC`),
      row("mPing+", `ACGTAA${fold}TAAGC`),
      row("read1_F", ` CGTAA${blank}--TGC`),
      row(DIFF, `      ${" ".repeat(fold.length)}  ×  `),
      row("TSD", `   ^^^${" ".repeat(fold.length)}^^^  `),
    ]);
  });
});
