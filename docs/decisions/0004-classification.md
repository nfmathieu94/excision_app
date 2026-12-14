# 0004 Classification

- **Date:** 2026-12-14
- **Status:** accepted (user call policy: cautious)
- Code: `src/core/classify.ts` (header comment is the long form), thresholds in `src/core/settings.ts`.

## Algorithm
1. Expected alleles for the donor parent (HEG4 if both parents donate): empty site + mPing-inserted allele(s),
   with that parent's applied variants.
2. Mott trim (error cutoff 0.05; student-adjustable).
3. Read in both orientations x every allele: Gotoh local affine-gap alignment, deterministic, leftmost gaps.
4. Best candidate decides allele kind. Empty allele: extract footprint events in TSD +/- 60. Inserted allele
   crossing an element boundary with enough anchor: `unchanged_insertion`.
5. Guards. Any guard -> `call = inconclusive`; `tentativeCall` keeps what the evidence suggests; `reasons` are plain
   language. Calls: `precise_excision`, `insertion_footprint`, `deletion_footprint`, `complex_footprint`,
   `unchanged_insertion`, `inconclusive`.

## Thresholds (`DEFAULT_SETTINGS`)
| Setting | Value | Rationale |
|---|---|---|
| `trimCutoff` | 0.05 | Phred/Staden/Biopython convention. Q20 kept 101/371 bases on the fixture. |
| `minReadLength` | 80 | Fewer trimmed bases cannot anchor both sides. |
| `eventFlank` | 60 | Real pipeline footprints reach ~54 bp left and ~12 bp right of the TSD. |
| `qualityFlank` | 20 | Quality / secondary-peak window around the TSD. |
| `minAnchor` | 30 | Alignment must cover 30 allele bases past both TSD sides (or element boundary). |
| `minJunctionQ` | 20 | Phred floor in the quality window and at every event. |
| `minFarEventQ` | 30 | Far events (outside TSD +/- 20) are rarer, need stronger evidence. |
| `minHomopolymerRun` | 6 | Indels inside runs >= 6 are likely slips: inconclusive outside TSD +/- 20, note inside. |
| `maxSecondaryRatio` | 0.3 | Secondary/primary peak ratio above this = mixed signal. |
| `maxMixedPositions` | 3 | >= 3 mixed positions in the event window (e.g. heterozygous indel) -> inconclusive. |
| `minFlankIdentity` | 0.95 | Identity of alignment columns outside the event window. |
| `minAlleleScoreMargin` | 20 | Best alignment must beat the other allele kind by this score. |

Other constants in `classify.ts`: `JUNCTION_VARIANT_PAD` 3, `APPLIED_VARIANT_PAD` 1, `MAX_UNALIGNED_TAIL` 3.

## Cautious call policy (user decision 2026-12-13/14)
- A lone substitution -> inconclusive (tentative = complex).
- Events outside TSD +/- 20 need Q >= 30; downstream mixing -> inconclusive; unaligned read tail > 3 bases before
  the event window +/- 30 -> inconclusive.
- Event on, or within 1 bp of, an **applied** parental variant -> inconclusive (the listed variant may not be real
  in this RIL). Added after the concordance run (B_94 Chr9:21287939).
- Substitutions outside TSD +/- 20 that accompany an indel are not counted (`uncountedEvents`, with a note);
  inside +/-20 they make `complex_footprint`.
- 9-bp-target locus (Chr3:3872634-3872642) and unsupported geometries: no automatic call, instructor review.
- No thresholds were tuned to the answer key.

## Parental variants
- Applied to the expected allele unless masked. `maskReason`: `partial`, `multiallelic`, `target`, `overlap`,
  `otherParent`, `eg4Rule` (first match in that order).
- **EG4/HEG4 rule (user decision 2026-12-13):** in Pop2 and Pop3 (`POPULATIONS_WITH_EG4`) the HEG4-side parent gets
  only variants labelled with both HEG4 and EG4; variants with exactly one are masked. Pop1 uses HEG4 labels as is.
- A difference at a masked variant is labelled "known parental variant", never a footprint. A masked variant
  within TSD +/- 3 of the junction -> inconclusive.

## Known limitations
- Many traces are inconclusive by design: 108/182 never reach TSD +/- 30 (first plate: median trimmed length
  ~170 bp, site ~420 bp into the amplicon).
- Complex replacements are reported as many scattered events (hard to read).
- Insertion position convention vs pipeline unverified (0003).
- Reference sites: 7/35 reference mPing copies differ from canonical mPing by 1 bp; builder uses the window's own copy.
- Pop3 Chr1:40261725 disagrees with applied variants in several RILs.
- Heterozygous/mixed samples are refused, not resolved.

## Concordance (private, 182 linked RIL traces, 2026-12-14)
- 37 called, 145 inconclusive, 0 errors.
- Called vs pipeline: net indel 35/37 (94.6%, 95% CI 82.3-98.5); class 37/37 (100%, CI 90.6-100); sequence over
  TSD +/- 60 26/37 (70.3%), or 34/37 (91.9%) if pipeline insertions mean "before pos".
- High-quality pipeline calls: net indel 30/30, class 30/30. Confident contradictions: high quality 0, medium 2
  (one well, F and R reads, pipeline -14 vs reads -10).
- F/R pairs where both are called: 12/12 same signature.
- Run: `pixi run concordance` (cluster only; needs `input/`, `private/`).
