import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { siteLocation } from "@/core/location";
import { IndexSchema, RegionSchema, type Region } from "@/core/schema";

// Private concordance: the app's site location (from public gene models) vs the pipeline's site_feature_class and
// site_genes (git-ignored answer key). Skips (CI) when the key is missing. Key resolution as in
// signature-real.test.ts.
//
// Result (2026-12-15, first run): 3,077 / 3,077 entries agree on the class, and the app's gene is in site_genes
// for every entry with a gene. No rule adjustments were needed; the tie rules in src/core/location.ts were read
// off the pipeline's site_feature_types before coding, not tuned to this test.
const EXPECTED_DISAGREEMENTS = 0;
const EXPECTED_GENE_MISSES = 0;

function answerKeyPath(): string | undefined {
  const c = [process.env.MPING_ANSWER_KEY, "private/answer_key.json"];
  if (existsSync("input")) c.push(join(dirname(realpathSync("input")), "private", "answer_key.json"));
  return c.find((p): p is string => !!p && existsSync(p));
}
const KEY = answerKeyPath();

type Answer = { site_feature_class: string; site_genes: string };

describe.skipIf(!KEY)("site location vs pipeline site_feature_class (private)", () => {
  // Read lazily: describe bodies run during collection even when skipped.
  const answers = KEY ? (JSON.parse(readFileSync(KEY, "utf8")) as { entries: Record<string, Answer> }).entries : {};
  const index = KEY ? IndexSchema.parse(JSON.parse(readFileSync("public/data/index.json", "utf8"))) : { entries: [] };
  const regions = new Map<string, Region>();
  const rows = index.entries.map((e) => {
    let r = regions.get(e.locusFile);
    if (!r) {
      r = RegionSchema.parse(JSON.parse(readFileSync(join("public/data/regions", e.locusFile), "utf8")));
      regions.set(e.locusFile, r);
    }
    const a = answers[e.entryId];
    const app = siteLocation(r, r.site);
    return { entryId: e.entryId, app, pipeline: a?.site_feature_class, genes: (a?.site_genes ?? "").split(";").filter(Boolean) };
  });

  it("covers every index entry", () => {
    expect(rows.length).toBe(3077);
    expect(rows.filter((r) => r.pipeline === undefined).map((r) => r.entryId)).toEqual([]);
  });

  it("agrees with the pipeline class (disagreements pinned)", () => {
    const byCat: Record<string, [number, number]> = {};
    const bad: string[] = [];
    for (const r of rows) {
      const c = (byCat[r.pipeline!] ??= [0, 0]);
      c[1]++;
      if (r.app.category === r.pipeline) c[0]++;
      else bad.push(`${r.entryId}: app ${r.app.category} (${r.app.geneId ?? "-"}, ${r.app.distanceBp ?? "-"} bp) vs pipeline ${r.pipeline}`);
    }
    console.log(
      `[location concordance] ${rows.length - bad.length}/${rows.length} agree; by pipeline class: ` +
        Object.entries(byCat)
          .sort()
          .map(([k, [ok, n]]) => `${k} ${ok}/${n}`)
          .join(", "),
    );
    expect(bad.slice(0, 20)).toEqual(bad.slice(0, EXPECTED_DISAGREEMENTS));
    expect(bad.length).toBe(EXPECTED_DISAGREEMENTS);
  });

  it("the app's gene is one of the pipeline's site_genes", () => {
    const withGene = rows.filter((r) => r.app.geneId);
    const misses = withGene.filter((r) => !r.genes.includes(r.app.geneId!)).map((r) => `${r.entryId}: ${r.app.geneId} not in ${r.genes.join(";")}`);
    expect(withGene.length).toBe(rows.filter((r) => r.pipeline !== "intergenic").length);
    expect(misses.length, misses.slice(0, 10).join("\n")).toBe(EXPECTED_GENE_MISSES);
  });

  it("intergenic sites have no genes in the pipeline either", () => {
    const odd = rows.filter((r) => r.app.category === "intergenic" && r.genes.length > 0).map((r) => r.entryId);
    expect(odd).toEqual([]);
  });
});
