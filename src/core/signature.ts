// Pipeline footprint signatures: parse them and apply events to an allele (for concordance with the app's calls).
//
// Notations (all seen in the real answer key):
// - events: `pos_D_n` | `pos_I_seq` | `pos_X_base` joined by "-" (pos = 1-based MSU7), e.g. "100_D_2-105_I_GT"
// - "Perfect" (no footprint); "" (no call)
// - legacy reference-site notation `+N:SEQ` / `-N:` / `-N:SEQ`: N = net indel (signed), SEQ = some sequence whose
//   length need not equal N (e.g. "+1:ATGCAA", "-21:TTTG"); only the net indel is usable.
//
// applyEvents position conventions (the app's own, see events.ts; the pipeline's are unverified, plan
// assumption 6): D removes `length` allele bases starting at the base with gpos === pos; I inserts after the base
// with gpos === pos; X replaces the base with gpos === pos. The base is the FIRST allele index carrying that
// coordinate, shifted by gposOffset (0 when absent). Deletions are counted in allele bases, so a deletion that
// spans null-gpos (variant-inserted) bases removes them too.
import type { FootprintEvent } from "./events";

export class SignatureParseError extends Error {}

export type SignatureEvent = Pick<FootprintEvent, "type" | "genomicPos" | "length" | "seq"> & { gposOffset?: number };
export type ParsedSignature =
  | { kind: "events"; events: SignatureEvent[] }
  | { kind: "perfect" }
  | { kind: "legacy"; netIndel: number; seq: string }
  | { kind: "empty" };

const EVENT_RE = /^(\d+)_(?:D_([1-9]\d*)|I_([ACGTN]+)|X_([ACGTN]))$/;
const LEGACY_RE = /^([+-])(\d+):([ACGTN]*)$/;

export function parseSignature(s: string): ParsedSignature {
  const t = s.trim();
  if (t === "") return { kind: "empty" };
  if (t === "Perfect") return { kind: "perfect" };
  const lg = LEGACY_RE.exec(t);
  if (lg) return { kind: "legacy", netIndel: (lg[1] === "-" ? -1 : 1) * Number(lg[2]), seq: lg[3]! };
  const events = t.split("-").map((part): SignatureEvent => {
    const m = EVENT_RE.exec(part);
    if (!m) throw new SignatureParseError(`Unrecognised footprint event "${part}" in signature "${s}"`);
    const genomicPos = Number(m[1]);
    if (m[2] !== undefined) return { type: "D", genomicPos, length: Number(m[2]), seq: "" };
    if (m[3] !== undefined) return { type: "I", genomicPos, length: m[3].length, seq: m[3] };
    return { type: "X", genomicPos, length: 1, seq: m[4]! };
  });
  return { kind: "events", events };
}

/** Σ inserted − Σ deleted bases (substitutions count 0). */
export const netIndel = <T extends Pick<SignatureEvent, "type" | "length">>(events: readonly T[]) =>
  events.reduce((n, e) => n + (e.type === "I" ? e.length : e.type === "D" ? -e.length : 0), 0);

/**
 * The allele sequence after applying `events` by genomic position (see header). Order of `events` does not matter
 * except that several insertions after the same base are concatenated in input order. Throws RangeError for a
 * position not in the allele (or a deletion running past its end) and Error for conflicting events (overlapping
 * deletions, substitution of a deleted base, or two different substitutions of one base) — a few real pipeline
 * signatures are like that and have no unambiguous reconstruction.
 */
export function applyEvents(allele: { seq: string; gpos: (number | null)[] }, events: SignatureEvent[]): string {
  const n = allele.seq.length;
  const deleted = new Uint8Array(n);
  const sub = new Map<number, string>();
  const insAfter = new Map<number, string>(); // key -1 = before the first base
  const indexOf = (e: SignatureEvent) => {
    const k = allele.gpos.indexOf(e.genomicPos);
    if (k < 0) throw new RangeError(`Genomic position ${e.genomicPos} is not in the allele`);
    const idx = k + (e.gposOffset ?? 0);
    if (idx < (e.type === "I" ? -1 : 0) || idx >= n) throw new RangeError(`Event at ${e.genomicPos} (offset ${e.gposOffset}) is outside the allele`);
    return idx;
  };
  for (const e of events) {
    const k = indexOf(e);
    if (e.type === "D") {
      if (k + e.length > n) throw new RangeError(`Deletion ${e.genomicPos}_D_${e.length} runs past the allele end`);
      if (deleted.subarray(k, k + e.length).some((x) => x === 1))
        throw new Error(`Conflicting events: overlapping deletions at ${e.genomicPos}_D_${e.length}`);
      deleted.fill(1, k, k + e.length);
    } else if (e.type === "I") insAfter.set(k, (insAfter.get(k) ?? "") + e.seq);
    else {
      const prev = sub.get(k);
      if (prev !== undefined && prev !== e.seq) throw new Error(`Conflicting substitutions at ${e.genomicPos}`);
      sub.set(k, e.seq);
    }
  }
  for (const k of sub.keys()) if (deleted[k]) throw new Error(`Conflicting events: substitution of a deleted base (index ${k})`);
  let out = insAfter.get(-1) ?? "";
  for (let k = 0; k < n; k++) {
    if (!deleted[k]) out += sub.get(k) ?? allele.seq[k];
    out += insAfter.get(k) ?? "";
  }
  return out;
}
