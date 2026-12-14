# mPing Excision Explorer — Design

- **Date:** 2026-12-13
- **Status:** Approved (brainstorming session 2026-12-11 → 2026-12-13)
- **Audience:** first-year genetics students validating candidate mPing excisions in rice RILs by Sanger sequencing.
- **Deployment:** static site on GitHub Pages; fully client-side; no backend, no login.

## Purpose

Make it easy for students to run the Sanger-analysis pipeline and see clear visualizations, while leaving the
**interpretation and troubleshooting to the student**. The app produces evidence; the student makes the call.

## Decisions

| # | Decision | Choice |
|---|---|---|
| 1 | Data exposure | Public site ships only what students need. Answer columns (`footprint_signature`, `call_status`, `quality`, read support, `analysis_flag`) and student names/notes stay in a private, git-ignored answer key. |
| 2 | Trace input | Students open their own AB1 files locally (never uploaded). Site also ships 3–6 public demo traces ("Try an example"). |
| 3 | mPing sequence | Single canonical 430-bp mPing. |
| 4 | Parental alleles | MSU7 window with each parent's listed variants (`parent_variants_in_window`) applied. Real parental traces, when available, are compared to these and mismatches are shown, never silently corrected. |
| 5 | Genomic context | Custom SVG gene diagram per window from `excision_app_window_features_v1.tsv`. No JBrowse. |
| 6 | Multiple alignment | MUSCLE 5.1.0 via Biowasm/Aioli, self-hosted WASM, run in a Web Worker. Visual comparison only; classification uses pairwise alignment. |
| 7 | Interpretation model | Student records own call + justification **before** the app's automatic call is revealed; disagreements must be reconciled. Report records both. |

## Inputs (in `input/`, git-ignored)

- `excision_data/excision_app_sites_v1.tsv` — 3,077 line × site calls, 726 loci (dropdown source + private answers).
- `excision_data/excision_app_windows_v1.fa` — MSU7 window per locus (~1,003 bp; 1,430 bp for reference-genome sites).
- `excision_data/excision_app_window_features_v1.tsv` — GFF features clipped to windows.
- `excision_data/sanger_traces_v1.tsv` — 288 AB1 traces → line × locus with expected status.
- `sanger_traces/` — AB1 files (the "Copy of …Repeat_R" folder is byte-identical; skip).
- mPing: `Burst_Dynamics_paper1/inputs/external/relocate2_raw_workflow/lib/mping.fa` (RelocaTE2 library, 430 bp).
  Verified identical to `te_reference_library/mPing_Ping_Pong.fa` mPing entry and to the MSU7 reference copy at
  Chr1:24779771-24780200 (reverse complement; TSD `TAA` both sides). Copied into the repo with provenance note.

Verified allele-size conventions:
- `nonreference`: window = empty site; inserted allele = +433 bp (430 mPing + one extra TSD copy).
- `reference_genome`: window contains the element (`site_start..site_end` = element span); precise excision = −433 bp.
- `adjacent_pair`: 14 calls; handled explicitly (to be specified in the implementation plan, not assumed).

## Architecture

Single Vite + React + TypeScript app. Analysis code lives in `src/core/` with no React imports (enforced by lint).

```text
pixi.toml             # nodejs 22, pnpm, python; all tasks via `pixi run <task>`
scripts/prep_data.py  # input/ → public/data/*.json (scrubbed) + private answer key
src/core/             # abif parser, trimming, revcomp, pairwise alignment, allele builder, classifier
src/workers/          # pairwise alignment + MUSCLE (Aioli) off the main thread
src/ui/               # wizard, chromatogram canvas, alignment + MSA views, gene SVG, report
public/data/          # locus index + one JSON per locus (lazy-loaded)
public/demo/          # demo AB1 traces + expected calls (public)
public/wasm/          # self-hosted Biowasm MUSCLE 5.1.0
tests/                # vitest (core), playwright (e2e on demos), private/ (skipped in CI)
docs/                 # ADRs, coordinate conventions, progress notes
```

Alternatives rejected: pnpm monorepo (more tooling than needed); Rust/WASM core (TS alignment of ~1.4 kb × 900 bp
is milliseconds in a worker).

## Data model and coordinates

- 1-based, inclusive coordinates (matches GFF, sites table, samtools). Every manifest and report records
  `assembly: "MSU7"`.
- Per-locus JSON: window sequence, target offset/length, `site_source`, parents and `donor_parents`, parental
  variants, gene features. mPing stored once.
- Expected alleles per parent: `empty` and `inserted`, built from the window plus that parent's variants, with mPing
  inserted (non-reference) or removed with one TSD copy (reference-genome) in the correct orientation.

## Analysis pipeline (`src/core`)

1. **Parse AB1:** base calls, four trace channels, quality values, peak positions. Inputs never modified; SHA-256
   recorded.
2. **Trim:** Mott algorithm (Q20) by default; student-adjustable on the chromatogram.
3. **Orient + align:** read and reverse complement vs each expected allele; local affine-gap alignment; best
   orientation/allele wins.
4. **Classify** in the junction window (TSD ± 20 bp) vs the expected empty site: precise excision, insertion
   footprint, deletion footprint, complex footprint, unchanged insertion, inconclusive.
5. **Inconclusive guards:** < 30 good bp anchored on either side of the junction; any junction base < Q20;
   secondary peak > 30 % of primary (mixed trace); flank identity < 95 %. Differences matching a known parental
   variant are labelled as such, never as footprints.
6. **Footprint notation** matches the pipeline (`pos_D_n`, `pos_I_seq`, `pos_X_base`, MSU7 coordinates) for direct
   concordance checks.
7. **Multiple alignment:** MUSCLE aligns the selected reads + expected alleles. Shown for comparison; when gap
   placement in the TSD region differs from the pairwise alignment, the UI points it out as an alignment-ambiguity
   teaching moment.

All thresholds live in one typed config object, exposed in a collapsed Advanced panel.

## Student interpretation and troubleshooting

The app provides evidence; the student interprets.

- Troubleshooting tools always available: adjust trim, flip orientation, show secondary peaks, edit a base call
  (logged; original file untouched), choose which reads enter the MSA.
- Workflow order: evidence → **student records own call + justification** → automatic call revealed → if they
  disagree, student reconciles ("which evidence supports each call?").
- Report records student call, automatic call, reconciliation, edits and overrides.

## User workflow

1. Select population → line → locus.
2. Open AB1 files (RIL + parents) or "Try an example".
3. Inspect and trim on the chromatogram.
4. Pairwise alignment with junction highlighted; MUSCLE MSA of reads + expected alleles.
5. Student records interpretation.
6. Automatic call revealed; reconcile.
7. Gene diagram with plain-language location ("in an intron of LOC_…").
8. Guided questions.
9. Export report.

## Report

Printable HTML/PDF + JSON: app version, data version, assembly, input filenames + SHA-256, trims, parameters,
base edits, student call, automatic call, reconciliation, answers.

## Validation

- **Private concordance (cluster only):** all traces with known calls (160 `excised_clean`, 22 `excised_mixed`).
  Report agreement of footprint signatures; mixed and low-quality traces should be inconclusive, not wrong.
- **Negative control:** no `inserted` traces exist on current plates. Use a synthetic chromatogram from an inserted
  allele and a reference-genome site until parental traces arrive.
- **Public:** demo traces with known calls drive Vitest and Playwright in CI.

## Tooling and CI

- pixi manages Node 22, pnpm and Python; `pixi run dev | test | e2e | build | prep-data`.
- GitHub Actions with `prefix-dev/setup-pixi` (same environment as the cluster):
  - `ci.yml` (PR + push): lint, typecheck, Vitest, build, Playwright, public-JSON schema check.
  - `deploy.yml` (`main`): build and deploy to Pages; Vite `base` = repo name.
- Every feature in its own git worktree; test-first.

## Milestones

| # | Deliverable |
|---|---|
| 0 | Scaffolding, pixi/pnpm, CI green on empty app, data-prep script + JSON schema |
| 1 | AB1 parser + chromatogram canvas (tested on real traces) |
| 2 | Allele builder + pairwise alignment in a worker |
| 3 | Classifier + inconclusive guards + private concordance report |
| 4 | Vertical slice: one locus from dropdown to student call → reveal; Playwright on demos |
| 5 | MUSCLE MSA view, gene SVG, guided questions, report export |
| 6 | First Pages deploy, docs |

Milestones 0–4 = the initial vertical slice.

## Open items (resolve in implementation plan)

- Handling of the 14 `adjacent_pair` calls.
- Which demo traces to publish (one clean excision, one footprint, one bad trace; synthetic insertion control).
- Repo visibility on GitHub (design is safe either way: private data never enters git).
