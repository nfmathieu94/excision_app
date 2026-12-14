// Expected alleles per parent at an mPing locus: the empty site and the mPing-inserted allele(s), with per-base
// MSU7 coordinates. Coordinates in Locus/ParentalVariant are 1-based genomic; everything else here is 0-based
// half-open indices into allele strings.
//
// gpos conventions:
// - gpos is null ONLY for mPing bases of non-reference (empty_window) inserted alleles and for bases inserted by an
//   applied parental variant (ALT bases beyond the REF length).
// - Reference-site (inserted_window) inserted alleles keep real MSU7 coordinates on the element bases.
// - Non-reference inserted alleles repeat the TSD coordinates on the right TSD copy, so a lookup by gpos finds the
//   LEFT copy first.
// - Partial variants (cut by the window edge) may start before windowStart; they are never applied or REF-checked.
import type { Locus, ParentalVariant } from "./schema";
import { reverseComplement } from "./sequence";

export const TSD_LENGTH = 3;
export class AlleleBuildError extends Error {}

export interface Allele {
  kind: "empty" | "inserted";
  label: string;
  seq: string;
  /** MSU7 position per base; null for mPing bases and bases inserted by a parental variant. */
  gpos: (number | null)[];
  /** TSD copy at the junction (empty allele) / left TSD copy (inserted allele). */
  tsd: { start: number; end: number };
  /** mPing span (inserted alleles only). */
  element?: { start: number; end: number };
  warnings: string[];
}

/** Why a variant was not applied; the first that applies, in this precedence order. */
export type MaskReason = "partial" | "multiallelic" | "target" | "overlap" | "otherParent" | "eg4Rule";
export type MaskedVariant = ParentalVariant & { maskReason: MaskReason };

export interface ExpectedAlleles {
  parent: string;
  empty: Allele;
  inserted: Allele[];
  /** Variants not applied to this parent (any parent). A difference here must never be called a footprint. */
  masked: MaskedVariant[];
  applied: ParentalVariant[];
}

/**
 * Populations whose parental variants carry an EG4 label besides HEG4 (Pop2, Pop3). HEG4 itself was not
 * resequenced alone there, so the HEG4-side haplotype is only trusted where HEG4 and EG4 agree (user decision
 * 2026-12-13). Decided per population, not per locus: a locus can lack EG4-labelled variants by chance.
 * tests/unit/alleles-real.test.ts checks this set against the public data.
 */
export const HEG4 = "HEG4";
export const EG4 = "EG4";

export const POPULATIONS_WITH_EG4: ReadonlySet<string> = new Set(["Pop2", "Pop3"]);
export const populationHasEg4 = (population: string) => POPULATIONS_WITH_EG4.has(population);

/** Parent rule: does this variant belong to `parent`'s haplotype? (simplicity/overlap are checked separately) */
export function isAppliedFor(v: ParentalVariant, parent: string, hasEg4: boolean): boolean {
  if (hasEg4 && parent === HEG4) return v.parents.includes(HEG4) && v.parents.includes(EG4);
  return v.parents.includes(parent);
}

interface B {
  base: string;
  gpos: number | null;
}

const isSimple = (v: ParentalVariant) => v.alts.length === 1 && v.alts[0] !== "*";
const lastPos = (v: ParentalVariant) => v.pos + v.ref.length - 1;
const describeVariant = (v: ParentalVariant) => `${v.pos}:${v.ref}>${v.alts.join(",")}[${v.parents.join("/")}]`;

function applyVariants(
  locus: Locus,
  population: string,
  parent: string,
): { bases: B[]; applied: ParentalVariant[]; masked: MaskedVariant[] } {
  const variants = locus.variantsByPopulation[population] ?? [];
  const bases: B[] = Array.from(locus.sequence, (base, i) => ({ base, gpos: locus.windowStart + i }));

  // Protected region: target (TSD for empty windows; element for reference sites, whose TSDs flank it) ±1 bp.
  const t0 = locus.windowStart + locus.targetStartInSeq - 1;
  const t1 = t0 + locus.targetLength - 1;
  const flank = locus.geometry === "inserted_window" ? TSD_LENGTH : 0;
  const p0 = t0 - flank - 1;
  const p1 = t1 + flank + 1;

  // Data check: every complete variant must match the MSU7 window (partial ones extend past the window edge).
  for (const v of variants) {
    if (v.partial) continue;
    const idx = v.pos - locus.windowStart;
    if (idx < 0 || lastPos(v) > locus.windowEnd || locus.sequence.slice(idx, idx + v.ref.length) !== v.ref)
      throw new AlleleBuildError(
        `Variant ${describeVariant(v)} does not match the MSU7 window of locus ${locus.locusId}.`,
      );
  }

  const hasEg4 = populationHasEg4(population);
  const inTarget = (v: ParentalVariant) => v.pos <= p1 && lastPos(v) >= p0;
  // Reasons that do not depend on other variants (overlap is decided among the remaining candidates).
  const soloReason = (v: ParentalVariant): MaskReason | null => {
    if (v.partial) return "partial";
    if (!isSimple(v)) return "multiallelic";
    if (inTarget(v)) return "target";
    if (isAppliedFor(v, parent, hasEg4)) return null;
    const eg4Split = hasEg4 && parent === HEG4 && v.parents.includes(HEG4) !== v.parents.includes(EG4);
    return eg4Split ? "eg4Rule" : "otherParent";
  };
  const reason = new Map<ParentalVariant, MaskReason>();
  for (const v of variants) {
    const r = soloReason(v);
    if (r) reason.set(v, r);
  }
  // Overlapping candidates cannot both be applied coherently; mask all of them. Only variants that would
  // otherwise be applied are considered, so another parent's variant is never tagged "overlap".
  const candidates = variants.filter((v) => !reason.has(v));
  const overlaps = (a: ParentalVariant, b: ParentalVariant) => a.pos <= lastPos(b) && b.pos <= lastPos(a);
  for (const v of candidates) if (candidates.some((w) => w !== v && overlaps(v, w))) reason.set(v, "overlap");
  const toApply = candidates.filter((v) => !reason.has(v));

  // Right to left so earlier window indices stay valid.
  for (const v of [...toApply].sort((a, b) => b.pos - a.pos)) {
    const idx = v.pos - locus.windowStart;
    const alt = v.alts[0]!;
    const repl: B[] = Array.from(alt, (base, k) => ({ base, gpos: k < v.ref.length ? v.pos + k : null }));
    bases.splice(idx, v.ref.length, ...repl);
  }
  const byPos = (a: ParentalVariant, b: ParentalVariant) => a.pos - b.pos;
  const applied = [...toApply].sort(byPos);
  const masked: MaskedVariant[] = variants
    .flatMap((v) => {
      const r = reason.get(v);
      return r ? [{ ...v, maskReason: r }] : [];
    })
    .sort(byPos);
  return { bases, applied, masked };
}

const indexOfGpos = (bases: B[], g: number) => {
  const i = bases.findIndex((b) => b.gpos === g);
  if (i < 0) throw new AlleleBuildError(`Genomic position ${g} not found in allele.`);
  return i;
};

const mk = (
  kind: Allele["kind"],
  label: string,
  bases: B[],
  tsd: Allele["tsd"],
  element?: Allele["element"],
  warnings: string[] = [],
): Allele => ({
  kind,
  label,
  seq: bases.map((b) => b.base).join(""),
  gpos: bases.map((b) => b.gpos),
  tsd,
  ...(element ? { element } : {}),
  warnings,
});

export function buildExpectedAlleles(
  locus: Locus,
  population: string,
  parent: string,
  mping: string,
): ExpectedAlleles {
  if (locus.geometry === "unsupported")
    throw new AlleleBuildError(locus.unsupportedReason ?? `Unsupported locus geometry at ${locus.locusId}.`);
  const { bases, applied, masked } = applyVariants(locus, population, parent);
  const g0 = locus.windowStart + locus.targetStartInSeq - 1;
  const mpingBases = (s: string): B[] => Array.from(s, (base) => ({ base, gpos: null }));

  if (locus.geometry === "empty_window") {
    if (locus.targetLength !== TSD_LENGTH)
      throw new AlleleBuildError(`Empty-site windows must have a 3-bp target (${locus.locusId}).`);
    const ts = indexOfGpos(bases, g0);
    const te = ts + TSD_LENGTH;
    const empty = mk("empty", `${parent} empty site`, bases, { start: ts, end: te });
    const inserted = (["+", "-"] as const).map((o) => {
      const el = mpingBases(o === "+" ? mping : reverseComplement(mping));
      const b = [...bases.slice(0, te), ...el, ...bases.slice(ts)];
      return mk("inserted", `${parent} with mPing (${o})`, b, { start: ts, end: te }, { start: te, end: te + el.length });
    });
    return { parent, empty, inserted, masked, applied };
  }

  // inserted_window: reference-genome site; the window already contains the element with TSDs on both sides.
  const es = indexOfGpos(bases, g0);
  const ee = es + locus.targetLength;
  if (es < TSD_LENGTH || ee + TSD_LENGTH > bases.length)
    throw new AlleleBuildError(`Window too short to hold both TSDs at ${locus.locusId}.`);
  const left = bases.slice(es - TSD_LENGTH, es).map((b) => b.base).join("");
  const right = bases.slice(ee, ee + TSD_LENGTH).map((b) => b.base).join("");
  const warnings = left === right ? [] : [`Target-site duplications differ (${left} vs ${right}).`];
  const tsd = { start: es - TSD_LENGTH, end: es };
  const inserted = mk("inserted", `${parent} with mPing (reference)`, bases, tsd, { start: es, end: ee }, warnings);
  // Excision keeps the LEFT TSD copy (assumption 5): drop element + right TSD.
  const emptyBases = [...bases.slice(0, es), ...bases.slice(ee + TSD_LENGTH)];
  const empty = mk("empty", `${parent} empty site`, emptyBases, tsd, undefined, warnings);
  return { parent, empty, inserted: [inserted], masked, applied };
}

/** Which parent's haplotype the RIL's excised allele derives from (assumption 3: both donors → HEG4 side). */
export function donorForEntry(donorParents: string[], parentHeg4: string): string {
  if (donorParents.length === 1) return donorParents[0]!;
  return donorParents.includes(parentHeg4) ? parentHeg4 : donorParents[0]!;
}
