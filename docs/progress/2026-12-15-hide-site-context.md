# 2026-12-15 Hide site gene context (branch fix/hide-site-context)

## Purpose
User decision: students work out where an mPing excision site lies relative to genes. The app and public files
must not say (see `docs/decisions/0002-data-privacy.md`).

## What changed
- `scripts/prep_data.py`: `site_feature_class`, `site_genes` moved to the private answer key; labels are
  `line | chrom:site_start` (e.g. `RIL10 | Chr2:27685185`); feature rows kept only for `GENE_MODEL_TYPES`
  (1562 derived rows dropped and logged).
- Regenerated `public/data`: `index.json` + 644 of 726 locus files changed.
- `src/core/schema.ts`: strict index entry without the two fields; feature `type` enum of 7 gene-model types;
  `strand` is `+`/`-` (`.` only occurred on `intergenic` rows); `geneId` non-empty.
- `LocusPicker.tsx`: "Where in the genome" shows a neutral sentence; `describeGeneContext` deleted.
- Leak guard: `public-data.test.ts` forbids `siteFeatureClass|siteGenes|\d+kb_(up|down)stream|"intergenic"` in
  `public/data` and `public/demo`. Demo titles/lessons had no gene-context wording.

## Leak grep (public/data + public/demo, files with a match)
| pattern | before | after |
|---|---|---|
| `siteFeatureClass` | 1 (3077 hits) | 0 |
| `siteGenes` | 1 (3077 hits) | 0 |
| `[0-9]+kb_(up\|down)stream` | 596 (6122 hits) | 0 |
| `"intergenic"` | 71 (252 hits) | 0 |

## Commands
```bash
pixi run pytest                 # red first: 5 failed; then 29 passed
pixi run prep-data --force      # refuses without --force (645 outputs differ) — expected
pixi run check && pixi run build
PW_PORT=4195 pixi run e2e
grep -rlE 'siteFeatureClass|siteGenes|[0-9]+kb_(up|down)stream|"intergenic"' public/data public/demo dist | wc -l   # 0
```

## Next
- Mini genome browser draws the gene-model features; students interpret them.
- The m4 open question on `Nkb_upstream` wording is moot (wording removed).
