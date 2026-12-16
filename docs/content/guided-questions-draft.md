# Guided questions — DRAFT for instructor editing

- **Date:** 2026-12-15
- **Status:** approved by instructor 2026-12-15 (optional questions labelled); built 2026-12-15 (branch `content/guided-questions`; see `docs/progress/2026-12-15-guided-questions.md`).
- **How to edit:** change wording, delete, add, or move questions. Keep each question's `ID` if you only reword
  it (the app uses IDs to save answers); give new questions a new ID. Notes in *italics* are for you, not students.

## Principles (from your instructions)

- Free response, open-ended; reward reasoning over "the right word".
- Don't give away the footprint, the site's location, or what mPing does near genes. Questions name *what to
  think about*, not *what to conclude*.
- Every outcome gets a hypothesis question: footprint, precise excision, mPing still present, inconclusive, and
  intergenic sites.
- Students learn the bioinformatics tools: each step names the tool it uses, and students look up what it is, why
  it is used, and an alternative with pros and cons.
- Questions that depend on the outcome appear **only after** the student has recorded their own answer and seen the
  app's (so they leak nothing). They follow the student's **own final answer**, not the app's.

## Where questions appear

| Part | When shown | Purpose |
|---|---|---|
| A. Tool cards | One per workflow step, from the start | Name the tool; look it up; compare with an alternative |
| B. Evidence questions | Inside steps 3–5, before the student commits a call | Reason about the data |
| C. Footprint reflection | After step 6 (call revealed and reconciled) | Explain the result in biological terms |
| D. Genome context and host impact | After step 7 (location revealed) | Hypothesis about the host, with a gene lookup link |
| E. Test your hypothesis | After D | Design a downstream experiment |
| F. Wrap-up | Before the report | Reflection, uncertainty, creativity |

All answers are saved in the per-site report. *Suggested minimum: 2–3 sentences each; no maximum.*

---

## A. Bioinformatics tool cards (one per step)

*Each step gets a small "Tool used here" card naming the tool, with one line on what the app does with it.
The same three questions repeat for each tool so students build a habit. Instructor decision 2026-12-15: all three
questions on all five cards are **required**.*

**For each tool card, the student answers:**

- `A-what` — Look up this tool or method. In your own words, what problem does it solve?
- `A-why` — Why do you think we use it at this step of the analysis? What could go wrong if we skipped it?
- `A-alt` — Name another tool or method that could do this job. What are the pros and cons of each for *this* data?

**Tools named at each step** *(facts about the app, shown to students as the card's title)*:

| Step | Tool or method the app uses | What the app does with it |
|---|---|---|
| 2. Open your sequencing file | AB1 (ABIF) trace file format; basecaller quality scores (Phred scale) | Reads the base calls, fluorescence traces and per-base quality from the sequencer's file |
| 3. Inspect the chromatogram | Modified Mott quality trimming (as in phred / Staden / Biopython) | Cuts off the low-quality ends of the read |
| 4a. Compare with expected sequences | Smith–Waterman local alignment with affine gap penalties (Gotoh) | Lines up your read with the expected empty site and with the mPing-containing site |
| 4b. Multiple alignment | MUSCLE (multiple sequence alignment), run in your browser | Lines up all your reads and both expected sequences together |
| 7. Genome location | MSU7 rice genome annotation (gene models in GFF3) shown in a genome browser | Draws the genes around your site |

*Possible alternatives students might find (don't show — for grading): BLAST/blastn, Needleman–Wunsch global
alignment, minimap2, MAFFT, Clustal Omega, Tracy / Sanger-specific aligners, IGV / JBrowse / UCSC genome browsers,
RAP-DB annotation. Any well-argued answer is fine.*

---

## B. Evidence questions (before committing a call)

**Step 3 — chromatogram**

- `B3-quality` — Scroll along your chromatogram. Where is your read most and least trustworthy, and what did you
  look at to decide?
- `B3-trim` — Did you change the trim? Explain your choice, and describe one way a bad trim could mislead the
  analysis.

**Step 4 — alignments**

- `B4-junction` — Find the target-site duplication (TSD) in the alignment. Describe in your own words what the
  sequence looks like around it in your read compared with the two expected sequences.
- `B4-strands` — If you have more than one read for this site (for example forward and reverse), do they tell the
  same story? If not, which do you trust more, and why?
- `B4-msa-vs-pairwise` — Compare the pairwise alignment with the multiple alignment. Do they place any gaps
  differently? Why might two alignment methods disagree, and does it change your interpretation?

**Step 5 — before submitting**

- `B5-confidence` — How confident are you in your call (low / medium / high), and what single piece of evidence
  would most change your mind?

*B5 is a short free-text field placed next to the existing justification box; it could replace the existing
justification if you prefer fewer boxes.*

---

## C. Footprint reflection (after the app's call is revealed)

Shown to everyone:

- `C-compare` — Did you and the app agree? Whether or not you did, explain what each of you relied on and which
  evidence you find most convincing.
- `C-mechanism` — Describe, step by step, what you think happened to the DNA at this site in this RIL's history,
  starting from the parent that carried mPing.

Then **one** of these, depending on the student's own final call:

- **Footprint (insertion / deletion / complex)**
  - `C-fp-origin` — Where might the extra or missing bases have come from? Consider what the cell has to do to repair
    the DNA after mPing leaves.
  - `C-fp-frame` — How many bases were gained or lost? Why might that number matter if the site turns out to be
    inside a gene?
- **Precise excision**
  - `C-pe-meaning` — What does it mean for the DNA sequence that the site now looks like it did before mPing
    arrived? Is the site truly "back to normal"? Think about what else could differ from the original ancestor.
- **mPing still present (unchanged insertion)**
  - `C-ui-why` — The site was flagged as a candidate excision, yet your read suggests mPing is still there. Propose
    at least two explanations (biological or technical) for this.
- **Inconclusive**
  - `C-inc-next` — What prevented a clear answer? What would you do in the lab or in the analysis to resolve it?

---

## D. Genome context and impact on the host (after step 7)

**Gene lookup link** *(shown after the student submits their location answer)*: for the nearest gene, a link to
its page on the Rice Genome Annotation Project, e.g.
`https://rice.uga.edu/cgi-bin/ORF_infopage.cgi?orf=LOC_Os05g26140` (verified to resolve MSU7 `LOC_Os…` IDs;
shows the product name, GO terms, expression links). *Optional: also suggest searching the gene ID in the
literature (PubMed / Google Scholar) and in Oryzabase or RAP-DB.*

Shown to everyone:

- `D-gene` — Look up the gene(s) nearest your site. What is known about what the gene does, and how confident is
  that annotation (for example, "expressed protein" versus a well-studied gene)?
- `D-hypothesis` — State a hypothesis about how the change at this site could affect the rice plant. Be specific:
  which gene, what molecular change (amount of RNA, protein sequence, timing, tissue…), and what trait you might see.

Then follow-ups matched to the student's own final location *(they help students think, without telling them
what to conclude)*:

- **Inside a protein-coding part (CDS)**
  - `D-cds` — Using the number of bases gained or lost (or none), predict what happens to the protein. Would you
    expect a small change or a drastic one? Why?
- **Inside a UTR**
  - `D-utr` — UTRs are not translated. What could a change here still affect? Look up what 5′ and 3′ UTRs do.
- **Inside an intron**
  - `D-intron` — Introns are spliced out. Give at least two ways a change in an intron could still matter.
- **Upstream or downstream of a gene (within 5 kb)**
  - `D-flank` — What kinds of DNA elements live near the start or end of genes? How could a change here alter when,
    where, or how much the gene is expressed?
- **Between genes (more than 5 kb from any gene)**
  - `D-intergenic` — Is this site "junk"? Argue for and against. Consider elements a gene-model track may not show
    (enhancers, non-coding RNAs, chromatin structure, other transposons) and effects on genes further away.

*Instructor note 2026-12-15: "Inside an exon of a non-coding gene" has no follow-up on purpose. That category never
occurs in the MSU7 data used here, so students will not reach it; the app shows no follow-up if they choose it.*

Outcome-specific hypotheses *(added to the above, chosen by the student's final footprint call)*:

- **Footprint (insertion / deletion / complex)** — `D-fp-impact` — Your site carries a footprint. Compare two
  versions of the plant: one where mPing left without a trace and one with your footprint. Would you expect them to
  differ? Explain why or why not, using the size of the change and where it sits.
- **Precise excision** — `D-pe-impact` — If the sequence is restored, what does that imply about the plant
  compared with its parent that carried mPing here? Could there be any lasting effect?
- **mPing still present** — `D-ui-impact` — Hypothesise how an mPing copy at this position might affect the nearby
  gene(s) compared with a site where it has left.
- **Inconclusive** — `D-inc-impact` — Hypothesise the impact under each possible outcome you could not rule out.

---

## E. Test your hypothesis (after D)

- `E-experiment` — Propose an experiment to test your hypothesis from `D-hypothesis`. Include:
  - what you would measure, and in which tissue/condition;
  - which plants you would compare (think about lines with and without the excision, the parents, other RILs);
  - what controls you need;
  - what result would support your hypothesis, and what result would reject it.
- `E-confirm` — How would you confirm the footprint itself is real (not a sequencing or PCR artifact) before
  investing in the experiment above?
- `E-limits` — What is one reason your experiment might give a misleading answer, and how could you guard against
  it?

---

## F. Wrap-up (before the report)

- `F-uncertainty` — List the main sources of uncertainty in your analysis, from the sequencer to the gene
  annotation. Which one worries you most?
- `F-automation` — The app made an automatic call. When should a scientist trust or overrule an automated tool?
  Use your own site as an example.
- `F-next` — If you could add one more piece of data to this analysis (another read, a parent's sequence, RNA, a
  different tool…), what would it be and why?

---

## Optional questions (for ambitious students)

*Instructor decision 2026-12-15: these are extra questions, each labelled **Optional** in the app. Students may skip
them; answers (if any) appear in the report under "Optional".*

- `X-peers` — **Optional.** *(class discussion)* Other students may have analysed the same site in different RILs. How would you
  combine everyone's results, and what could differences between RILs tell you?
- `X-parents` — **Optional.** The expected sequences were built from the parents' known DNA differences. Why is that better than
  using the reference genome alone? What could go wrong if a parent's listed difference is wrong?
- `X-mping` — **Optional.** Look up mPing and the transposons that move it. Why might a jumping element that is still active be
  useful to study, for basic science or for breeding?
- `X-creative` — **Optional.** Draw (or describe) a diagram of your site before mPing arrived, with mPing, and after it left.
  *(Could be an upload or a free-text description.)*

---

## Implementation notes *(for me; delete or keep)*

- Content will live in one file (`public/content/questions.json`, schema-checked) generated from this markdown, so
  you can revise wording later without code changes.
- Outcome-specific questions branch on the student's **final** answers (after reconciliation) and appear only after
  the reveal, so they never hint at the answer.
- All answers save locally with the rest of the site's work and appear in the PDF/JSON report under each part.
- The gene lookup link is built from the gene IDs in the region shown in step 7 and appears only after the student
  submits their location answer.
