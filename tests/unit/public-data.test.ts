import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DemosSchema, FeatureSchema, IndexEntrySchema, IndexSchema, LocusSchema, ManifestSchema, MpingSchema, RegionSchema } from "@/core/schema";

const DATA = "public/data";
const FORBIDDEN =
  /footprint_signature|footprint_status|call_status|support_reads|insertion_reads|kmer_validation|analysis_flag|dropdown_label|"student"|sheet_notes|"quality"|excised_clean|excised_mixed|siteFeatureClass|siteGenes|site_feature_class|site_genes|\d+kb_(up|down)stream|"intergenic"|\b\d+_(D|I|X)_[0-9ACGTN]/;
// Demos legitimately carry app-computed signatures (e.g. 39904173_D_14), so that one pattern is scoped to public/data.
const SIGNATURE_PATTERN = /\b\d+_(D|I|X)_[0-9ACGTN]/;
const FORBIDDEN_DEMO = new RegExp(
  FORBIDDEN.source.replace("|\\b\\d+_(D|I|X)_[0-9ACGTN]", ""),
);

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function walkJson(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walkJson(p));
    else if (name.endsWith(".json")) out.push(p);
  }
  return out;
}

const index = IndexSchema.parse(readJson(join(DATA, "index.json")));
const lociDir = join(DATA, "loci");
const locusFiles = readdirSync(lociDir)
  .filter((f) => f.endsWith(".json"))
  .sort();

describe("public data schema", () => {
  it("index.json matches schema", () => {
    expect(index.entries.length).toBeGreaterThan(0);
  });

  it("every locus file matches schema", () => {
    expect(locusFiles.length).toBeGreaterThan(0);
    const failures: string[] = [];
    for (const f of locusFiles) {
      const r = LocusSchema.safeParse(readJson(join(lociDir, f)));
      if (!r.success) failures.push(`${f}: ${r.error.message.slice(0, 300)}`);
    }
    expect(failures).toEqual([]);
  });

  it("mping.json is a 430 bp element", () => {
    const m = MpingSchema.parse(readJson(join(DATA, "mping.json")));
    expect(m.sequence).toHaveLength(430);
  });

  it("manifest.json matches schema", () => {
    expect(() => ManifestSchema.parse(readJson(join(DATA, "manifest.json")))).not.toThrow();
  });

  it("every index entry points at an existing locus file with matching locusId", () => {
    const cache = new Map<string, ReturnType<typeof LocusSchema.parse>>();
    for (const e of index.entries) {
      const p = join(lociDir, e.locusFile);
      expect(existsSync(p), `missing ${p}`).toBe(true);
      let locus = cache.get(e.locusFile);
      if (!locus) {
        locus = LocusSchema.parse(readJson(p));
        cache.set(e.locusFile, locus);
      }
      expect(locus.locusId).toBe(e.locusId);
      // Lookup must work (population may legitimately have no variants).
      const variants = locus.variantsByPopulation[e.population] ?? [];
      expect(Array.isArray(variants)).toBe(true);
    }
  });
});

describe("genome-browser region files", () => {
  const regionsDir = join(DATA, "regions");
  const regionFiles = readdirSync(regionsDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  it("one region file per locus file, each matching the strict schema and its locus", () => {
    expect(regionFiles).toEqual(locusFiles);
    const failures: string[] = [];
    for (const f of regionFiles) {
      const r = RegionSchema.safeParse(readJson(join(regionsDir, f)));
      if (!r.success) {
        failures.push(`${f}: ${r.error.message.slice(0, 300)}`);
        continue;
      }
      const locus = LocusSchema.parse(readJson(join(lociDir, f)));
      const g = r.data;
      if (g.locusId !== locus.locusId || g.chrom !== locus.chrom) failures.push(`${f}: locus mismatch`);
      if (g.site.start !== locus.siteStart || g.site.end !== locus.siteEnd) failures.push(`${f}: site mismatch`);
      if (g.regionStart > g.site.start || g.regionEnd < g.site.end) failures.push(`${f}: site outside region`);
      for (const gene of g.genes) {
        if (gene.end < g.regionStart || gene.start > g.regionEnd) failures.push(`${f}: ${gene.id} outside region`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("no region file carries the site's gene context", () => {
    const leaks = regionFiles.filter((f) => FORBIDDEN.test(readFileSync(join(regionsDir, f), "utf8")));
    expect(leaks).toEqual([]);
  });

  it("schema is strict and rejects derived or answer-like content", () => {
    const base = readJson(join(regionsDir, regionFiles[0] as string)) as Record<string, unknown>;
    expect(RegionSchema.safeParse(base).success).toBe(true);
    expect(RegionSchema.safeParse({ ...base, siteFeatureClass: "CDS" }).success).toBe(false);
    const tx = { id: "T.1", start: 10, end: 90, exons: [[10, 90]], cds: [[20, 80]], fivePrimeUtr: [[10, 19]], threePrimeUtr: [[81, 90]], introns: [] };
    const gene = { id: "G", strand: "+", start: 10, end: 90, transcripts: [tx] };
    const ok = { locusId: "Chr1:50-52", chrom: "Chr1", assembly: "MSU7", regionStart: 1, regionEnd: 100, site: { start: 50, end: 52 }, genes: [gene] };
    expect(RegionSchema.safeParse(ok).success).toBe(true);
    expect(RegionSchema.safeParse({ ...ok, genes: [{ ...gene, type: "1kb_upstream" }] }).success).toBe(false);
    expect(RegionSchema.safeParse({ ...ok, genes: [{ ...gene, strand: "." }] }).success).toBe(false);
    expect(RegionSchema.safeParse({ ...ok, genes: [{ ...gene, transcripts: [{ ...tx, intergenic: [[1, 9]] }] }] }).success).toBe(false);
    expect(RegionSchema.safeParse({ ...ok, genes: [{ ...gene, transcripts: [{ ...tx, cds: [[80, 20]] }] }] }).success).toBe(false);
    expect(RegionSchema.safeParse({ ...ok, regionStart: 60 }).success).toBe(false);
  });
});

describe("answer-leak guard", () => {
  it("no public JSON file contains answer-key content", () => {
    const files = walkJson(DATA);
    expect(files.length).toBeGreaterThan(700);
    const leaks = files.filter((f) => FORBIDDEN.test(readFileSync(f, "utf8")));
    expect(leaks).toEqual([]);
  });

  it("guard rejects a locus carrying an answer-key field", () => {
    const base = readJson(join(lociDir, locusFiles[0] as string)) as Record<string, unknown>;
    expect(LocusSchema.safeParse(base).success).toBe(true);
    const leaky = { ...base, call_status: "excised_clean" };
    expect(LocusSchema.safeParse(leaky).success).toBe(false);
    expect(FORBIDDEN.test(JSON.stringify(leaky))).toBe(true);
  });

  it("guard and schema reject the site's gene context (students work it out from the gene features)", () => {
    for (const leak of ['"siteFeatureClass": "CDS"', '"siteGenes": []', '"type": "1kb_upstream"', '"type": "5kb_downstream"', '"type": "intergenic"']) {
      expect(FORBIDDEN.test(leak), leak).toBe(true);
      expect(FORBIDDEN_DEMO.test(leak), leak).toBe(true);
    }
    const entry = index.entries[0]!;
    expect(IndexEntrySchema.safeParse(entry).success).toBe(true);
    expect(IndexEntrySchema.safeParse({ ...entry, siteFeatureClass: "CDS" }).success).toBe(false);
    expect(IndexEntrySchema.safeParse({ ...entry, siteGenes: ["LOC_A"] }).success).toBe(false);
    const feature = { type: "CDS", geneId: "LOC_A", strand: "+", startInWindow: 1, endInWindow: 9, genomeStart: 1, genomeEnd: 9 };
    for (const type of ["gene", "mRNA", "exon", "CDS", "five_prime_UTR", "three_prime_UTR", "intron"]) {
      expect(FeatureSchema.safeParse({ ...feature, type }).success, type).toBe(true);
    }
    for (const type of ["1kb_upstream", "3kb_downstream", "intergenic"]) {
      expect(FeatureSchema.safeParse({ ...feature, type }).success, type).toBe(false);
    }
  });

  it("index labels name only the line and coordinate", () => {
    for (const e of index.entries) {
      expect(e.label).toBe(`${e.line} | ${e.locusId.split("-")[0]}`);
    }
  });

  it("schema rejects inconsistent sequence length", () => {
    const base = readJson(join(lociDir, locusFiles[0] as string)) as Record<string, unknown>;
    const bad = { ...base, sequence: `${String(base.sequence)}A` };
    expect(LocusSchema.safeParse(bad).success).toBe(false);
  });
});

describe("demos manifest", () => {
  const demosPath = "public/demo/demos.json";
  it("matches schema, references real files and index entries, and has no answer-key content", () => {
    const text = readFileSync(demosPath, "utf8");
    const demos = DemosSchema.parse(JSON.parse(text)).demos;
    const ids = new Set(index.entries.map((e) => e.entryId));
    for (const d of demos) {
      expect(existsSync(join("public/demo", d.file)), d.file).toBe(true);
      expect(ids.has(d.entryId), d.entryId).toBe(true);
    }
    expect(FORBIDDEN_DEMO.test(text)).toBe(false);
    expect(FORBIDDEN_DEMO.source).not.toMatch(/\(D\|I\|X\)/);
    expect(SIGNATURE_PATTERN.test("39904173_D_14")).toBe(true);
  });

  it("does not ship the expected call or signature (they live in tests/fixtures/demo-expected.json)", () => {
    const text = readFileSync(demosPath, "utf8");
    expect(text).not.toMatch(/expectedCall|expectedSignature/);
    expect(new RegExp(SIGNATURE_PATTERN.source).test(text)).toBe(false);
  });

  it("schema is strict", () => {
    expect(DemosSchema.safeParse({ demos: [{ id: "demo-1", extra: 1 }] }).success).toBe(false);
  });
});
