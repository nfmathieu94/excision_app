# 2026-12-15 MUSCLE multiple alignment (branch feat/muscle-msa)

- **Entry:** 2026-12-15 (work done 2026-12-14 21:10–22:10 cluster time)
- **Plan:** `docs/plans/2026-12-15-muscle-msa.md`

## Purpose
Step 4 shows every read the student analysed for a site, lined up with the donor's expected alleles by MUSCLE, so
F and R reads (and later parental reads) can be compared in one picture. Evidence only; the call stays pairwise.

## What was built
- `scripts/fetch_biowasm.sh` (`pixi run fetch-biowasm`; `--verify` offline): pinned Biowasm files + licence texts
  → `public/wasm/biowasm/`, `SHA256SUMS` written once, verified always. Committed files:
  `muscle/5.1.0/muscle.wasm` 547,907 B, `muscle.js` 91,777 B, `base/1.0.0/base.js` 73,564 B, `base.wasm` 1,716 B,
  licences (MUSCLE GPL-3.0 35,149 B; Biowasm, Aioli MIT). `LICENSES.md` records sources and commits.
- `src/core/msaInput.ts`: names (`expected_empty`, `expected_mPing_plus|minus` or `expected_mPing`,
  `read<n>_<F|R>_<stem>`), TSD ± 150 crop (inserted alleles keep the whole element between both TSD copies), reads
  cropped through their best alignment with coverage notes, deterministic FASTA.
- `src/core/msaLayout.ts`: aligned-FASTA parser, rows back in input order, per-cell kinds vs `expected_empty`,
  genome coordinates via the empty row, TSD columns, folding of mPing-only runs, report excerpt.
- `src/workers/msaRunner.ts` + `msaClient.ts`: lazy Aioli (`reinit: true`), `muscle -align … -output …`, 30 s
  timeout, cache by input FASTA, one run at a time, friendly errors.
- `src/ui/MsaView.tsx` (`data-testid="msa"`), wired in `App.tsx`; report `msa` (optional, still version 1) printed
  in `ReportView.tsx`.

## Verified (Chromium, self-hosted files)
- Aioli requests only `<prefix>/<program>.js` + `.wasm` (no `.data`; muscle is not in Aioli's SIMD list).
- `muscle -align in.fa -output out.afa` works; output rows are in guide-tree order (app reorders by name); a
  second run needs `reinit: true`; output is identical across runs; residues are kept verbatim.
- The `muscle/5.1.0` build prints `muscle 5.2.linux32 … Built Nov 8 2023`.

## Commands
```bash
pixi run fetch-biowasm                  # idempotent; bash scripts/fetch_biowasm.sh --verify
pixi run check && pixi run build
PW_PORT=4186 pixi run e2e
PW_PORT=4186 MSA_SHOTS_DIR=/path pixi run pnpm exec playwright test tests/e2e/msa.spec.ts   # screenshots
```

## Tests
- Vitest 518 (new: msa-input 13, msa-layout 17, msa-client 7, biowasm-files 10, report +3).
- Playwright: `tests/e2e/msa.spec.ts` runs in both projects (/ and /excision_app/): demo-5 F + demo-6 R → 5 rows,
  TSD columns, WASM only from this site (biowasm.com requests fail the test), report + JSON excerpt, phone width.
  Full suite: 40 tests.

## Decisions / logic
- Inserted alleles are cropped to the same genome flanks (TSD ± 150 outside both TSD copies), not literally
  "TSD ± 150 in allele coordinates", so every row shows both flanks; the ~430-bp element is folded in the view and
  the excerpt.
- Reads are cropped through `result.best` (the alignment the call uses), not always the empty-allele alignment, so
  a read that still carries mPing keeps its mPing bases. Each read's crop window therefore follows the allele the
  app found best-matching for that read (empty-site window, or the inserted allele's window with the element).
- After the reveal a read's MSA row keeps the analysis made on its frozen evidence (same rule as the report);
  the report includes the MSA only when it matches the current input, and Download JSON waits while MUSCLE runs.
  MSA results live in memory only (like chromatograms): after a reload, reopening the reads re-creates it.
- Main JS chunk: 594.39 kB → 613.42 kB (gzip 185.79 → 192.23 kB) for the panel + core helpers; Aioli is a
  separate 18.93 kB chunk (gzip 9.48 kB) plus ~715 kB of WASM/JS fetched on first use.

## Failures / issues
- First full e2e run: `report.spec` "evidence is frozen…" failed: the report after a reload lacked `msa` (MUSCLE not
  finished) → fixed by the pending/wait logic above.
- MUSCLE can split the empty site's TSD around the mPing block (seen at Chr5:15210313 and Chr1:39904180): exactly
  the gap-placement difference the panel's note explains.

## Next steps
- Parental reads join automatically once they exist as analysed reads of the site.
- Optional: lazy-load MsaView itself to win back ~17 kB of the main chunk.

## Review fixes (2026-12-15 11:00–12:00)
- Revealed reads: the MSA row shows the analysis made on the frozen evidence (`src/core/msaEvidence.ts`); when the
  live request differs and the row lacks it (revealed in an earlier session or another tab), one analysis of the
  frozen evidence is run for the MSA. "Not open in this session" no longer counts the open read. Reads are numbered
  by their position in the site's read list (report order).
- Runner: queued jobs are skipped when their caller is gone (AbortSignal / isCurrent); one pending job per panel
  (`key`); 30 s run timeout starts after loading; loading has its own 60 s limit; Aioli gets `env: "prd"`; the
  panel re-runs only when the FASTA text changes.
- Licence (user decision): app code MIT (`LICENSE`, 2026 Nathan Mathieu); MUSCLE stays a separate GPL-3.0
  component. README "Licence and third-party components"; panel footnote "MUSCLE 5.2 (GPL-3.0, self-hosted) —
  licence" → `<BASE_URL>wasm/biowasm/LICENSES.md`; build-script link pinned to biowasm commit 444e94bb;
  `fetch_biowasm.sh` documents trust-on-first-use of the first-run hashes (reviewed in the commit diff).
- Difference row renamed "Differs from empty site" (panel and report excerpt).
- New tests: unit msa-evidence 5, msa-client +4, msa-input +1; e2e "revealed read rejoins after a reload" and the
  licence link (both projects).
