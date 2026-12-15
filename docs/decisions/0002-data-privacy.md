# 0002 Data privacy: public/private split

- **Date:** 2026-12-14 (decision made 2026-12-13; site gene context made private 2026-12-15)
- **Status:** accepted

## Decision
`scripts/prep_data.py` turns the git-ignored `input/` tables into two outputs:

| Output | Location | In git? |
|---|---|---|
| Scrubbed public data: `index.json`, `loci/<locus>.json`, `regions/<locus>.json`, `mping.json`, `manifest.json` | `public/data/` | yes |
| Private answer key: `answer_key.json` | `private/` | no (git-ignored) |

## Public vs private
- **Public** (students need it to pick a site and align): population, line, parents, donor parents, locus
  geometry, MSU7 window sequence, parental variants, and gene-model features only (`gene`, `mRNA`, `exon`, `CDS`,
  `five_prime_UTR`, `three_prime_UTR`, `intron`). Index labels are `line | chrom:site_start` only.
- **Private** (answer columns, `ANSWER_COLS` in `prep_data.py`): `call_status`, `quality`, `support_reads`,
  `insertion_reads`, `footprint_status`, `footprint_signature`, `footprint_net_indel_bp`, `kmer_validation`,
  `analysis_flag`, `in_cohort`, `expected_excised_bp`, `lines_excised_at_locus`, and `dropdown_label` (it embeds
  the footprint and quality), `site_feature_class` and `site_genes`.
- **Genome-browser regions are public** (`regions/<locus>.json`, added 2026-12-15): whole MSU7 gene models
  (gene > mRNA > exon/CDS/UTR/intron) overlapping site ± 10 kb, read from the full annotation GFF with derived
  window types skipped. They describe genes only, never the site's class; `RegionSchema` is strict. Also private: student names and sheet notes
  from the traces table.
- **Site gene context is private (user decision, 2026-12-15).** Students must work out where a site lies relative
  to genes (CDS, intron, UTR, N kb up/downstream, intergenic) from the gene-model features. So
  `site_feature_class`/`site_genes` go only to the answer key, and derived feature rows (`1kb_upstream` …
  `5kb_downstream`, `intergenic`) are dropped from `loci/*.json` (`GENE_MODEL_TYPES` in `prep_data.py`; the run log
  counts the dropped rows). The UI says only "Where is this site relative to genes? You'll find out in the genome
  view."
- The app never sees an answer; it computes its own call. Students record theirs before the reveal (see 0004).
- **What the JS bundle does contain (2026-12-15):** the location *rule* and its vocabulary (`src/core/location.ts`,
  `locationAnswer.ts`: category names, labels, explanation templates). A determined student could run the rule
  on the public gene models; that is the same evidence the browser shows. No per-site answer (class, gene,
  footprint) ships: the app computes the location only when the student submits (checked: built `dist/` has no
  answer-key fields).

## Student work and reports (2026-12-15)
- Per-site work autosaves in the student's own browser only (`localStorage` key `mping-excision-explorer:work:v1`,
  `src/core/persistence.ts`). Stored: file name, SHA-256, sample name, base count, demo id, orientation, trim,
  settings, troubleshooting log, alignment excerpt text, interpretation/location answer states, the location
  explanation shown at the reveal, name/section typed in the report view, last site. Never trace contents or
  chromatogram images. "Clear my work" (footer, confirm first) removes it. Nothing is uploaded.
- Reports (`src/core/report.ts`) contain only what the student saw or did: the app's answers appear only after
  their reveal (`parseReport` rejects a file with an app answer on an unrevealed section). Reports from demo traces
  are marked `example: true` and "Example — not your data".
- Evidence is frozen at the reveal (2026-12-15 review): the trim, settings, orientation and alignment excerpt a
  footprint call was made on are kept as they were at the reveal; later changes show in the app ("current analysis")
  but not in the report. Reopening a saved read restores its trim, settings, troubleshooting log and chosen strand.
- Two tabs: every save re-reads storage and merges (`mergeWork`): per read and per site location the furthest state
  wins (phase, then number of recorded actions), so a revealed or finished answer is never downgraded; a `storage`
  event listener takes in the other tab's further answers. Work from a newer app version is never overwritten.
- **Integrity is advisory.** This is client-side data the student controls: "Clear my work", a private window, a
  new browser or editing storage all allow a fresh start, and a report JSON can be hand-edited (the schema rejects
  inconsistent files, e.g. a stored agreement that contradicts the calls, but cannot prove authorship). The
  lock-after-reveal is a teaching aid, not an exam control.
- Re-opening a saved report is read-only: it never touches the live work or storage. Files over 5 MB are refused
  before reading; reports hold at most 50 reads.

## Guard
- `tests/unit/public-data.test.ts` fails if `public/data` contains signatures, call statuses, student names or
  sheet notes, or (also in `public/demo`) `siteFeatureClass`, `siteGenes`, `Nkb_upstream/downstream` or
  `"intergenic"`.
- `src/core/schema.ts`: `IndexEntrySchema` is strict without the gene-context fields; `FeatureSchema.type` is an
  enum of the 7 gene-model types, so a derived type cannot re-enter public data.
- `.gitignore` excludes `input`, `/private`, `results/`, `logs/`. `tests/private/` holds committed tests that only
  run where `input/` exists (skipped in CI).

## Demo traces
- 7 AB1 files in `public/demo/` with `demos.json` (id, file, entry, title, description, lesson — titles and
  lessons are rendered only after the student submits). The user approved publishing these files on 2026-12-14.
- Expected calls/signatures live only in `tests/fixtures/demo-expected.json`; a guard test fails if they appear in
  `demos.json`. They drive Vitest (`tests/unit/demos.test.ts`) and Playwright.
- The AB1 copies keep instrument metadata (plate/run names, run dates, instrument serial); the owner/user code
  fields (`User1`, `CTOw1`) were blanked to `xxx` on 2026-12-14 at the user's request (originals untouched).
- Student file names are not part of the demo metadata.

## Consequences
- Regenerating data needs private `input/`: `pixi run prep-data` (refuses to overwrite changed outputs without
  `--force`).
- Repo visibility is safe either way: private data never enters git.
