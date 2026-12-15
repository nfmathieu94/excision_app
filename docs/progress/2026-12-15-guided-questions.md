# 2026-12-15 Guided questions (branch content/guided-questions)

- **Entry:** 2026-12-15 15:55 cluster time
- **Spec:** `docs/content/guided-questions-draft.md` (instructor-approved; source of truth for student-facing text)

## Purpose
Free-response questions in the workflow: tool cards (look up each bioinformatics tool), evidence questions before the
call, reflection and hypothesis questions after each reveal, experiment design, wrap-up and optional extras. All
answers saved per site and printed in the report.

## What was built
- `src/content/questions.json` (bundled, versioned with the code): 7 parts, 5 tools, 48 questions (A-what/why/alt
  × 5 tools as `A-what.abif` etc.). Fields: `id, part, placement, kind (required|optional), showWhen, toolId?, text`.
  `showWhen`: `always` | `afterFootprintReveal` (+ `finalCall[]`) | `afterLocationReveal` (+ `finalCategory[]`,
  `finalCall[]`).
- `src/core/questions.ts`: strict zod schema; `questionState(site)` (student's OWN final answers: reconciled answer,
  or submitted answer if it agreed; footprint calls pooled over the site's reads); `visibleQuestions`, `isAnswered`
  (≥ MIN_TEXT_CHARS = 20 non-space letters), `progress`, `unansweredRequired`, `lookupGeneIds`, `geneLookupLinks`
  (RGAP `ORF_infopage.cgi?orf=`; ids must match `/^LOC_Os\d{2}g\d{5}$/`).
- Persistence: work version 2, `SiteWork.answers` (id → text). `MIGRATIONS[1]` adds `answers: {}` to every site;
  same storage key (`…:work:v1`), so v1 work is upgraded in place. Two-tab merge keeps both tabs' answers.
- Report: optional `questions` in ReportV1 (parts → items: id, text, tool, kind, answer, answered). `answered` is
  re-derived on parse. Old reports without it still parse. ReportView §4 "Guided questions": "Not answered" flags,
  "Skipped (optional)", count of unanswered required questions.
- UI (`src/ui/Questions.tsx`, `App.tsx`): tool cards in steps 2, 3, 4a, 4b, 7 (questions fold open); B questions in
  steps 3–5; C after the step-6 reveal; D (with gene links) + E after the location answer; F + Optional at the end of
  step 7, before the report button. Step 4 split into 4a (pairwise) and 4b (MUSCLE, placeholder before a read).
  Boxes are disabled until a site is picked (answers are per site). Nothing gates the workflow.
- Test helper `tests/helpers/questionsDraft.ts` parses the markdown; `tests/unit/questions-content.test.ts` asserts
  identical text both ways and that tools match the draft's table.

## Commands
```bash
pixi run check                       # lint, typecheck, vitest (567), pytest (43)
pixi run build
PW_PORT=4184 pixi run e2e            # 45 tests incl. tests/e2e/questions.spec.ts
QUESTIONS_SHOTS_DIR=<dir> PW_PORT=4184 pixi run pnpm exec playwright test --project=chromium tests/e2e/questions.spec.ts
```

## Decisions / logic
- Outcome branches appear only after the reveal and only once the student's final answer is known (a disagreement
  must be reconciled first); C-compare/C-mechanism and D-gene/D-hypothesis/E appear at the reveal itself.
- C block shows once any read of the site is revealed (answers are per site, not per read).
- Report lists only the questions the student was shown (hidden branches omitted); optional unanswered = "Skipped".
- JSON is imported with `with { type: "json" }` (needed by Playwright's Node ESM loader for specs that import core).
- Question ids are shown in small mono next to each question so "from D-hypothesis" in E-experiment is followable.

## Open questions
- "Inside an exon of a non-coding gene" (`exon`) has no D follow-up in the draft; none is shown.
- Footprint calls (insertion/deletion/complex) have no D impact question in the draft; none is shown.
- F and Optional are shown in step 7 even before it unlocks (they leak nothing); move later if preferred.

## Next steps
- Instructor review of wording in context; merge after approval (deploys the public site).
