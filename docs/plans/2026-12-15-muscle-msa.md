# MUSCLE multiple alignment — design and plan

- **Date:** 2026-12-15
- **Status:** decisions approved; implementation after `fix/report-snapshot-trim` merges.

## Decisions
- User (2026-12-13 design): MUSCLE 5.1.0 via Biowasm/Aioli, self-hosted WASM, run in a Web Worker; visual
  comparison only — the automatic call keeps using the pairwise alignment.
- User (2026-12-15): inputs = every read the student opened for the site (each oriented to the genome and trimmed)
  + the expected empty-site allele + the mPing-inserted allele(s) for the donor parent, cropped to ±150 bp around
  the TSD. Parental reads will join automatically when they exist.
- Shown in step 4 next to the pairwise view, and as a figure in the per-site report.

## Verified facts (2026-12-13)
- Biowasm lists `muscle` 3.8.1551 and 5.1.0; CDN layout `https://biowasm.com/cdn/v3/<tool>/<version>/<program>.{js,wasm}`;
  `muscle/5.1.0/muscle.wasm` ≈ 548 kB, `muscle.js` ≈ 92 kB; Aioli also loads `base/1.0.0`.
- `@biowasm/aioli` 3.2.4: each tool accepts `urlPrefix` (default `${urlCDN}/${tool}/${version}`), and the global
  `urlCDN` config can point at our own files. Aioli runs its own worker internally.
- MUSCLE 5 CLI: `muscle -align in.fa -output out.afa` (verify with `muscle -h` inside Aioli before relying on it).

## Build
1. `scripts/fetch_biowasm.sh` (or a pixi task): download pinned files (base/1.0.0, muscle/5.1.0, incl. any `-simd`
   variant Aioli may request) into `public/wasm/biowasm/<tool>/<version>/`, verify SHA-256 against a committed
   `public/wasm/biowasm/SHA256SUMS`, idempotent. Commit the files (≈ 0.7–1.5 MB) so the site never calls biowasm.com.
   Record licenses (MUSCLE: public domain/GPL? — check and record; Aioli MIT).
2. `src/core/msaInput.ts` (pure): build the FASTA for a site — sequence names (e.g. `read1_F`, `read2_R`,
   `expected_empty`, `expected_mPing+`), crop each to the TSD ±150 window using existing alignment coordinates,
   deterministic order. Unit tests.
3. `src/core/msaLayout.ts` (pure): parse aligned FASTA, compute per-column consensus/difference marks, map columns
   back to genomic coordinates via the expected empty allele, TSD columns. Unit tests.
4. `src/workers/msaClient.ts`: lazy-load Aioli with `urlCDN` = `${BASE_URL}wasm/biowasm`, run MUSCLE, return
   aligned FASTA; timeout + friendly error; cache by input hash.
5. UI: in step 4, a "Multiple alignment (all reads)" panel: run button (or auto-run once ≥1 read analysed), rows per
   sequence with colouring consistent with the pairwise view, TSD highlighted, legend, note explaining that gap
   placement in repeats can differ from the pairwise view (teaching moment). Phone width scrolls inside.
6. Report: add an MSA excerpt (text) per site; JSON schema v1 → add optional `msa` field (bump minor or handle as
   optional to stay v1-compatible).

## Tests
- Vitest: msaInput / msaLayout; SHA256SUMS check of committed WASM.
- Playwright: open two demo reads of one site (demo-5 F + demo-6 R) → MSA panel renders 4+ rows; **no network
  request to biowasm.com** (route assertion); works under `/excision_app/`; report includes the MSA excerpt.
