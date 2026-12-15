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

## MUSCLE multiple alignment (implemented 2026-12-15, self-hosted)
- MUSCLE via Biowasm/Aioli (`@biowasm/aioli` 3.2.4, exact pin), loaded by dynamic import only when the step-4
  "Multiple alignment" panel runs; Aioli runs MUSCLE in its own Web Worker. Visual comparison only: the
  automatic call keeps using the pairwise alignment.
- WASM files are **self-hosted** in `public/wasm/biowasm/` (base/1.0.0, muscle/5.1.0: `.js` + `.wasm`), fetched by
  `scripts/fetch_biowasm.sh` and checked against `SHA256SUMS`; Aioli's `urlCDN` points at
  `<BASE_URL>wasm/biowasm` (absolute URL). The site never contacts biowasm.com (enforced in `tests/e2e/msa.spec.ts`).
- Licences: MUSCLE GPL-3.0 (run unmodified as a separate program), Biowasm and Aioli MIT
  (`public/wasm/biowasm/LICENSES.md`).
- The Biowasm `muscle/5.1.0` build reports itself as `muscle 5.2.linux32`; reports store that string plus the
  package path.

## Consequences
- Every threshold is one typed object (`src/core/settings.ts`), shared by UI, tests and concordance.
- The bundle ships all science to the browser; nothing secret can live in `src/` (see 0002).
