# 0002 Data privacy: public/private split

- **Date:** 2026-12-14 (decision made 2026-12-13)
- **Status:** accepted

## Decision
`scripts/prep_data.py` turns the git-ignored `input/` tables into two outputs:

| Output | Location | In git? |
|---|---|---|
| Scrubbed public data: `index.json`, `loci/<locus>.json`, `mping.json`, `manifest.json` | `public/data/` | yes |
| Private answer key: `answer_key.json` | `private/` | no (git-ignored) |

## Public vs private
- **Public** (students need it to pick a site and align): population, line, parents, donor parents, locus
  geometry, MSU7 window sequence, parental variants, gene features, site feature class and genes.
- **Private** (answer columns, `ANSWER_COLS` in `prep_data.py`): `call_status`, `quality`, `support_reads`,
  `insertion_reads`, `footprint_status`, `footprint_signature`, `footprint_net_indel_bp`, `kmer_validation`,
  `analysis_flag`, `in_cohort`, `expected_excised_bp`, `lines_excised_at_locus`, and `dropdown_label` (it embeds
  the footprint and quality). Also private: student names and sheet notes from the traces table.
- The app never sees an answer; it computes its own call. Students record theirs before the reveal (see 0004).

## Guard
- `tests/unit/public-data.test.ts` fails if `public/data` contains signatures, call statuses, student names or
  sheet notes.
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
