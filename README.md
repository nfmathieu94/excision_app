# mPing Excision Explorer

A browser app for students who sequenced mPing excision sites in rice recombinant inbred lines (RILs). The student
picks a RIL and site, opens the Sanger `.ab1` trace (or a built-in example), inspects the chromatogram, aligns it
to the expected alleles, records their own call, and only then sees the app's automatic call
(precise excision, insertion/deletion/complex footprint, unchanged insertion, or inconclusive). Runs entirely in the
browser; traces are never uploaded. Genome assembly: MSU7.

Live site: https://nfmathieu94.github.io/excision_app/

Status: v0.1.0, vertical slice done (milestones 0-4). Not yet a finished teaching tool; see Status below.

## Quick start

Needs [pixi](https://pixi.sh). It provides Node 22, pnpm and Python 3.12.

```bash
pixi run install    # pnpm install --frozen-lockfile
pixi run dev        # Vite dev server
pixi run check      # lint + typecheck + vitest + pytest
pixi run e2e        # Playwright (Chromium)
pixi run build      # production build into dist/
```

`pixi run check` includes `tests/private/*`, which only run where the private `input/` folder exists.

## Input and limits

- Input: AB1 files from Sanger sequencing across a known mPing site (one read per file; forward or reverse).
- Coordinates: MSU7, 1-based inclusive in data and output (see `docs/decisions/0003-coordinates.md`).
- The app is deliberately cautious: many real reads come back inconclusive (low quality, mixed peaks, read stops
  short, known parental variant nearby). On 182 linked traces, 37 got a call, 145 did not.
- Does not call heterozygous samples, the 9-bp-target site (Chr3:3872634-3872642), or unsupported geometries.

## Regenerating data

Needs the private, git-ignored `input/` tables (not in this repo).

```bash
pixi run prep-data                # input/ -> public/data/ (committed) + private/answer_key.json (ignored)
pixi run prep-data -- --force     # overwrite changed outputs
```

Public JSON holds no answers or student names; a test enforces it (`docs/decisions/0002-data-privacy.md`).

## Private concordance (cluster only)

Compares app calls with the pipeline answer key. Needs `input/` and `private/`.

```bash
pixi run concordance              # -> results/concordance/<date>/{summary.md,per_trace.tsv}
pixi run concordance -- --force   # overwrite today's output
```

## Deploy

Push to `main`: `.github/workflows/deploy.yml` builds with `VITE_BASE=/<repo>/` and publishes to GitHub Pages.
`ci.yml` runs lint, typecheck, vitest, pytest, build and Playwright on pull requests and `main`.

## Layout

```text
src/core/       pure TypeScript science (no React; lint-enforced): abif, trim, align, alleles, events, classify
src/workers/    Web Worker running the analysis
src/ui/         seven-step student workflow, chromatogram canvas
public/data/    scrubbed locus JSON (committed)
public/demo/    7 demo traces + expected calls
scripts/        prep_data.py, concordance.ts
tests/          unit (vitest), e2e (Playwright), python, private (needs input/)
docs/           decisions, plans, progress notes
```

## Docs

- `docs/decisions/0001-architecture.md`, `0002-data-privacy.md`, `0003-coordinates.md`, `0004-classification.md`
- `docs/plans/2026-12-13-mping-excision-explorer-design.md` (design), `2026-12-13-vertical-slice-m0-m4.md` (plan)
- `docs/progress/` dated milestone notes (latest: `2026-12-14-m4.md`)

## Status

Vertical slice done: data prep, AB1 parser, chromatogram, alignment, classifier, guided workflow, demos, CI.
Per-site report: print view (Print → Save as PDF) and a re-openable JSON (`src/core/report.ts`); work autosaves in
the browser only (`src/core/persistence.ts`), with "Clear my work" in the footer.
Step 4 also shows a MUSCLE multiple alignment of every read analysed for the site (self-hosted WebAssembly).
Next (Milestone 5): guided questions.
Open: insertion-position convention vs the pipeline (7 traces differ by 1 bp).

## Licence and third-party components

- **This app's own code:** MIT, see [`LICENSE`](LICENSE) (© 2026 Nathan Mathieu).
- **MUSCLE** (multiple alignment, by Robert C. Edgar): **GPL-3.0**. The unmodified Biowasm WebAssembly build
  (`muscle/5.1.0`, self-reports 5.2) is served from `public/wasm/biowasm/` and runs in the browser as a separate
  program; the app does not link or modify it. Source: <https://github.com/rcedgar/muscle> (tag `5.1.0`).
- **Biowasm** base module and **Aioli** loader (`@biowasm/aioli` 3.2.4): MIT.
- Details, pinned sources and licence texts: [`public/wasm/biowasm/LICENSES.md`](public/wasm/biowasm/LICENSES.md)
  (also served with the site at `wasm/biowasm/LICENSES.md`, linked from the multiple-alignment panel). Files are
  fetched with `pixi run fetch-biowasm` and checked against `public/wasm/biowasm/SHA256SUMS`.
