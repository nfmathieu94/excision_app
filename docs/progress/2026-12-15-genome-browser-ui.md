# Genome browser part 2: browser UI + "record, then reveal" location step

- **Entry:** 2026-12-14 16:40 (branch `feat/genome-browser`)
- **Purpose:** mini genome browser and the student location step (plan: `docs/plans/2026-12-15-genome-browser.md`,
  sections UI and Tests). Part 1: `docs/progress/2026-12-15-genome-browser-data-core.md`.

## Status
- New step 2 "Where is the site in the genome?" right after site selection (needs no trace). Old steps 2–6 → 3–7.
- `src/core/genomeLayout.ts` (pure): ruler ticks (1/2/5 × 10^k, bp or kb labels), one track per gene with
  transcripts packed into rows, CDS/UTR/exon blocks, intron lines + strand chevrons, site marker, zoom/pan views.
- `src/core/recordReveal.ts`: generic record → reveal → reconcile reducer `recordReveal<S, A>({ agrees })`.
  `src/core/locationAnswer.ts`: location instance (agree = same category incl. kb band AND same gene), form
  vocabulary, `explainLocation` (plain text per category and strand).
- `src/ui/GenomeBrowser.tsx` (SVG): zoom in/out, pan buttons, whole region, zoom to site, drag-pan, arrow/+/− keys,
  hover/focus tooltip, legend (teaches upstream/downstream), feature table toggle. Fits the container width.
- `src/ui/LocationStep.tsx`: answer form → submit computes `siteLocation` only then → reveal + explanation →
  reconcile if category or gene differs → finish. Changing the site resets the step (returning does not restore).
- Region files load lazily via `loadRegion` (`BASE_URL`-relative); missing/invalid → friendly alert.
- `alleles-real.test.ts`: 30 s timeout.

## Commands
```bash
pixi run check                 # 413 vitest + 39 pytest
pixi run build
PW_PORT=4194 pixi run e2e      # 22 e2e (6 new in tests/e2e/genome.spec.ts); ran twice, green
```

## Decisions / logic
- The app's location is not in React state, the DOM, aria or titles before submit (e2e checks `page.content()`
  for the explanation, the answer phrase and the `Nkb_` key). Feature tooltips/table show gene parts (evidence),
  never which one contains the site.
- Footprint reducer (`interpretation.ts`) left as is (same semantics); migrating it onto `recordReveal` is optional.
- Default view = whole region (±10 kb) so the nearest gene is always visible; "Zoom to site" = 2 kb.

## Controller decisions (2026-12-14 17:30)
- Answers lock after the reveal: no manual "Start over" in the location step or the footprint step once the
  app's answer is shown (still available while a footprint call waits for its analysis). New site / new read
  still reset automatically.
- Site inside more than one gene with the winning feature type: any of those genes counts as matching
  (`AppLocation.geneIds`); the reveal explanation names the other gene(s).
- Kept: whole-region default view; identical 5′/3′ UTR glyphs.

## Next
- Report export: include `LocationState` alongside the footprint interpretation.
- Optional: migrate `interpretation.ts` onto `recordReveal`.

## Final review fixes (2026-12-14 17:10)
- Nearest-gene fairness: `appLocation(region)` accepts the reported gene, every gene with the identical
  category, and the truly nearest gene (pipeline prefers upstream over a nearer downstream gene in the same band:
  15 sites; identical-category second gene: 20 sites). Explanation adds one sentence. Tests use real regions
  Chr12_21138289 and Chr11_4179066.
- Lock survives switching: location state per entryId, footprint per entryId|sha256; returning restores the
  revealed state and logs `resume`. Reducers refuse `reset` after reveal unless `{ force: true }`.
- Keyboard: plot = one tab stop; arrows pan, +/− zoom, [ ] step through gene parts, Esc back; "Skip to your
  answer" link. Site label shows ranges. Region load "Try again". Drafts keyed by site.
- `prep_data.py`: missing GFF ID/Parent → clean error with line number.
- Dark `--tsd` → oklch(0.5 0.11 88) + `--tsd-foreground`: flag text 4.21 → 5.53:1 (unit test measures tokens).
