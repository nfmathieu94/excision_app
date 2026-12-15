# Genome browser part 1: region data + site location rule

- **Entry:** 2026-12-14 15:47 (branch `feat/genome-browser`)
- **Purpose:** data and pure logic for the genome-context browser (plan: `docs/plans/2026-12-15-genome-browser.md`,
  sections Data and Core). No UI yet.

## Status
- `scripts/prep_data.py` writes `public/data/regions/<locus>.json` (726 files, 2.0 MB; whole gene models overlapping
  site ± 10 kb, clipped to the chromosome via `MSU_r7.fa.fai`). Run: ~13 s, 268 MB RSS. 6 regions have no genes.
  - Correction (2026-12-14 review): the GFF is read once, but gene/mRNA/child rows are held in memory for every
    chromosome that has a locus (hence ~268 MB), then genes are assigned to regions; it is not per-locus binning
    while streaming as the plan says. Fine at this size; revisit if the annotation grows.
- `src/core/schema.ts`: strict `RegionSchema`; `tests/unit/public-data.test.ts` validates every region file and runs
  the leak guard over them.
- `src/core/location.ts`: `siteLocation(region, site)`; rule and tie rules documented in the module header.
- Private concordance (`tests/private/location-real.test.ts`): **3,077 / 3,077** entries agree with the pipeline's
  `site_feature_class`; app gene ∈ `site_genes` for every non-intergenic entry. No rule adjustments.

## Commands
```bash
pixi run prep-data            # add --force only after checking what would change
pixi run check                # lint + typecheck + vitest (incl. private tests if the key exists) + pytest
pixi run pnpm exec vitest run tests/private/location-real.test.ts --reporter=verbose   # prints per-class counts
```

## Decisions / logic
- Pipeline vocabulary (answer key): CDS, five_prime_UTR, three_prime_UTR, intron, 1kb..5kb_upstream/downstream,
  intergenic (`exon` never occurs: every exon is CDS or UTR in MSU7, but the rule keeps it for non-coding models).
- Tie rules read from the sites table (`site_feature_types` → `site_feature_class`): smaller bin wins over
  direction; same bin → upstream beats downstream; exon/intron boundary → exon-side feature.
- Mutation check: flipping the up/down tie → 88 disagreements; bin = floor(d/1000)+1 instead of ceil → 2. Both
  rules are therefore pinned by real data.
- Transcripts in a region are ordered by id (isoform order); genes by (start, end, id). Region JSON is one gene per
  line (compact) to keep size down while staying diffable.
- `manifest.json` now also records the GFF and fai hashes.

## Issues
- `tests/unit/alleles-real.test.ts` (pre-existing) once exceeded vitest's 5 s default timeout in a full
  `pixi run check` (5.1 s); passed on reruns. Consider a longer timeout for that test.

## Next
- `src/ui/GenomeBrowser.tsx` and the record → reveal UI (plan section UI), then e2e.
