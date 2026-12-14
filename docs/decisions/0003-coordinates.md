# 0003 Coordinates and signature notation

- **Date:** 2026-12-14
- **Status:** accepted; one convention question open (below)

## Conventions
- Assembly: **MSU7** (rice). Recorded in `manifest.json`.
- Data files and user-facing text: **1-based inclusive** genomic coordinates (matches GFF, the sites table).
- Inside `src/core` string/array code: **0-based half-open** indices. Convert only at the boundaries
  (`gpos` arrays, event `genomicPos`).

## Allele coordinates (`src/core/alleles.ts`)
- Each allele base has `gpos` (MSU7 position) or `null`.
- `null` for: mPing bases of non-reference inserted alleles, and bases inserted by an applied parental variant.
- Non-reference inserted alleles repeat the TSD coordinates on the **right** TSD copy, so a lookup by position
  finds the left copy first.
- Events carry `gposOffset`: distance from the nearest left base with a unique coordinate. A signature cannot
  express `gposOffset != 0`; `signatureIsApproximate(events)` flags those.
- Reference-genome sites (window contains the element): the retained TSD copy after excision is the **left** copy.
  The empty allele keeps the left copy's coordinates. Precise excision = -433 bp (430 mPing + one TSD copy).
- Non-reference sites: window is the empty site; inserted allele = +433 bp.

## Signature notation (pipeline-compatible, `src/core/events.ts`, `signature.ts`)
- Events joined by `-`: `pos_D_n` (n bases deleted starting at pos), `pos_I_seq` (seq inserted after the base at
  pos, i.e. pos = base before the insertion), `pos_X_base` (base at pos replaced). `Perfect` = no footprint.
- Legacy reference-site notation `+N:SEQ`, `-N:`, `-N:SEQ` (26 rows): only the net indel N is usable.
- Indels are **left-normalized** (leftmost equivalent placement); same-type touching indels are merged.

## Evidence the pipeline left-normalizes
- Pipeline signature `27685182_D_3` sits at the leftmost placement of the deletion, as the app's normalization
  would write it.

## Open question
- Insertion position: 7 traces differ from the pipeline by exactly 1 bp, consistent with the pipeline writing an
  insertion as "inserted before pos". Unverified (docs/progress/2026-12-14-m3.md). Concordance therefore compares
  reconstructed sequence and net indel size as well as raw signatures. Resolve by asking the pipeline author.
