# 0001 Architecture

- **Date:** 2026-12-14 (decision made 2026-12-13, design doc)
- **Status:** accepted

## Decision
- One Vite + React + TypeScript app. No backend; fully client-side; static hosting on GitHub Pages.
- All science lives in `src/core/` (pure TypeScript). `eslint.config.js` forbids React, `ui/` and `workers/`
  imports there (`no-restricted-imports`), so core code runs unchanged in Node (Vitest, private concordance).
- Analysis runs in a Web Worker (`src/workers/`): `analyzeRead` aligns both read orientations to every expected
  allele (~30 ms per 900 x 1,436 alignment) without blocking the chromatogram UI.
- pixi provides Node 22, pnpm, Python 3.12 (cluster and CI use the same environment). Tasks: see `pixi.toml`.

## Alternatives considered
| Option | Why not |
|---|---|
| pnpm monorepo (core / app / prep packages) | More tooling than a one-app project needs; the lint rule gives the same boundary. |
| Rust/WASM core | Pairwise alignment of ~1.4 kb x 900 bp takes milliseconds in a TS worker; Rust adds a toolchain and build step for no measurable gain. |
| Backend / upload of AB1 files | Traces stay on the student's machine; static hosting is free and simple. |

## MUSCLE multiple alignment (deferred)
- Planned for Milestone 5: MUSCLE 5.1.0 via Biowasm/Aioli, in a worker. Visual comparison only; classification
  keeps using the pairwise alignment.
- WASM files will be **self-hosted** (`public/wasm/`), not fetched from the Biowasm CDN (reproducible, works
  offline, no third-party runtime dependency). Aioli 3.2.4 allows this via per-tool `urlPrefix` / global `urlCDN`
  (checked 2026-12-13).

## Consequences
- Every threshold is one typed object (`src/core/settings.ts`), shared by UI, tests and concordance.
- The bundle ships all science to the browser; nothing secret can live in `src/` (see 0002).
