// Pure layout for the multiple-alignment view: parse MUSCLE's aligned FASTA, put rows back in input order (MUSCLE
// reorders them by its guide tree), and describe every cell against the expected empty-site row.
//
// Cell kinds (row vs expected_empty in the same column):
// - reference: a residue of expected_empty itself;
// - match / mismatch: both have a residue (case-insensitive; N vs a base is a mismatch, as in the pairwise view);
// - insertion: this row has a residue where expected_empty has a gap (mPing bases on the inserted rows, extra bases
//   in a read);
// - deletion: expected_empty has a residue this row lacks;
// - gap: neither has a residue;
// - uncovered: before this row's first or after its last residue (a read that does not reach that far).
// Columns take their genome position from expected_empty (null where it has a gap). TSD columns: any expected row
// has a TSD residue there (both copies on the inserted rows). `tsdColumns` is the empty row's TSD copy.
import { toFasta, type MsaInput, type MsaSequence } from "./msaInput";

export class MsaParseError extends Error {}

export interface AlignedRecord {
  name: string;
  aligned: string;
}

export type MsaCellKind = "reference" | "match" | "mismatch" | "insertion" | "deletion" | "gap" | "uncovered";

export interface MsaCell {
  char: string;
  kind: MsaCellKind;
  tsd: boolean;
  element: boolean;
}

export interface MsaRowLayout extends Pick<MsaSequence, "name" | "shortName" | "label" | "role" | "fileName" | "note"> {
  cells: MsaCell[];
}

export interface MsaColumn {
  gpos: number | null;
  tsd: boolean;
  element: boolean;
  /** Some read differs from expected_empty here (mismatch, insertion or deletion). */
  readDiffers: boolean;
  /** Only the inserted alleles have residues here, and they are mPing bases. */
  elementOnly: boolean;
}

export interface MsaLayout {
  rows: MsaRowLayout[];
  columns: MsaColumn[];
  firstGpos: number | null;
  lastGpos: number | null;
  /** Columns holding expected_empty's TSD (half-open), or null. */
  tsdColumns: { start: number; end: number } | null;
}

const ALIGNED_CHARS = /^[ACGTRYSWKMBDHVN-]*$/i;

/** Aligned FASTA → records in file order. Throws MsaParseError on anything malformed. */
export function parseAlignedFasta(text: string): AlignedRecord[] {
  const out: AlignedRecord[] = [];
  const seen = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "").trim();
    if (!line) continue;
    if (line.startsWith(">")) {
      const name = line.slice(1).trim().split(/\s+/)[0] ?? "";
      if (!name) throw new MsaParseError("A sequence in the alignment has no name.");
      if (seen.has(name)) throw new MsaParseError(`The alignment lists ${name} twice.`);
      seen.add(name);
      out.push({ name, aligned: "" });
      continue;
    }
    const cur = out[out.length - 1];
    if (!cur) throw new MsaParseError("The alignment has sequence text before the first name line.");
    if (!ALIGNED_CHARS.test(line)) throw new MsaParseError(`The alignment of ${cur.name} has an unexpected character.`);
    cur.aligned += line;
  }
  if (!out.length) throw new MsaParseError("The alignment has no sequences.");
  const len = out[0]!.aligned.length;
  if (out.some((r) => r.aligned.length !== len)) throw new MsaParseError("The aligned sequences are not all the same length.");
  return out;
}

const residues = (s: string) => toFasta([{ name: "x", seq: s.replace(/-/g, "") }], Number.MAX_SAFE_INTEGER).split("\n")[1] ?? "";

/** Rows in input order with per-cell kinds; throws MsaParseError when the alignment does not match the input. */
export function buildMsaLayout(input: Pick<MsaInput, "sequences">, records: readonly AlignedRecord[]): MsaLayout {
  const byName = new Map(records.map((r) => [r.name, r]));
  const known = new Set(input.sequences.map((s) => s.name));
  const extra = records.find((r) => !known.has(r.name));
  if (extra) throw new MsaParseError(`The alignment has a sequence that was not in the input: ${extra.name}.`);
  const missing = input.sequences.find((s) => !byName.has(s.name));
  if (missing) throw new MsaParseError(`The alignment is missing ${missing.name}.`);
  for (const s of input.sequences)
    if (residues(byName.get(s.name)!.aligned) !== residues(s.seq)) throw new MsaParseError(`The aligner changed the bases of ${s.name}.`);

  const width = records[0]?.aligned.length ?? 0;
  const emptySeq = input.sequences.find((s) => s.role === "expected_empty");
  const emptyAligned = emptySeq ? byName.get(emptySeq.name)!.aligned : "-".repeat(width);

  // Residue index per column for each row (null at gaps).
  const residueIndex = (aligned: string) => {
    let p = 0;
    return Array.from(aligned, (c) => (c === "-" ? null : p++));
  };
  const emptyIdx = residueIndex(emptyAligned);

  const rows: MsaRowLayout[] = input.sequences.map((s) => {
    const aligned = byName.get(s.name)!.aligned;
    const idx = residueIndex(aligned);
    const first = idx.findIndex((x) => x !== null);
    let last = -1;
    for (let k = idx.length - 1; k >= 0; k--) if (idx[k] !== null) { last = k; break; }
    const cells = Array.from(aligned, (char, k): MsaCell => {
      const i = idx[k] ?? null;
      const e = emptyAligned[k] ?? "-";
      let kind: MsaCellKind;
      if (s.role === "expected_empty") kind = i === null ? "gap" : "reference";
      else if (i === null && (k < first || k > last)) kind = "uncovered";
      else if (i === null) kind = e === "-" ? "gap" : "deletion";
      else if (e === "-") kind = "insertion";
      else kind = char.toUpperCase() === e.toUpperCase() ? "match" : "mismatch";
      return { char, kind, tsd: i !== null && (s.tsd[i] ?? false), element: i !== null && (s.element[i] ?? false) };
    });
    return {
      name: s.name, shortName: s.shortName, label: s.label, role: s.role,
      ...(s.fileName ? { fileName: s.fileName } : {}), ...(s.note ? { note: s.note } : {}), cells,
    };
  });

  const columns: MsaColumn[] = Array.from({ length: width }, (_, k) => {
    const cell = (r: MsaRowLayout) => r.cells[k]!;
    const i = emptyIdx[k] ?? null;
    const element = rows.some((r) => cell(r).element);
    return {
      gpos: i !== null && emptySeq ? (emptySeq.gpos[i] ?? null) : null,
      tsd: rows.some((r) => cell(r).tsd),
      element,
      readDiffers: rows.some((r) => r.role === "read" && ["mismatch", "insertion", "deletion"].includes(cell(r).kind)),
      elementOnly: element && rows.every((r) => r.role === "expected_inserted" || cell(r).kind === "gap" || cell(r).kind === "uncovered"),
    };
  });

  const g = columns.map((c) => c.gpos).filter((x): x is number => x !== null);
  const emptyRow = rows.find((r) => r.role === "expected_empty");
  const t = emptyRow ? emptyRow.cells.flatMap((c, k) => (c.tsd ? [k] : [])) : [];
  return {
    rows,
    columns,
    firstGpos: g[0] ?? null,
    lastGpos: g[g.length - 1] ?? null,
    tsdColumns: t.length ? { start: t[0]!, end: t[t.length - 1]! + 1 } : null,
  };
}

/** Label of the row marking columns where a read differs from expected_empty (panel and report excerpt). */
export const DIFFERS_LABEL = "Differs from empty site";

export type MsaDisplayItem = { kind: "column"; index: number } | { kind: "collapsed"; start: number; end: number };

/** Columns to draw, with runs of ≥ minRun element-only columns folded into one "collapsed" item. */
export function msaDisplayItems(layout: MsaLayout, minRun = 20): MsaDisplayItem[] {
  const out: MsaDisplayItem[] = [];
  const cols = layout.columns;
  for (let k = 0; k < cols.length; ) {
    let e = k;
    while (e < cols.length && cols[e]!.elementOnly) e++;
    if (e - k >= minRun) {
      out.push({ kind: "collapsed", start: k, end: e });
      k = e;
    } else if (e > k) {
      for (; k < e; k++) out.push({ kind: "column", index: k });
    } else out.push({ kind: "column", index: k++ });
  }
  return out;
}

const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * Plain-text excerpt for the report: columns around expected_empty's TSD ± flank, one row per sequence (short
 * names; mPing bases in lower case; blank where a read does not reach), a row marking columns where a read differs
 * from the empty site (×), a TSD marker row (^), and which file each read row came from. Runs of ≥ foldMin
 * mPing-only columns are folded into "[N mPing bases]" (blank brackets on the other rows), as in the panel.
 */
export function msaExcerpt(layout: MsaLayout, chrom: string, flank = 30, foldMin = 20): string {
  const t = layout.tsdColumns ?? { start: 0, end: 0 };
  const lo = Math.max(0, t.start - flank);
  const hi = Math.min(layout.columns.length, t.end + flank);
  const items = msaDisplayItems({ ...layout, columns: layout.columns.slice(0, hi) }, foldMin)
    .flatMap((d): MsaDisplayItem[] => {
      if (d.kind === "column") return d.index >= lo ? [d] : [];
      const s = Math.max(d.start, lo);
      if (s >= d.end) return [];
      return d.end - s >= foldMin ? [{ kind: "collapsed", start: s, end: d.end }] : Array.from({ length: d.end - s }, (_, k) => ({ kind: "column" as const, index: s + k }));
    });
  const g = layout.columns.slice(lo, hi).map((c) => c.gpos).filter((x): x is number => x !== null);
  const pad = Math.max(10, DIFFERS_LABEL.length + 2, ...layout.rows.map((r) => r.shortName.length + 2));
  const line = (label: string, cell: (k: number) => string, fold: (n: number, w: number) => string) =>
    `${label.padEnd(pad)}${items
      .map((d) => {
        if (d.kind === "column") return cell(d.index);
        const n = d.end - d.start;
        return fold(n, `[${n} mPing bases]`.length);
      })
      .join("")}`;
  const lines = [
    `MUSCLE multiple alignment, TSD ± ${flank} columns`,
    g.length ? `${chrom}:${fmt(g[0]!)} … ${chrom}:${fmt(g[g.length - 1]!)}` : chrom,
    ...layout.rows.map((r) =>
      line(
        r.shortName,
        (k) => {
          const c = r.cells[k]!;
          return c.kind === "uncovered" ? " " : c.element ? c.char.toLowerCase() : c.char.toUpperCase();
        },
        (n, w) => (r.role === "expected_inserted" ? `[${n} mPing bases]` : `[${" ".repeat(w - 2)}]`),
      ),
    ),
    line(DIFFERS_LABEL, (k) => (layout.columns[k]!.readDiffers ? "×" : " "), (_, w) => " ".repeat(w)),
    line("TSD", (k) => (layout.columns[k]!.tsd ? "^" : " "), (_, w) => " ".repeat(w)),
    ...layout.rows.filter((r) => r.role === "read" && r.fileName).map((r) => `${r.shortName} = ${r.fileName}`),
  ];
  return lines.join("\n");
}
