// Input for the MUSCLE multiple alignment of one site: the donor's expected alleles and every analysed read, each
// cropped to the TSD ± MSA_FLANK window, as FASTA in a fixed order. Pure.
//
// Windows (0-based half-open allele indices):
// - empty allele: [tsd.start − flank, tsd.end + flank);
// - inserted allele: [tsd.start − flank, right TSD end + flank): both TSD copies and the whole element, so the same
//   genome flanks are shown on every row and the element appears as one block.
// Reads are cropped through their best alignment (`result.best`, the one the call uses): the read bases aligned
// inside that allele's window, in genome orientation (a reverse read is reverse-complemented). Bases the local
// alignment does not reach are left out; `coverage` and `note` say how much of the window a read covers.
// Order: expected_empty, the inserted allele(s), then reads in the order given (the caller passes the site's
// saved-read order and each read's position in it, so read numbers match the report's read list).
import type { Allele, ExpectedAlleles } from "./alleles";
import type { CallResult, Orientation } from "./classify";
import { readIntervalForTarget } from "./events";

/** Bases kept either side of the TSD. */
export const MSA_FLANK = 150;
/** Longest file stem kept in a read's sequence name. */
const MAX_STEM = 40;
const FASTA_WIDTH = 60;

export type MsaRole = "expected_empty" | "expected_inserted" | "read";

export interface MsaReadSource {
  fileName: string;
  /** 1-based position in the site's read list (as numbered in the report); default: order among included reads. */
  readNumber?: number;
  result: Pick<CallResult, "best" | "reads" | "alleles">;
}

export interface MsaCoverage {
  /** Window bases (of the allele the read was aligned to) that the read's alignment reaches. */
  covered: number;
  total: number;
  startsInside: boolean;
  endsInside: boolean;
}

export interface MsaSequence {
  /** FASTA name (unique; no spaces). */
  name: string;
  /** Short label for text excerpts ("empty", "mPing+", "read1_F"). */
  shortName: string;
  /** Plain-language row label. */
  label: string;
  role: MsaRole;
  seq: string;
  /** Genome position per residue (expected alleles; null for mPing and variant-inserted bases, and for reads). */
  gpos: (number | null)[];
  /** Residue lies in a TSD copy / in the element (expected alleles only). */
  tsd: boolean[];
  element: boolean[];
  fileName?: string;
  orientation?: Orientation;
  coverage?: MsaCoverage;
  /** Why a read row is shorter than the window. */
  note?: string;
}

export interface MsaInput {
  sequences: MsaSequence[];
  fasta: string;
  /** Reads left out (no alignment). */
  skipped: { fileName: string; reason: string }[];
}

type Win = { start: number; end: number };

/** The allele window shown in the multiple alignment (see the header). */
export function msaWindow(allele: Pick<Allele, "seq" | "tsd" | "element">, flank: number): Win {
  const tsdLen = allele.tsd.end - allele.tsd.start;
  const right = allele.element ? allele.element.end + tsdLen : allele.tsd.end;
  return { start: Math.max(0, allele.tsd.start - flank), end: Math.min(allele.seq.length, right + flank) };
}

/** `read<n>_<F|R>_<file stem>`: n is 1-based; F = used as sequenced, R = reverse-complemented. */
export function msaSequenceName(index: number, orientation: Orientation, fileName: string): string {
  const stem = fileName
    .replace(/\.(ab1|abi|scf)$/i, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "_")
    .slice(0, MAX_STEM);
  const head = `read${index + 1}_${orientation === "reverse" ? "R" : "F"}`;
  return stem ? `${head}_${stem}` : head;
}

const IUPAC = /[^ACGTRYSWKMBDHVN]/g;

/** Upper-case FASTA (non-IUPAC characters → N), sequence lines wrapped at `width`. */
export function toFasta(seqs: readonly { name: string; seq: string }[], width = FASTA_WIDTH): string {
  return seqs
    .map(({ name, seq }) => {
      const s = seq.toUpperCase().replace(IUPAC, "N");
      const lines: string[] = [];
      for (let i = 0; i < s.length; i += width) lines.push(s.slice(i, i + width));
      return `>${name}\n${lines.join("\n")}\n`;
    })
    .join("");
}

function alleleRow(a: Allele, role: MsaRole, name: string, shortName: string, label: string, flank: number): MsaSequence {
  const w = msaWindow(a, flank);
  const tsdLen = a.tsd.end - a.tsd.start;
  const inSpan = (k: number, s?: Win) => s !== undefined && k >= s.start && k < s.end;
  const right = a.element ? { start: a.element.end, end: a.element.end + tsdLen } : undefined;
  const idx = Array.from({ length: w.end - w.start }, (_, k) => w.start + k);
  return {
    name,
    shortName,
    label,
    role,
    seq: a.seq.slice(w.start, w.end),
    gpos: idx.map((k) => a.gpos[k] ?? null),
    tsd: idx.map((k) => inSpan(k, a.tsd) || inSpan(k, right)),
    element: idx.map((k) => inSpan(k, a.element)),
  };
}

function insertedNames(a: Allele, i: number, n: number): { name: string; short: string; label: string } {
  if (/\(\+\)/.test(a.label)) return { name: "expected_mPing_plus", short: "mPing+", label: "Expected: with mPing (+)" };
  if (/\((-|−)\)/.test(a.label)) return { name: "expected_mPing_minus", short: "mPing-", label: "Expected: with mPing (−)" };
  if (n === 1) return { name: "expected_mPing", short: "mPing", label: "Expected: with mPing" };
  return { name: `expected_mPing_${i + 1}`, short: `mPing${i + 1}`, label: `Expected: with mPing (${i + 1})` };
}

function coverageNote(c: MsaCoverage): string | undefined {
  if (!c.startsInside && !c.endsInside) return undefined;
  const where = c.startsInside && c.endsInside ? "starts and ends inside it" : c.startsInside ? "starts inside it" : "ends inside it";
  return `This read covers ${c.covered} of the ${c.total} bases of the window around the site (it ${where}); only the covered part is included.`;
}

export function buildMsaInput(reads: readonly MsaReadSource[], alleles: ExpectedAlleles, flank = MSA_FLANK): MsaInput {
  const sequences: MsaSequence[] = [alleleRow(alleles.empty, "expected_empty", "expected_empty", "empty", "Expected: empty site", flank)];
  alleles.inserted.forEach((a, i) => {
    const n = insertedNames(a, i, alleles.inserted.length);
    sequences.push(alleleRow(a, "expected_inserted", n.name, n.short, n.label, flank));
  });

  const skipped: MsaInput["skipped"] = [];
  let k = 0;
  for (const { fileName, result, readNumber } of reads) {
    const best = result.best;
    const allele = !best ? undefined : best.kind === "empty" ? alleles.empty : alleles.inserted[best.insertedIndex ?? 0];
    if (!best || !allele) {
      skipped.push({ fileName, reason: "This read could not be lined up with the expected sequences." });
      continue;
    }
    const read = result.reads[best.orientation];
    const aln = best.alignment;
    const w = msaWindow(allele, flank);
    const r = readIntervalForTarget(aln, w);
    const coverage: MsaCoverage = {
      covered: Math.max(0, Math.min(aln.targetEnd, w.end) - Math.max(aln.targetStart, w.start)),
      total: w.end - w.start,
      startsInside: aln.targetStart > w.start,
      endsInside: aln.targetEnd < w.end,
    };
    if (r.end <= r.start || coverage.covered === 0) {
      skipped.push({ fileName, reason: "This read does not reach the window around the site." });
      continue;
    }
    const seq = read.seq.slice(r.start, r.end);
    const tag = best.orientation === "reverse" ? "R" : "F";
    const note = coverageNote(coverage);
    const num = readNumber ?? k + 1;
    sequences.push({
      name: msaSequenceName(num - 1, best.orientation, fileName),
      shortName: `read${num}_${tag}`,
      label: `Read ${num} (${tag})`,
      role: "read",
      seq,
      gpos: Array.from(seq, () => null),
      tsd: Array.from(seq, () => false),
      element: Array.from(seq, () => false),
      fileName,
      orientation: best.orientation,
      coverage,
      ...(note ? { note } : {}),
    });
    k++;
  }
  return { sequences, fasta: toFasta(sequences), skipped };
}
