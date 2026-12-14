import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AlleleBuildError,
  POPULATIONS_WITH_EG4,
  TSD_LENGTH,
  buildExpectedAlleles,
  type MaskReason,
} from "@/core/alleles";
import { IndexSchema, LocusSchema, MpingSchema, type Locus } from "@/core/schema";
import { reverseComplement } from "@/core/sequence";

// Builds expected alleles for every index entry from the committed public JSON (no private data needed).
const DATA = "public/data";
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, "utf8"));
const index = IndexSchema.parse(readJson(join(DATA, "index.json")));
const mping = MpingSchema.parse(readJson(join(DATA, "mping.json"))).sequence;
const mpingRc = reverseComplement(mping);
const loci = new Map<string, Locus>();
for (const f of readdirSync(join(DATA, "loci")).filter((x) => x.endsWith(".json")))
  loci.set(f, LocusSchema.parse(readJson(join(DATA, "loci", f))));

const hamming = (a: string, b: string) =>
  a.length !== b.length ? Infinity : Array.from(a).reduce((n, c, i) => n + (c === b[i] ? 0 : 1), 0);
const netLength = (vs: { ref: string; alts: string[] }[]) =>
  vs.reduce((s, v) => s + v.alts[0]!.length - v.ref.length, 0);

// Reads every locus file: can exceed the 5 s default on a loaded node.
describe("expected alleles on all real loci", { timeout: 30_000 }, () => {
  it("EG4 populations in the data match POPULATIONS_WITH_EG4", () => {
    const withEg4 = new Set<string>();
    for (const l of loci.values())
      for (const [pop, vs] of Object.entries(l.variantsByPopulation))
        if (vs.some((v) => v.parents.includes("EG4"))) withEg4.add(pop);
    expect([...withEg4].sort()).toEqual([...POPULATIONS_WITH_EG4].sort());
  });

  it("builds both parents' alleles for every index entry", () => {
    const failures: string[] = [];
    const unequalTsd = new Set<string>();
    const refElementNotMping = new Set<string>();
    const stats = { builds: 0, unsupported: 0, applied: 0, masked: 0 };
    // Masked-variant counts by reason (eg4Rule = masked only because of the HEG4/EG4 parent rule).
    const byReason: Record<MaskReason, number> = {
      partial: 0, multiallelic: 0, target: 0, overlap: 0, otherParent: 0, eg4Rule: 0,
    };
    for (const e of index.entries) {
      const locus = loci.get(e.locusFile);
      if (!locus) {
        failures.push(`${e.entryId}: missing locus file ${e.locusFile}`);
        continue;
      }
      for (const parent of [e.parentOther, e.parentHeg4]) {
        if (locus.geometry === "unsupported") {
          expect(() => buildExpectedAlleles(locus, e.population, parent, mping)).toThrow(AlleleBuildError);
          stats.unsupported++;
          continue;
        }
        try {
          const a = buildExpectedAlleles(locus, e.population, parent, mping);
          stats.builds++;
          stats.applied += a.applied.length;
          stats.masked += a.masked.length;
          for (const m of a.masked) byReason[m.maskReason]++;
          const delta = netLength(a.applied);
          const t = locus.targetStartInSeq - 1;
          const tsdEmpty = a.empty.seq.slice(a.empty.tsd.start, a.empty.tsd.end);
          for (const ins of a.inserted) {
            const diff = ins.seq.length - a.empty.seq.length;
            if (diff !== 433) failures.push(`${e.entryId} ${parent}: inserted − empty = ${diff}`);
            if (ins.seq.length !== ins.gpos.length) failures.push(`${e.entryId} ${parent}: gpos length`);
            const el = ins.element!;
            const elSeq = ins.seq.slice(el.start, el.end);
            const after = ins.seq.slice(el.end, el.end + TSD_LENGTH);
            if (after !== tsdEmpty) failures.push(`${e.entryId} ${parent}: ${after} after element ≠ TSD ${tsdEmpty}`);
            if (locus.geometry === "empty_window") {
              const want = ins === a.inserted[0] ? mping : mpingRc;
              if (elSeq !== want) failures.push(`${e.entryId} ${parent}: element ≠ mPing (${ins.label})`);
            } else if (elSeq !== mping && elSeq !== mpingRc) {
              // Reference-genome mPing copies may carry SNPs (7 loci differ by 1 bp at time of writing).
              refElementNotMping.add(locus.locusId);
              const d = Math.min(hamming(elSeq, mping), hamming(elSeq, mpingRc));
              if (d > 2) failures.push(`${e.entryId} ${parent}: reference element ${d} bp from mPing`);
            }
          }
          if (locus.geometry === "empty_window") {
            if (a.empty.seq.length !== locus.sequence.length + delta)
              failures.push(`${e.entryId} ${parent}: empty length ≠ window + applied net change`);
            if (tsdEmpty !== locus.sequence.slice(t, t + TSD_LENGTH))
              failures.push(`${e.entryId} ${parent}: TSD ${tsdEmpty} ≠ window target`);
            if (a.inserted.length !== 2) failures.push(`${e.entryId} ${parent}: expected 2 orientations`);
          } else {
            if (a.inserted[0]!.seq.length !== locus.sequence.length + delta)
              failures.push(`${e.entryId} ${parent}: inserted length ≠ window + applied net change`);
            if (tsdEmpty !== locus.sequence.slice(t - TSD_LENGTH, t))
              failures.push(`${e.entryId} ${parent}: left TSD ${tsdEmpty} ≠ window`);
            if (a.empty.gpos[a.empty.tsd.start] !== locus.windowStart + t - TSD_LENGTH)
              failures.push(`${e.entryId} ${parent}: left TSD gpos`);
            if (a.empty.warnings.length > 0) unequalTsd.add(locus.locusId);
          }
        } catch (err) {
          failures.push(`${e.entryId} ${parent}: ${(err as Error).message}`);
        }
      }
    }
    const refLoci = new Set(index.entries.filter((e) => loci.get(e.locusFile)?.geometry === "inserted_window").map((e) => e.locusId));
    console.log(
      `[alleles-real] ${JSON.stringify(stats)}; masked by reason ${JSON.stringify(byReason)}; ` +
        `reference loci whose element ≠ mPing/revcomp: ${refElementNotMping.size}; reference loci with unequal TSDs: ${unequalTsd.size}/${refLoci.size}` +
        (unequalTsd.size ? ` (${[...unequalTsd].sort().join(", ")})` : ""),
    );
    expect(failures.slice(0, 20)).toEqual([]);
    expect(stats.builds).toBeGreaterThan(6000);
  });
});
