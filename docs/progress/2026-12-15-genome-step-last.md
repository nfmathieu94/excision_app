# 2026-12-15 Genome step moves to the end (branch feat/genome-step-last)

## Purpose
User decision: the genome-context step is the final interpretation step. New order: 1 pick RIL/site, 2 open file,
3 chromatogram, 4 compare with expected sequences, 5 your interpretation, 6 compare with automatic analysis,
7 where is the site in the genome?

## What changed
- `src/core/interpretation.ts`: `locationUnlocked(interp)` (true only in phase `complete`); unit tests added (red first).
- `src/ui/App.tsx`: genome card is step 7; locked message until unlocked; region file is not fetched and no
  location is computed while locked. Per-site location map and lock-after-reveal unchanged.
- Step references, focus target (reveal now focuses `step-6-title`), step-1 hint text, README updated.
- e2e: genome tests finish a demo interpretation first; new test for locked step 7 (no region request, no leak);
  subpath test finishes the site before checking the genome view.

## Commands
```bash
pixi run check && pixi run build
PW_PORT=4190 pixi run e2e
```
