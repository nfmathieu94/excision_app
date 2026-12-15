# 2026-12-15 Report export (branch feat/report-export)

- **Entry:** 2026-12-15 (work done 2026-12-14 cluster time)
- **Plan:** `docs/plans/2026-12-15-report-export.md`

## Purpose
One report per site (RIL × locus) covering every read analysed for it: a print view (browser Print → Save as PDF)
and a JSON file an instructor can re-open read-only. Work autosaves in the browser; "Clear my work" wipes it.

## What was built
- `src/core/persistence.ts`: `SavedWork` v1 (zod, strict), `upsertRead`/`setSiteLocation`/`restoredInterpretations`,
  `migrateWork` stub (`MIGRATIONS` empty), storage adapter with try/catch everywhere; damaged data → fresh start +
  backup key; newer-version data → not overwritten.
- `src/core/report.ts`: `ReportV1Schema` (strict + section consistency rules), `buildReport`, `parseReport`
  (friendly errors), `reportToJson` (schema key order), `reportFileName`, `nonDefaultSettings`, `alignmentExcerpt`
  (TSD ± 30 text), `siteInfo`.
- `src/core/interpretation.ts`: the reveal also snapshots the app's `signature` and `notes` (report shows what was
  recorded at the reveal, not a later re-run).
- `vite.config.ts`: `__APP_VERSION__` = `git rev-parse --short HEAD`, fallback `dev`. Data version from
  `public/data/manifest.json` (`loadManifest`).
- `src/ui/ReportView.tsx` + `chromatogramSnapshot.ts` + print CSS in `src/index.css`; App: report/saved views
  (workflow stays mounted, hidden), report buttons in step 6 (footprint done) and step 7, saved-reads list in step 2,
  restore/storage notices, footer with "Open a saved report" and "Clear my work" (inline confirm).
- Genome step stays open after a reload once any read of the site has a finished interpretation.

## Tests
- Vitest: 454 passed (new: `persistence.test.ts` 12, `report.test.ts` 12, +1 in `interpretation.test.ts`).
- Playwright: `tests/e2e/report.spec.ts` (6 tests) + report check in `subpath.spec.ts`; full suite 31 passed.

## Commands
```bash
pixi run check && pixi run build
PW_PORT=4189 pixi run e2e
# screenshots + sample PDFs:
PW_PORT=4189 REPORT_SHOTS_DIR=/path/to/dir pixi run pnpm exec playwright test tests/e2e/report.spec.ts
```

## Decisions / logic
- Footprint is per read (each read has its own interpretation); the report has a footprint block inside each read,
  not one top-level `footprint` (deviation from the plan's JSON sketch).
- Chromatogram PNGs live only in memory (captured when switching reads or opening the report); after a reload the
  report says to reopen the .ab1 to add them. Max data URL 200,000 chars (~150 kB).
- Controller decision: files opened but never interpreted (no submitted call) get no full read section; they are
  listed compactly under "Other files opened (not interpreted)" after §2 (file name, SHA-256 prefix, sample name).
  The JSON keeps them under `reads` with `footprint.status: "not_started"` (`partitionReads` in report.ts).
- Page breaks only between reads (not before §3) so single-read reports fit on fewer pages.

## Review fixes (2026-12-15, final review)
- Reopening a restored read restored nothing and overwrote its saved evidence → loadTrace restores trim, settings,
  log and forced strand; evidence frozen at the reveal (`withFrozenEvidence`, `frozenEvidence`).
- Two tabs were last-writer-wins → `saveWorkMerged` + `mergeWork` (furthest phase wins) + `storage` listener.
- Import limits (5 MB file, 50 reads, bounded app name/manifest), agreement derived from the calls (render) and
  checked in the schema, PNG magic number, save warning clears after a later successful save (`storageWarning`),
  location explanation stored only after the submit is accepted.
- New tests: unit (merge, frozen evidence, merged save incl. quota/newer version, warnings, report hardening);
  e2e (frozen/restored evidence → identical report, revealed-unfinished stays locked after reload, two tabs,
  newer-version storage, oversized file, saved report leaves live work and storage unchanged).

## Next steps
- Guided questions → new report section (needs content from the user).
- Optional: instructor batch-check script over many report JSONs.
