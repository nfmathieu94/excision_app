// Zod schemas for the scrubbed public data under public/data/.
// All objects are strict: unexpected keys (e.g. leaked answer-key fields) fail validation.
import { z } from "zod";

const DNA = /^[ACGTN]+$/;

export const VariantSchema = z
  .object({
    pos: z.number().int().positive(),
    ref: z.string().regex(DNA),
    alts: z.array(z.string().regex(/^([ACGTN]+|\*)$/)),
    parents: z.array(z.string()).min(1),
    partial: z.boolean(),
  })
  .strict();

/** Gene-model feature types only. Derived classes (1kb_upstream, intergenic, ...) would tell students where the
 * site sits relative to genes, which they must work out themselves; scripts/prep_data.py drops them. */
export const GENE_MODEL_TYPES = ["gene", "mRNA", "exon", "CDS", "five_prime_UTR", "three_prime_UTR", "intron"] as const;

export const FeatureSchema = z
  .object({
    type: z.enum(GENE_MODEL_TYPES),
    geneId: z.string().min(1),
    strand: z.enum(["+", "-"]),
    startInWindow: z.number().int(),
    endInWindow: z.number().int(),
    genomeStart: z.number().int(),
    genomeEnd: z.number().int(),
  })
  .strict();

export const LocusSchema = z
  .object({
    assembly: z.literal("MSU7"),
    chrom: z.string().min(1),
    features: z.array(FeatureSchema),
    geometry: z.enum(["empty_window", "inserted_window", "unsupported"]),
    locusId: z.string().min(1),
    sequence: z.string().regex(DNA),
    siteEnd: z.number().int(),
    siteStart: z.number().int(),
    targetLength: z.number().int().nonnegative(),
    targetStartInSeq: z.number().int(),
    unsupportedReason: z.string().nullable(),
    variantsByPopulation: z.record(z.string(), z.array(VariantSchema)),
    windowEnd: z.number().int(),
    windowStart: z.number().int(),
  })
  .strict()
  .superRefine((l, ctx) => {
    const expected = l.windowEnd - l.windowStart + 1;
    if (l.sequence.length !== expected) {
      ctx.addIssue({
        code: "custom",
        message: `sequence length ${l.sequence.length} != windowEnd - windowStart + 1 (${expected})`,
        path: ["sequence"],
      });
    }
  });

/** 1-based inclusive [start, end] interval. */
const IntervalSchema = z
  .tuple([z.number().int().positive(), z.number().int().positive()])
  .refine(([s, e]) => s <= e, { message: "interval start > end" });

export const TranscriptSchema = z
  .object({
    id: z.string().min(1),
    start: z.number().int().positive(),
    end: z.number().int().positive(),
    exons: z.array(IntervalSchema),
    cds: z.array(IntervalSchema),
    fivePrimeUtr: z.array(IntervalSchema),
    threePrimeUtr: z.array(IntervalSchema),
    introns: z.array(IntervalSchema),
  })
  .strict();

export const RegionGeneSchema = z
  .object({
    id: z.string().min(1),
    strand: z.enum(["+", "-"]),
    start: z.number().int().positive(),
    end: z.number().int().positive(),
    transcripts: z.array(TranscriptSchema),
  })
  .strict();

/** public/data/regions/<locus>.json: whole MSU7 gene models around a site (genome browser). Gene-model structure
 * only: nothing here says where the site sits relative to the genes (students work that out). */
export const RegionSchema = z
  .object({
    locusId: z.string().min(1),
    chrom: z.string().min(1),
    assembly: z.literal("MSU7"),
    regionStart: z.number().int().positive(),
    regionEnd: z.number().int().positive(),
    site: z.object({ start: z.number().int().positive(), end: z.number().int().positive() }).strict(),
    genes: z.array(RegionGeneSchema),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (!(r.regionStart <= r.site.start && r.site.start <= r.site.end && r.site.end <= r.regionEnd)) {
      ctx.addIssue({ code: "custom", message: "site must lie inside [regionStart, regionEnd]", path: ["site"] });
    }
  });

export const IndexEntrySchema = z
  .object({
    entryId: z.string().min(1),
    label: z.string(),
    population: z.string().min(1),
    line: z.string().min(1),
    locusId: z.string().min(1),
    locusFile: z.string().min(1),
    parentOther: z.string(),
    parentHeg4: z.string(),
    donorParents: z.array(z.string()).min(1),
    siteSource: z.string(),
  })
  .strict();

export const IndexSchema = z
  .object({
    assembly: z.literal("MSU7"),
    entries: z.array(IndexEntrySchema),
  })
  .strict();

export const MpingSchema = z
  .object({
    name: z.literal("mPing"),
    length: z.literal(430),
    sequence: z.string().regex(/^[ACGT]{430}$/),
  })
  .strict();

export const ManifestSchema = z
  .object({
    assembly: z.literal("MSU7"),
    dataVersion: z.string().min(1),
    inputs: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
  })
  .strict();

export const DemoSchema = z
  .object({
    id: z.string().regex(/^demo-\d+$/),
    file: z.string().regex(/^demo-\d+-[A-Za-z0-9_]+-[A-Za-z0-9_-]+-[FR]\.ab1$/),
    entryId: z.string().min(1),
    direction: z.enum(["F", "R"]),
    title: z.string().min(1),
    description: z.string().min(1),
    lesson: z.string().min(1),
  })
  .strict();

export const DemosSchema = z.object({ demos: z.array(DemoSchema).min(1) }).strict();

export type Demo = z.infer<typeof DemoSchema>;
export type ParentalVariant = z.infer<typeof VariantSchema>;
export type Feature = z.infer<typeof FeatureSchema>;
export type Locus = z.infer<typeof LocusSchema>;
export type IndexEntry = z.infer<typeof IndexEntrySchema>;
export type Region = z.infer<typeof RegionSchema>;
export type RegionGene = z.infer<typeof RegionGeneSchema>;
export type Transcript = z.infer<typeof TranscriptSchema>;
