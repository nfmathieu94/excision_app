# Genome-context browser — design and plan

- **Date:** 2026-12-15
- **Status:** approved decisions (user, 2026-12-14/15); implementation pending.

## Decisions (user)
1. Students must work out the site's location relative to genes themselves. The app never shows the feature
   class or gene names before they answer, in the UI or public files (fixed in `fix/hide-site-context`).
2. Built-in mini genome browser (no JBrowse): MSU7 gene models within ±10 kb of the site, site marked, zoom/pan.
3. Record, then reveal: students record the location (category + nearest gene), then the app shows the location it
   computes from the gene models; differences are reconciled — same pattern as the footprint call.
4. Site dropdown keeps the genomic coordinate (line | Chr:pos), no feature class.

## Data (scripts/prep_data.py)
- New public files `public/data/regions/<locus>.json` (lazy-loaded):
  `{ locusId, chrom, assembly: "MSU7", regionStart, regionEnd, site: {start, end}, genes: [ { id, strand, start, end,
  transcripts: [ { id, start, end, exons[], cds[], fivePrimeUtr[], threePrimeUtr[], introns[] } ] } ] }`.
- Region = [siteStart − 10,000, siteEnd + 10,000] clipped to the chromosome (`MSU_r7.fa.fai`); include whole genes
  that overlap the region (gene extents may extend beyond; the view clips).
- Source: `input/ref_data/MSU_r7_annotations.sorted.addintrons.gene_windows.intergenic.gff3`, gene-model types only:
  gene, mRNA, exon, CDS, five_prime_UTR, three_prime_UTR, intron. Never the derived `Nkb_up/downstream`/`intergenic`.
- Stream the 186 MB GFF once (sorted by chrom/pos) and bin by locus; deterministic output; same overwrite rules.
- Leak guard: region files must pass the forbidden-pattern test; zod `RegionSchema` (strict).
- Site span: non-reference = TSD (3 bp); reference sites = element span (as in the sites table).

## Core (src/core/location.ts, pure)
- `siteLocation(region, site) → { category, gene?, transcript?, distanceBp?, overlapping: [...] }` with the pipeline's
  precedence: CDS > five_prime_UTR > three_prime_UTR > exon > intron > 1–5 kb upstream/downstream (relative to gene
  strand, nearest gene) > intergenic (> 5 kb from any gene).
- Categories mirror the pipeline's `site_feature_class` vocabulary so they can be compared.
- Private concordance test: for every index entry, `siteLocation` vs answer-key `site_feature_class` (and the
  answer-key `site_genes` contains the app's gene). Report disagreements; don't tune silently.

## UI
- New step "Where is the site?" between the alignment (step 4) and the footprint interpretation, or as its own
  record/reveal block (decide in implementation; keep numbering simple).
- `src/ui/GenomeBrowser.tsx` (SVG): coordinate ruler; one track per gene, transcripts stacked; CDS thick, UTR medium,
  introns thin lines with strand chevrons; gene IDs as labels; site as a vertical marker with its coordinate;
  zoom in/out/reset, drag-pan, keyboard pan; hover/focus tooltip with feature type and coordinates;
  phone-width friendly; a "feature table" toggle (all features with coordinates, for screen readers).
- Student answer: category radio (in a coding sequence / in a 5′ UTR / in a 3′ UTR / in an intron / upstream of a gene
  (≤ 5 kb) / downstream of a gene (≤ 5 kb) / between genes) + nearest gene (select from genes in view) + short
  justification → reveal app location + plain explanation → reconcile if different.
- Interpretation state: generalise the reducer or add a second instance (`location`); report export later includes both.

## Tests
- Python: region extraction on a tiny synthetic GFF (overlap, strand, clipping, derived types excluded, determinism).
- Vitest: `siteLocation` table tests (each category, both strands, isoform precedence, boundaries at 1/5 kb, site
  spanning exon/intron boundary), RegionSchema + leak guard on all region files, private concordance vs pipeline.
- Playwright: browser renders genes and site marker for a demo; zoom/pan; student records location → reveal →
  reconcile; no location answer visible before submit; phone width.

## Order
1. Merge `fix/hide-site-context`.
2. Branch `feat/genome-browser`: data → core location + concordance → browser component → record/reveal UI → e2e.
