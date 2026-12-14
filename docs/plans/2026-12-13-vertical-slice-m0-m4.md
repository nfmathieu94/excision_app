# mPing Excision Explorer — Vertical Slice (Milestones 0–4) Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A static, client-side web app where a student picks a RIL × mPing locus, opens an AB1 trace (or a demo),
inspects/trims a chromatogram, sees a pairwise alignment to the expected alleles, records their own call, and then
sees the app's automatic call (precise excision / footprint / unchanged insertion / inconclusive).

**Architecture:** Single Vite + React + TypeScript app. All science lives in `src/core/` (pure TS, no React; lint
enforced) and runs in a Web Worker. A Python prep script turns git-ignored `input/` tables into scrubbed public JSON
(committed) plus a private answer key (git-ignored). pixi provides Node, pnpm and Python everywhere (cluster + CI).

**Tech Stack:** pixi, Node 22, pnpm, Vite, React, TypeScript, Tailwind v4, shadcn/ui, zod, Vitest, Playwright,
Python 3.12 + pytest + Biopython (reference AB1 reader for golden fixtures), GitHub Actions + Pages.

**Design doc:** `docs/plans/2026-12-13-mping-excision-explorer-design.md`. Milestones 5–6 (MUSCLE MSA, gene SVG,
questions, report, first deploy) get their own plan after this slice lands.

---

## Ground rules for the implementer

- Work in a fresh git worktree per milestone: `git worktree add .worktrees/<name> -b feat/<name> main`.
- TDD: failing test → run (see it fail) → implement → run (pass) → commit. Never skip the red step.
- Never modify anything under `input/` (files are read-only; keep it that way). Copy, never move.
- Never commit `input/`, `private/`, `results/`, `logs/`. A test (Task 8) enforces that public JSON holds no answers.
- Do not invent CLI flags. Before using a CLI flag you have not used in this repo, check `--help`.
- All commands run from the worktree root via `pixi run ...` (or `pixi run pnpm ...`).
- Coordinates: **1-based inclusive genomic** (MSU7) in data files and user-facing output; **0-based half-open**
  indices inside `src/core` string/array code. Convert only at the boundaries named in this plan.

## Verified facts this plan relies on (checked 2026-12-13)

- conda-forge has `nodejs 22.*`, `pnpm`, `python`, `pytest`, `biopython`.
- AB1 traces contain `PBAS2`, `PCON2`, `PLOC2`, `DATA9–12`, `FWO_1`, `SMPL1` (checked on `B_206_F_B07_061.ab1`:
  371 bases, 14,785 trace points).
- Sites table geometry (all 3,077 rows): `nonreference` + `adjacent_pair` → window is the **empty site**
  (`expected_inserted_bp − window_length = 433`), target length 3 except **3 rows with target length 9**
  (Chr3:3872634-3872642). `reference_genome` (149) → window **contains** the 430-bp element
  (`target_length = 430`, `expected_inserted_bp = window_length`).
- `parent_variants_in_window` = `;`-joined `pos:REF>ALT[P1/P2/...]`; ALT may be multi-allelic (`*,A`).
- `footprint_signature` = `-`-joined events `pos_D_n` | `pos_I_seq` | `pos_X_base`, or `Perfect`; 26 reference-site
  rows use a legacy `+N:SEQ` / `-N:` / `-N:SEQ` net-indel notation.
- mPing (430 bp) source: `Burst_Dynamics_paper1/inputs/external/relocate2_raw_workflow/lib/mping.fa`; identical to
  the MSU7 copy at Chr1:24779771-24780200 (reverse complement), TSD `TAA` both sides.
- Aioli 3.2.4 lets each tool set `urlPrefix` / global `urlCDN` (needed in Milestone 5 to self-host MUSCLE 5.1.0).
- Latest action tags: `actions/checkout v7.0.1`, `prefix-dev/setup-pixi v0.11.3`, `actions/configure-pages v6.0.0`,
  `actions/upload-pages-artifact v5.0.0`, `actions/deploy-pages v5.0.1`, `actions/upload-artifact v7.0.2`.

## Assumptions (flag to the user if any turn out wrong)

1. `adjacent_pair` sites are analysed like `nonreference` (window geometry is identical) and shown with a note.
2. The 3 nine-bp-target calls are marked `unsupported` (no automatic call; "needs instructor review").
3. When `donor_parents` lists both parents, the expected RIL allele is built from HEG4's haplotype.
4. Multi-allelic parental variants (`*` or several ALTs) are **masked** (a difference there is labelled "known
   parental variant") rather than applied.
5. For reference-genome sites the retained TSD copy after excision is the **left** copy (genomic coordinates of the
   empty allele follow the left copy).
6. Indels are left-normalized before writing a signature. Concordance is judged on reconstructed sequence and net
   indel size, not raw signature strings, because pipeline position conventions are unverified.

---

## Amendments after Milestone 0 (2026-12-13)

These override the task text below where they conflict:
- Locus JSON has **`variantsByPopulation: Record<population, Variant[]>`**, not `variants`, and **no `siteSource`**
  (it is per index entry). Variants carry **`partial: boolean`**. Locus files also have `siteStart`/`siteEnd`.
  The real schema is `src/core/schema.ts` (Task 8 as implemented).
- Task 13: signature becomes `buildExpectedAlleles(locus, population, parent, mping)`; variants are
  `locus.variantsByPopulation[population] ?? []`; `partial` variants are always masked, never applied.
- Feature strand may be `+`, `-` or `.` (intergenic).
- Milestone 1 changes: `mottTrim(quals, cutoffError = DEFAULT_TRIM_CUTOFF /* 0.05 */)` — settings use
  `trimCutoff: 0.05` instead of `trimQ: 20`. `secondaryPeakRatios` uses a ±2-sample window.
- **User decision 2026-12-14 (call policy = cautious):** lone substitutions → inconclusive (tentative complex);
  events outside TSD±20 need quality ≥ 30 (`minFarEventQ`); 1-bp indels in homopolymers ≥ 6 (`minHomopolymerRun`)
  outside TSD±20 → inconclusive; downstream mixing (≥ `maxMixedPositions` 3 mixed positions in event window) →
  inconclusive; any event overlapping a masked parental variant that doesn't reproduce its ALT → inconclusive;
  unaligned read tails (> 3 bases) before eventWin ± 30 → inconclusive. Event window = TSD ± 60.
- **Controller decision 2026-12-14:** substitutions outside TSD±20 that accompany an indel are excluded from the
  call/signature (`uncountedEvents`) with a note; within ±20 they still make `complex_footprint`.
- **User decision 2026-12-13 (EG4 vs HEG4):** in populations whose variants carry both `HEG4` and `EG4` labels
  (Pop2, Pop3), the HEG4-side parent gets only variants labelled with **both** HEG4 and EG4; variants labelled with
  exactly one of them are **masked**. Pop1 (no EG4 labels) uses HEG4 labels as-is. Implement in Task 13's
  `applyVariants` as an `isAppliedFor(variant, parent, population)` rule with tests.

---

# Milestone 0 — Scaffolding, tooling, CI, data prep

### Task 1: pixi environment and repo hygiene

**Files:**
- Create: `pixi.toml`, `pixi.lock` (generated)
- Modify: `.gitignore`

**Step 1: Create worktree**

```bash
git worktree add .worktrees/m0-scaffold -b feat/m0-scaffold main
cd .worktrees/m0-scaffold
```

**Step 2: Init pixi and add tools (pixi pins resolved versions)**

```bash
pixi init --format pixi .
pixi workspace channel list            # expect conda-forge
pixi add "nodejs=22.*" pnpm "python=3.12.*" pytest biopython
pixi run node --version                # expect v22.x
pixi run pnpm --version
```

If pixi warns about the cache on NFS, that is informational (it auto-redirects to /scratch).

**Step 3: Set platforms so CI (ubuntu) and student/instructor laptops resolve**

```bash
pixi workspace platform add linux-64 osx-arm64 osx-64 win-64
```

**Step 4: Append to `.gitignore`**

```gitignore
# Private derived data and outputs
private/
results/
logs/
```

**Step 5: Commit**

```bash
git add pixi.toml pixi.lock .gitignore .gitattributes 2>/dev/null; git add pixi.toml pixi.lock .gitignore
git commit -m "chore: pixi environment with node 22, pnpm, python"
```

---

### Task 2: Vite + React + TypeScript skeleton

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `src/main.tsx`, `src/ui/App.tsx`,
  `src/vite-env.d.ts`

**Step 1: Init package and install deps**

```bash
pixi run pnpm init
pixi run pnpm add react react-dom zod
pixi run pnpm view typescript-eslint peerDependencies   # note supported typescript range
pixi run pnpm add -D vite @vitejs/plugin-react "typescript@<newest version satisfying that range>" \
  @types/react @types/react-dom @types/node vitest tsx
```

Set `"type": "module"` and `"private": true` in `package.json`, plus scripts:

```json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit -p tsconfig.json && vite build",
    "preview": "vite preview",
    "typecheck": "tsc --noEmit -p tsconfig.json",
    "test": "vitest run",
    "test:watch": "vitest",
    "e2e": "playwright test",
    "lint": "eslint ."
  }
}
```

**Step 2: `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noEmit": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "types": ["vite/client", "node"],
    "baseUrl": ".",
    "paths": { "@/*": ["src/*"] }
  },
  "include": ["src", "tests", "scripts/**/*.ts", "vite.config.ts", "playwright.config.ts"]
}
```

**Step 3: `vite.config.ts`** (base path comes from env so Pages can serve under `/<repo>/`)

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  worker: { format: "es" },
  test: { include: ["tests/unit/**/*.test.ts", "tests/private/**/*.test.ts"] },
});
```

(If `test` is a type error in `defineConfig`, import `defineConfig` from `vitest/config` instead.)

**Step 4: Minimal app**

`index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>mPing Excision Explorer</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`src/main.tsx`:

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/ui/App";
import "@/index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

`src/ui/App.tsx`:

```tsx
export function App() {
  return <h1>mPing Excision Explorer</h1>;
}
```

`src/index.css`: empty for now (Tailwind added in Task 4). `src/vite-env.d.ts`: `/// <reference types="vite/client" />`.

**Step 5: Verify**

```bash
pixi run pnpm typecheck     # no output, exit 0
pixi run pnpm build         # dist/ created
```

**Step 6: Commit** `git add -A && git commit -m "chore: vite react typescript skeleton"`
(pnpm-lock.yaml must be included.)

---

### Task 3: Lint with the `src/core` purity boundary

**Files:** Create `eslint.config.js`; Test: `tests/lint/core-boundary.fixture.ts` (temporary)

**Step 1: Install**

```bash
pixi run pnpm add -D eslint @eslint/js typescript-eslint eslint-plugin-react-hooks globals
```

**Step 2: `eslint.config.js`**

```js
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist", "playwright-report", "test-results", "public/wasm"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { "react-hooks": reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    // Science code must stay framework-free and testable in Node.
    files: ["src/core/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["react", "react-dom", "react/*"], message: "src/core must not import React." },
          { group: ["@/ui/*", "../ui/*", "@/workers/*"], message: "src/core must not import UI or worker code." },
        ],
      }],
    },
  },
);
```

**Step 3: Write the failing check** — create `src/core/__boundary_probe.ts` containing `import "react";`

Run: `pixi run pnpm lint` → Expected: FAIL with "src/core must not import React."

**Step 4: Delete the probe**, rerun `pixi run pnpm lint` → PASS.

**Step 5: Commit** `git commit -am "chore: eslint with src/core purity boundary"` (add new files).

---

### Task 4: Tailwind v4 + shadcn/ui

**Step 1:** `pixi run pnpm add -D tailwindcss @tailwindcss/vite`; add `tailwindcss()` (from `@tailwindcss/vite`) to
the `plugins` array in `vite.config.ts`; set `src/index.css` to `@import "tailwindcss";`.

**Step 2:** `pixi run pnpm dlx shadcn@4.24.1 init --help` — read the flags, then run `init` choosing defaults
(Vite, `@/` alias, neutral base color). It writes `components.json`, `src/lib/utils.ts` and updates `index.css`.

**Step 3:** Add components used by the slice (check `add --help` first):
`pixi run pnpm dlx shadcn@4.24.1 add button card select radio-group textarea label alert badge`

**Step 4:** `pixi run pnpm build && pixi run pnpm lint` → both pass.

**Step 5: Commit** `git add -A && git commit -m "chore: tailwind v4 and shadcn/ui components"`

---

### Task 5: Vitest smoke + Playwright smoke

**Files:** Create `tests/unit/smoke.test.ts`, `playwright.config.ts`, `tests/e2e/smoke.spec.ts`

**Step 1: Failing unit test** `tests/unit/smoke.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { APP_NAME } from "@/core/meta";

describe("meta", () => {
  it("exposes the app name", () => {
    expect(APP_NAME).toBe("mPing Excision Explorer");
  });
});
```

Run `pixi run pnpm test` → FAIL (cannot resolve `@/core/meta`).

**Step 2:** `src/core/meta.ts`:

```ts
export const APP_NAME = "mPing Excision Explorer";
export const ASSEMBLY = "MSU7" as const;
```

Use `APP_NAME` in `App.tsx` heading. `pixi run pnpm test` → PASS.

**Step 3: Playwright**

```bash
pixi run pnpm add -D @playwright/test
pixi run pnpm exec playwright install chromium
```

If the browser fails to launch on the cluster (missing system libraries on Rocky 8), record the error in
`docs/progress/` and rely on CI for e2e; do not try to install system packages.

`playwright.config.ts`:

```ts
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e",
  use: { baseURL: "http://localhost:4173" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm build && pnpm preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
```

`tests/e2e/smoke.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("app loads", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "mPing Excision Explorer" })).toBeVisible();
});
```

Run `pixi run pnpm e2e` → PASS.

**Step 4: pixi tasks** — add to `pixi.toml`:

```toml
[tasks]
install = "pnpm install --frozen-lockfile"
dev = "pnpm dev"
lint = "pnpm lint"
typecheck = "pnpm typecheck"
test = "pnpm test"
e2e = "pnpm e2e"
build = "pnpm build"
pytest = "pytest -q tests/python"
prep-data = "python scripts/prep_data.py"
check = { depends-on = ["lint", "typecheck", "test", "pytest"] }
```

Verify `pixi run check` passes (pytest with no tests exits 5 — add the Task 7 tests before relying on `check`, or
temporarily run the others individually).

**Step 5: Commit** `git add -A && git commit -m "test: vitest and playwright smoke tests; pixi tasks"`

---

### Task 6: GitHub Actions — CI, Pages deploy, Dependabot

**Files:** Create `.github/workflows/ci.yml`, `.github/workflows/deploy.yml`, `.github/dependabot.yml`

`ci.yml`:

```yaml
name: CI
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7.0.1
      - uses: prefix-dev/setup-pixi@v0.11.3
        with:
          cache: true
          locked: true
      - run: pixi run install
      - run: pixi run lint
      - run: pixi run typecheck
      - run: pixi run test
      - run: pixi run pytest
      - run: pixi run build
      - run: pixi run pnpm exec playwright install --with-deps chromium
      - run: pixi run e2e
      - if: failure()
        uses: actions/upload-artifact@v7.0.2
        with:
          name: playwright-report
          path: playwright-report
```

`deploy.yml`:

```yaml
name: Deploy to GitHub Pages
on:
  push:
    branches: [main]
  workflow_dispatch:
permissions:
  contents: read
  pages: write
  id-token: write
concurrency:
  group: pages
  cancel-in-progress: false
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7.0.1
      - uses: prefix-dev/setup-pixi@v0.11.3
        with:
          cache: true
          locked: true
      - run: pixi run install
      - run: pixi run build
        env:
          VITE_BASE: /${{ github.event.repository.name }}/
      - uses: actions/configure-pages@v6.0.0
      - uses: actions/upload-pages-artifact@v5.0.0
        with:
          path: dist
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v5.0.1
```

Before committing, open each action's README at its pinned tag (via `gh api repos/<owner>/<repo>/readme?ref=<tag>`
or the web-fetch agent) and confirm the inputs used above (`cache`, `locked`, `path`, `page_url`) still exist.

`dependabot.yml`:

```yaml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule: { interval: monthly }
  - package-ecosystem: npm
    directory: /
    schedule: { interval: monthly }
```

Validate YAML locally: `pixi run python -c "import yaml,sys" 2>/dev/null || pixi add pyyaml` then
`pixi run python -c "import yaml;[yaml.safe_load(open(f)) for f in ['.github/workflows/ci.yml','.github/workflows/deploy.yml','.github/dependabot.yml']];print('ok')"`.

**Commit** `git add .github && git commit -m "ci: lint/test/build/e2e workflow, pages deploy, dependabot"`

> **USER DECISION (park here):** creating the GitHub repo and pushing is outward-facing. Ask the user for the repo
> name/owner and visibility before `gh repo create`. Pages must be enabled with source "GitHub Actions". CI cannot be
> confirmed green until pushed.

---

### Task 7: mPing reference + Python data-prep script

**Files:**
- Create: `reference/mping.fa`, `reference/PROVENANCE.md`
- Create: `scripts/prep_data.py`
- Test: `tests/python/test_prep_data.py`

**Step 1: Copy mPing with provenance**

```bash
mkdir -p reference
cp <Burst_Dynamics_paper1 repo>/inputs/external/relocate2_raw_workflow/lib/mping.fa reference/mping.fa
sha256sum reference/mping.fa
```

`reference/PROVENANCE.md`: source path, sha256, date, and the verification (430 bp; identical to
`te_reference_library/mPing_Ping_Pong.fa` mPing; equals reverse complement of MSU7 Chr1:24779771-24780200; TSD TAA).

**Step 2: Write failing tests** `tests/python/test_prep_data.py`:

```python
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "prep_data.py"
FORBIDDEN = {"footprint_signature", "footprint_status", "call_status", "quality", "support_reads",
             "insertion_reads", "kmer_validation", "analysis_flag", "footprint_net_indel_bp",
             "expected_excised_bp", "student", "sheet_notes"}
SITE_COLS = ["entry_id", "dropdown_label", "population", "line", "parent_other", "parent_heg4", "analysis_flag",
             "locus_id", "in_cohort", "donor_parents", "site_source", "chrom", "site_start", "site_end",
             "call_status", "quality", "support_reads", "insertion_reads", "footprint_status",
             "footprint_signature", "footprint_net_indel_bp", "kmer_validation", "lines_excised_at_locus",
             "window_start", "window_end", "window_length", "target_start_in_seq", "target_length",
             "expected_excised_bp", "expected_inserted_bp", "n_parent_variants_in_window",
             "parent_variants_in_window", "site_feature_class", "site_feature_types", "site_genes"]
MPING = "GGCCAGTCACAATGG" + "A" * 400 + "CCATTGTGACTGGCC"   # 430 bp, fake interior


def row(**kw):
    base = {c: "" for c in SITE_COLS}
    base.update(kw)
    return "\t".join(str(base[c]) for c in SITE_COLS)


@pytest.fixture
def inputs(tmp_path):
    nonref_seq = "C" * 10 + "TAA" + "G" * 10                      # window 23 bp, TSD at 11..13
    ref_seq = "C" * 10 + "TAA" + MPING + "TAA" + "G" * 10          # window 456 bp, element at 14..443
    d = tmp_path / "in"
    d.mkdir()
    (d / "sites.tsv").write_text("\n".join([
        "\t".join(SITE_COLS),
        row(entry_id="Pop1|RIL1|Chr1:111-113", population="Pop1", line="RIL1", parent_other="NB",
            parent_heg4="HEG4", locus_id="Chr1:111-113", donor_parents="HEG4", site_source="nonreference",
            chrom="Chr1", site_start=111, site_end=113, call_status="excised_clean", quality="high",
            footprint_status="footprint", footprint_signature="108_D_3", footprint_net_indel_bp=-3,
            window_start=101, window_end=123, window_length=23, target_start_in_seq=11, target_length=3,
            expected_inserted_bp=456, parent_variants_in_window="105:C>T[HEG4];106:CC>*,C[NB/HEG4]",
            site_feature_class="intergenic", site_genes=""),
        row(entry_id="Pop1|RIL2|Chr2:214-643", population="Pop1", line="RIL2", parent_other="NB",
            parent_heg4="HEG4", locus_id="Chr2:214-643", donor_parents="NB;HEG4", site_source="reference_genome",
            chrom="Chr2", site_start=214, site_end=643, call_status="excised_clean", footprint_signature="Perfect",
            window_start=201, window_end=656, window_length=456, target_start_in_seq=14, target_length=430,
            expected_inserted_bp=456, site_feature_class="CDS", site_genes="LOC_Os02g00010"),
        row(entry_id="Pop1|RIL3|Chr3:311-319", population="Pop1", line="RIL3", parent_other="NB",
            parent_heg4="HEG4", locus_id="Chr3:311-319", donor_parents="HEG4", site_source="nonreference",
            chrom="Chr3", site_start=311, site_end=319, window_start=301, window_end=329, window_length=29,
            target_start_in_seq=11, target_length=9, expected_inserted_bp=462),
    ]) + "\n")
    (d / "windows.fa").write_text(
        f">Chr1:111-113 Chr1:101-123 MSU7 target_in_seq=11+3 site_source=nonreference\n{nonref_seq}\n"
        f">Chr2:214-643 Chr2:201-656 MSU7 target_in_seq=14+430 site_source=reference_genome\n{ref_seq}\n"
        f">Chr3:311-319 Chr3:301-329 MSU7 target_in_seq=11+9 site_source=nonreference\n{'A' * 29}\n")
    (d / "features.tsv").write_text(
        "locus_id\ttype\tgene_id\tstrand\tstart_in_window\tend_in_window\tgenome_start\tgenome_end\n"
        "Chr2:214-643\tCDS\tLOC_Os02g00010\t+\t1\t456\t150\t900\n")
    (d / "traces.tsv").write_text("trace_path\tline\tstudent\tsheet_notes\tentry_id\n"
                                  "x/RIL1_F.ab1\tRIL1\tAlice\tbad\tPop1|RIL1|Chr1:111-113\n")
    (d / "mping.fa").write_text(f">mPing\n{MPING}\n")
    return d, tmp_path / "out"


def run(d, out, *extra):
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--sites", d / "sites.tsv", "--windows", d / "windows.fa",
         "--features", d / "features.tsv", "--traces", d / "traces.tsv", "--mping", d / "mping.fa",
         "--public-out", out / "public", "--private-out", out / "private", *extra],
        capture_output=True, text=True)


def all_keys(obj):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield k
            yield from all_keys(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from all_keys(v)


def test_public_output_has_no_answers(inputs):
    d, out = inputs
    r = run(d, out)
    assert r.returncode == 0, r.stderr
    for f in (out / "public").rglob("*.json"):
        text = f.read_text()
        assert not FORBIDDEN & set(all_keys(json.loads(text))), f
        assert "Alice" not in text and "108_D_3" not in text


def test_index_labels_and_parents(inputs):
    d, out = inputs
    run(d, out)
    idx = json.loads((out / "public" / "index.json").read_text())
    e = {x["entryId"]: x for x in idx["entries"]}
    assert e["Pop1|RIL1|Chr1:111-113"]["label"] == "RIL1 | Chr1:111 | intergenic"
    assert e["Pop1|RIL2|Chr2:214-643"]["donorParents"] == ["NB", "HEG4"]
    assert idx["assembly"] == "MSU7"


def test_geometry(inputs):
    d, out = inputs
    run(d, out)
    loci = out / "public" / "loci"
    assert json.loads((loci / "Chr1_111-113.json").read_text())["geometry"] == "empty_window"
    assert json.loads((loci / "Chr2_214-643.json").read_text())["geometry"] == "inserted_window"
    bad = json.loads((loci / "Chr3_311-319.json").read_text())
    assert bad["geometry"] == "unsupported" and "9 bp" in bad["unsupportedReason"]


def test_variants_parsed(inputs):
    d, out = inputs
    run(d, out)
    v = json.loads((out / "public" / "loci" / "Chr1_111-113.json").read_text())["variants"]
    assert v == [
        {"pos": 105, "ref": "C", "alts": ["T"], "parents": ["HEG4"]},
        {"pos": 106, "ref": "CC", "alts": ["*", "C"], "parents": ["NB", "HEG4"]},
    ]


def test_private_answer_key(inputs):
    d, out = inputs
    run(d, out)
    key = json.loads((out / "private" / "answer_key.json").read_text())
    assert key["entries"]["Pop1|RIL1|Chr1:111-113"]["footprint_signature"] == "108_D_3"
    assert key["traces"][0]["student"] == "Alice"


def test_rerun_is_idempotent_and_refuses_silent_overwrite(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    r2 = run(d, out)
    assert r2.returncode == 0 and "unchanged" in r2.stdout
    (out / "public" / "index.json").write_text("{}")
    r3 = run(d, out)
    assert r3.returncode != 0 and "--force" in r3.stderr
    assert run(d, out, "--force").returncode == 0


def test_window_length_mismatch_fails(inputs):
    d, out = inputs
    fa = (d / "windows.fa").read_text().replace("C" * 10 + "TAA" + "G" * 10, "C" * 9 + "TAA" + "G" * 10, 1)
    (d / "windows.fa").write_text(fa)
    r = run(d, out)
    assert r.returncode != 0 and "length" in r.stderr
```

Run `pixi run pytest` → FAIL (script missing).

**Step 3: Implement `scripts/prep_data.py`**

```python
#!/usr/bin/env python3
"""Convert private input tables into scrubbed public JSON + a private answer key.

Public output (committed): index.json, loci/<locus>.json, mping.json, manifest.json
Private output (git-ignored): answer_key.json
Deterministic; refuses to overwrite changed outputs without --force.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path

ASSEMBLY = "MSU7"
MPING_LEN = 430
TSD_LEN = 3
ANSWER_COLS = ["call_status", "quality", "support_reads", "insertion_reads", "footprint_status",
               "footprint_signature", "footprint_net_indel_bp", "kmer_validation", "analysis_flag",
               "in_cohort", "expected_excised_bp", "lines_excised_at_locus"]
HEADER_RE = re.compile(r"^>(\S+)\s+(\S+):(\d+)-(\d+)\s+(\S+)\s+target_in_seq=(\d+)\+(\d+)")
VARIANT_RE = re.compile(r"^(\d+):([ACGTN]+)>([ACGTN*,]+)\[([A-Za-z0-9/]+)\]$")


def log(msg: str) -> None:
    print(f"[prep_data {datetime.now().isoformat(timespec='seconds')}] {msg}")


def read_tsv(path: Path) -> list[dict[str, str]]:
    with path.open(newline="") as fh:
        return list(csv.DictReader(fh, delimiter="\t"))


def read_fasta(path: Path) -> dict[str, dict]:
    records, name, meta, seq = {}, None, None, []
    for line in path.read_text().splitlines():
        if line.startswith(">"):
            if name:
                records[name] = {**meta, "sequence": "".join(seq).upper()}
            m = HEADER_RE.match(line)
            if not m:
                name, meta, seq = line[1:].split()[0], {}, []
                continue
            name = m.group(1)
            meta = {"chrom": m.group(2), "start": int(m.group(3)), "end": int(m.group(4)),
                    "assembly": m.group(5), "target_start": int(m.group(6)), "target_length": int(m.group(7))}
            seq = []
        elif line.strip():
            seq.append(line.strip())
    if name:
        records[name] = {**meta, "sequence": "".join(seq).upper()}
    return records


def parse_variants(field: str) -> list[dict]:
    out = []
    for tok in filter(None, (t.strip() for t in field.split(";"))):
        m = VARIANT_RE.match(tok)
        if not m:
            raise ValueError(f"Unparseable parental variant: {tok!r}")
        out.append({"pos": int(m.group(1)), "ref": m.group(2), "alts": m.group(3).split(","),
                    "parents": m.group(4).split("/")})
    return out


def geometry(site: dict, window_len: int) -> tuple[str, str | None]:
    src, tlen = site["site_source"], int(site["target_length"])
    inserted = int(site["expected_inserted_bp"])
    if src == "reference_genome":
        if tlen == MPING_LEN and inserted == window_len:
            return "inserted_window", None
        return "unsupported", f"reference site with target span {tlen} bp; needs instructor review"
    if src in ("nonreference", "adjacent_pair"):
        if tlen == TSD_LEN and inserted - window_len == MPING_LEN + TSD_LEN:
            return "empty_window", None
        return "unsupported", f"target span is {tlen} bp (expected {TSD_LEN} bp); needs instructor review"
    return "unsupported", f"unknown site_source {src!r}"


def locus_file(locus_id: str) -> str:
    return locus_id.replace(":", "_") + ".json"


def label(site: dict) -> str:
    return f"{site['line']} | {site['chrom']}:{int(site['site_start'])} | {site['site_feature_class'] or 'unknown'}"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(args) -> tuple[dict[Path, str], dict[Path, str]]:
    sites = read_tsv(args.sites)
    windows = read_fasta(args.windows)
    features = read_tsv(args.features)
    traces = read_tsv(args.traces)
    mping = "".join(l.strip() for l in args.mping.read_text().splitlines() if not l.startswith(">")).upper()
    if len(mping) != MPING_LEN:
        raise ValueError(f"mPing length {len(mping)} != {MPING_LEN}")

    feats_by_locus: dict[str, list] = {}
    for f in features:
        feats_by_locus.setdefault(f["locus_id"], []).append({
            "type": f["type"], "geneId": f["gene_id"], "strand": f["strand"],
            "startInWindow": int(f["start_in_window"]), "endInWindow": int(f["end_in_window"]),
            "genomeStart": int(f["genome_start"]), "genomeEnd": int(f["genome_end"])})

    public: dict[Path, str] = {}
    private: dict[Path, str] = {}
    entries, answers, loci_done = [], {}, {}
    for s in sites:
        lid = s["locus_id"]
        w = windows.get(lid)
        if w is None:
            raise ValueError(f"No window sequence for locus {lid}")
        wlen = int(s["window_length"])
        if len(w["sequence"]) != wlen or w["end"] - w["start"] + 1 != wlen:
            raise ValueError(f"Window length mismatch for {lid}: fasta {len(w['sequence'])}, table {wlen}")
        if lid not in loci_done:
            geo, reason = geometry(s, wlen)
            loci_done[lid] = {
                "locusId": lid, "chrom": s["chrom"], "assembly": ASSEMBLY,
                "windowStart": int(s["window_start"]), "windowEnd": int(s["window_end"]),
                "sequence": w["sequence"], "targetStartInSeq": int(s["target_start_in_seq"]),
                "targetLength": int(s["target_length"]), "siteSource": s["site_source"],
                "geometry": geo, "unsupportedReason": reason,
                "variants": parse_variants(s["parent_variants_in_window"]),
                "features": feats_by_locus.get(lid, [])}
        entries.append({
            "entryId": s["entry_id"], "label": label(s), "population": s["population"], "line": s["line"],
            "locusId": lid, "locusFile": locus_file(lid), "parentOther": s["parent_other"],
            "parentHeg4": s["parent_heg4"], "donorParents": [p for p in s["donor_parents"].split(";") if p],
            "siteSource": s["site_source"], "siteFeatureClass": s["site_feature_class"],
            "siteGenes": [g for g in s["site_genes"].split(";") if g]})
        answers[s["entry_id"]] = {c: s.get(c, "") for c in ANSWER_COLS}

    entries.sort(key=lambda e: (e["population"], e["line"], e["locusId"]))
    dump = lambda o: json.dumps(o, indent=1, sort_keys=True) + "\n"
    public[Path("index.json")] = dump({"assembly": ASSEMBLY, "entries": entries})
    for lid, rec in sorted(loci_done.items()):
        public[Path("loci") / locus_file(lid)] = dump(rec)
    public[Path("mping.json")] = dump({"name": "mPing", "length": MPING_LEN, "sequence": mping})
    public[Path("manifest.json")] = dump({
        "assembly": ASSEMBLY, "dataVersion": "v1",
        "inputs": {p.name: sha256(p) for p in (args.sites, args.windows, args.features, args.mping)}})
    private[Path("answer_key.json")] = dump({"entries": answers, "traces": traces})
    return public, private


def write_all(outputs: dict[Path, str], root: Path, force: bool) -> None:
    changed = [p for p, txt in outputs.items() if (root / p).exists() and (root / p).read_text() != txt]
    if changed and not force:
        sys.exit(f"ERROR: {len(changed)} existing output(s) in {root} differ (e.g. {changed[0]}); "
                 f"rerun with --force to overwrite.")
    n_written = 0
    for p, txt in outputs.items():
        dest = root / p
        if dest.exists() and dest.read_text() == txt:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".tmp")
        tmp.write_text(txt)
        tmp.replace(dest)
        n_written += 1
    log(f"{root}: {n_written} written, {len(outputs) - n_written} unchanged")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ex = Path("input/excision_data")
    ap.add_argument("--sites", type=Path, default=ex / "excision_app_sites_v1.tsv")
    ap.add_argument("--windows", type=Path, default=ex / "excision_app_windows_v1.fa")
    ap.add_argument("--features", type=Path, default=ex / "excision_app_window_features_v1.tsv")
    ap.add_argument("--traces", type=Path, default=ex / "sanger_traces_v1.tsv")
    ap.add_argument("--mping", type=Path, default=Path("reference/mping.fa"))
    ap.add_argument("--public-out", type=Path, default=Path("public/data"))
    ap.add_argument("--private-out", type=Path, default=Path("private"))
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    for p in (args.sites, args.windows, args.features, args.traces, args.mping):
        if not p.is_file():
            sys.exit(f"ERROR: Missing input: {p}")
    log(f"inputs: {args.sites}, {args.windows}, {args.features}, {args.traces}, {args.mping}")
    try:
        public, private = build(args)
    except ValueError as e:
        sys.exit(f"ERROR: {e}")
    write_all(public, args.public_out, args.force)
    write_all(private, args.private_out, args.force)


if __name__ == "__main__":
    main()
```

Note: the "unchanged" check in the test looks for the word in stdout; `write_all` logs "N unchanged".

**Step 4:** `pixi run pytest` → all PASS.

**Step 5: Run on real data**

```bash
pixi run prep-data
ls public/data/loci | wc -l          # expect 726
du -sh public/data                   # expect a few MB
python3 -c "import json;d=json.load(open('public/data/index.json'));print(len(d['entries']))"   # 3077
grep -l '"unsupported"' public/data/loci/*.json | wc -l   # expect 1 locus (Chr3:3872634-3872642)
```

If any real-data error appears (e.g. an unparseable variant), fix the parser with a new failing test first.

**Step 6: Commit**

```bash
git add reference scripts/prep_data.py tests/python public/data
git commit -m "feat: data prep script producing scrubbed public JSON and private answer key"
```

---

### Task 8: Public data schema + privacy guard (runs in CI)

**Files:** Create `src/core/schema.ts`; Test `tests/unit/public-data.test.ts`

**Step 1: Failing test**

```ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { IndexSchema, LocusSchema, MpingSchema } from "@/core/schema";

const DATA = "public/data";
const FORBIDDEN = /footprint_signature|footprint_status|call_status|support_reads|insertion_reads|kmer_validation|analysis_flag|"student"|sheet_notes|"quality"/;

describe("public data", () => {
  it("index matches schema", () => {
    IndexSchema.parse(JSON.parse(readFileSync(join(DATA, "index.json"), "utf8")));
  });
  it("every locus file matches schema", () => {
    for (const f of readdirSync(join(DATA, "loci"))) {
      LocusSchema.parse(JSON.parse(readFileSync(join(DATA, "loci", f), "utf8")));
    }
  });
  it("mping is 430 bp", () => {
    expect(MpingSchema.parse(JSON.parse(readFileSync(join(DATA, "mping.json"), "utf8"))).sequence).toHaveLength(430);
  });
  it("contains no answer-key fields", () => {
    const files = ["index.json", "mping.json", "manifest.json", ...readdirSync(join(DATA, "loci")).map((f) => `loci/${f}`)];
    for (const f of files) expect(readFileSync(join(DATA, f), "utf8")).not.toMatch(FORBIDDEN);
  });
});
```

Run → FAIL (schema module missing).

**Step 2: `src/core/schema.ts`**

```ts
import { z } from "zod";

export const VariantSchema = z.object({
  pos: z.number().int().positive(),
  ref: z.string().regex(/^[ACGTN]+$/),
  alts: z.array(z.string().regex(/^([ACGTN]+|\*)$/)).min(1),
  parents: z.array(z.string()).min(1),
});

export const FeatureSchema = z.object({
  type: z.string(), geneId: z.string(), strand: z.enum(["+", "-", "."]),
  startInWindow: z.number().int(), endInWindow: z.number().int(),
  genomeStart: z.number().int(), genomeEnd: z.number().int(),
});

export const LocusSchema = z.object({
  locusId: z.string(), chrom: z.string(), assembly: z.literal("MSU7"),
  windowStart: z.number().int().positive(), windowEnd: z.number().int().positive(),
  sequence: z.string().regex(/^[ACGTN]+$/),
  targetStartInSeq: z.number().int().positive(), targetLength: z.number().int().positive(),
  siteSource: z.enum(["nonreference", "reference_genome", "adjacent_pair"]),
  geometry: z.enum(["empty_window", "inserted_window", "unsupported"]),
  unsupportedReason: z.string().nullable(),
  variants: z.array(VariantSchema),
  features: z.array(FeatureSchema),
}).refine((l) => l.sequence.length === l.windowEnd - l.windowStart + 1, "sequence length != window span");

export const IndexEntrySchema = z.object({
  entryId: z.string(), label: z.string(), population: z.string(), line: z.string(),
  locusId: z.string(), locusFile: z.string(), parentOther: z.string(), parentHeg4: z.string(),
  donorParents: z.array(z.string()).min(1), siteSource: z.string(),
  siteFeatureClass: z.string(), siteGenes: z.array(z.string()),
});

export const IndexSchema = z.object({ assembly: z.literal("MSU7"), entries: z.array(IndexEntrySchema) });
export const MpingSchema = z.object({ name: z.literal("mPing"), length: z.literal(430), sequence: z.string().regex(/^[ACGT]{430}$/) });

export type Locus = z.infer<typeof LocusSchema>;
export type IndexEntry = z.infer<typeof IndexEntrySchema>;
export type ParentalVariant = z.infer<typeof VariantSchema>;
export type Feature = z.infer<typeof FeatureSchema>;
```

**Step 3:** `pixi run test` → PASS. (If a real strand value is outside `+ - .`, extend the enum only after checking
the source table.)

**Step 4: Commit** `git commit -am "test: public data schema and answer-leak guard"` (add new files).

**Milestone 0 exit:** `pixi run check && pixi run build && pixi run e2e` green. Write
`docs/progress/2026-12-XX-m0.md` (date/time, what worked, what failed, commands). Open a PR (after the user has
approved repo creation in Task 6), let CI run, merge, remove the worktree.

---

# Milestone 1 — AB1 parser + chromatogram

Worktree: `git worktree add .worktrees/m1-abif -b feat/m1-abif main`

### Task 9: Golden fixture from an independent reader (Biopython)

**Files:** Create `scripts/make_abif_golden.py`, `tests/fixtures/abif/B_206_F_B07_061.ab1` (copy),
`tests/fixtures/abif/B_206_F_B07_061.golden.json`

**Step 1:** Copy the trace (never move):

```bash
mkdir -p tests/fixtures/abif
cp input/sanger_traces/8-11-26-13_Rice_seq1/B_206_F_B07_061.ab1 tests/fixtures/abif/
chmod u+w tests/fixtures/abif/B_206_F_B07_061.ab1
```

**Step 2:** `scripts/make_abif_golden.py`:

```python
#!/usr/bin/env python3
"""Write a golden JSON for an AB1 file using Biopython's ABIF reader (independent of our TS parser)."""
import argparse, json
from pathlib import Path
from Bio import SeqIO

ap = argparse.ArgumentParser()
ap.add_argument("ab1", type=Path)
ap.add_argument("out", type=Path)
a = ap.parse_args()
rec = SeqIO.read(a.ab1, "abi")
raw = rec.annotations["abif_raw"]
order = raw["FWO_1"].decode()
golden = {
    "sampleName": raw["SMPL1"].decode(),
    "baseOrder": order,
    "bases": raw["PBAS2"].decode(),
    "quals": list(raw["PCON2"]),
    "peaks": list(raw["PLOC2"]),
    "traceLength": len(raw["DATA9"]),
    "channelHeads": {order[i]: list(raw[f"DATA{9 + i}"][:50]) for i in range(4)},
}
a.out.write_text(json.dumps(golden, indent=1) + "\n")
print(f"wrote {a.out}: {len(golden['bases'])} bases")
```

Run: `pixi run python scripts/make_abif_golden.py tests/fixtures/abif/B_206_F_B07_061.ab1 tests/fixtures/abif/B_206_F_B07_061.golden.json`
Expected: `371 bases`. (If Biopython returns `PCON2` as `str`, convert with `[ord(c) for c in ...]`.)

**Step 3: Commit** `git add scripts/make_abif_golden.py tests/fixtures/abif && git commit -m "test: golden AB1 fixture from biopython"`

---

### Task 10: ABIF parser

**Files:** Create `src/core/abif.ts`; Test `tests/unit/abif.test.ts`

**Step 1: Failing tests**

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AbifError, parseAbif } from "@/core/abif";

const buf = readFileSync("tests/fixtures/abif/B_206_F_B07_061.ab1");
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const golden = JSON.parse(readFileSync("tests/fixtures/abif/B_206_F_B07_061.golden.json", "utf8"));

describe("parseAbif", () => {
  const t = parseAbif(ab, "B_206_F_B07_061.ab1");
  it("matches biopython base calls, qualities and peaks", () => {
    expect(t.bases).toBe(golden.bases);
    expect(t.quals).toEqual(golden.quals);
    expect(t.peaks).toEqual(golden.peaks);
    expect(t.sampleName).toBe(golden.sampleName);
    expect(t.baseOrder).toBe(golden.baseOrder);
  });
  it("maps DATA9-12 to bases via FWO_", () => {
    for (const b of ["A", "C", "G", "T"] as const) {
      expect(t.channels[b]).toHaveLength(golden.traceLength);
      expect(Array.from(t.channels[b].slice(0, 50))).toEqual(golden.channelHeads[b]);
    }
  });
  it("rejects non-AB1 input", () => {
    expect(() => parseAbif(new TextEncoder().encode("hello world, not abif").buffer, "x.txt")).toThrow(AbifError);
  });
  it("rejects truncated files", () => {
    expect(() => parseAbif(ab.slice(0, 2000), "cut.ab1")).toThrow(AbifError);
  });
});
```

Run → FAIL.

**Step 2: Implement `src/core/abif.ts`**

```ts
/** ABIF (AB1) reader. Spec: Applied Biosystems "ABIF File Format" (big-endian, 28-byte directory entries). */
export type Base = "A" | "C" | "G" | "T";
export interface Trace {
  fileName: string;
  sampleName: string;
  bases: string;
  quals: number[];
  peaks: number[];
  channels: Record<Base, Int16Array>;
  baseOrder: string;
}

export class AbifError extends Error {}

interface DirEntry {
  elementType: number; numElements: number; dataSize: number; dataOffset: number; entryOffset: number;
}

const tag = (v: DataView, o: number) =>
  String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

function readDirectory(v: DataView): Map<string, DirEntry> {
  if (v.byteLength < 34 || tag(v, 0) !== "ABIF") throw new AbifError("This is not an AB1 file (no ABIF signature).");
  const n = v.getUint32(18);
  const dirOffset = v.getUint32(26);
  if (dirOffset + n * 28 > v.byteLength) throw new AbifError("AB1 file is truncated (directory out of range).");
  const dir = new Map<string, DirEntry>();
  for (let i = 0; i < n; i++) {
    const o = dirOffset + i * 28;
    dir.set(`${tag(v, o)}${v.getUint32(o + 4)}`, {
      elementType: v.getUint16(o + 8), numElements: v.getUint32(o + 12),
      dataSize: v.getUint32(o + 16), dataOffset: v.getUint32(o + 20), entryOffset: o,
    });
  }
  return dir;
}

function start(v: DataView, e: DirEntry): number {
  const s = e.dataSize <= 4 ? e.entryOffset + 20 : e.dataOffset;
  if (s + e.dataSize > v.byteLength) throw new AbifError("AB1 file is truncated (data out of range).");
  return s;
}

function get(dir: Map<string, DirEntry>, ...keys: string[]): DirEntry {
  for (const k of keys) { const e = dir.get(k); if (e) return e; }
  throw new AbifError(`AB1 file is missing required field ${keys.join(" / ")}.`);
}

const chars = (v: DataView, e: DirEntry) => {
  const s = start(v, e); let out = "";
  for (let i = 0; i < e.numElements; i++) out += String.fromCharCode(v.getUint8(s + i));
  return out;
};
const bytes = (v: DataView, e: DirEntry) => {
  const s = start(v, e); return Array.from({ length: e.numElements }, (_, i) => v.getUint8(s + i));
};
const shorts = (v: DataView, e: DirEntry) => {
  const s = start(v, e); const out = new Int16Array(e.numElements);
  for (let i = 0; i < e.numElements; i++) out[i] = v.getInt16(s + 2 * i);
  return out;
};
const pString = (v: DataView, e: DirEntry) => {
  const s = start(v, e); const len = v.getUint8(s); let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(v.getUint8(s + 1 + i));
  return out;
};

export function parseAbif(buffer: ArrayBuffer, fileName: string): Trace {
  const v = new DataView(buffer);
  const dir = readDirectory(v);
  const bases = chars(v, get(dir, "PBAS2", "PBAS1")).toUpperCase();
  const quals = bytes(v, get(dir, "PCON2", "PCON1"));
  const peaks = Array.from(shorts(v, get(dir, "PLOC2", "PLOC1")), (x) => x & 0xffff);
  const baseOrder = chars(v, get(dir, "FWO_1")).toUpperCase();
  if (!/^[ACGT]{4}$/.test(baseOrder)) throw new AbifError(`Unexpected base order "${baseOrder}".`);
  const channels = {} as Record<Base, Int16Array>;
  for (let i = 0; i < 4; i++) channels[baseOrder[i] as Base] = shorts(v, get(dir, `DATA${9 + i}`));
  if (quals.length !== bases.length || peaks.length !== bases.length)
    throw new AbifError("AB1 file has inconsistent base, quality and peak counts.");
  const sampleEntry = dir.get("SMPL1");
  return { fileName, sampleName: sampleEntry ? pString(v, sampleEntry) : fileName, bases, quals, peaks, channels, baseOrder };
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}
```

**Step 3:** `pixi run test` → PASS. Add a test for `sha256Hex` against `sha256sum tests/fixtures/abif/B_206_F_B07_061.ab1`
(red → green).

**Step 4: Bulk sanity (cluster only, private):** `tests/private/abif-all.test.ts` parses every `.ab1` under
`input/sanger_traces/` (skip "Copy of" folder) and asserts no throw:

```ts
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAbif } from "@/core/abif";

const ROOT = "input/sanger_traces";
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
  const p = join(d, f); return statSync(p).isDirectory() ? (f.startsWith("Copy of") ? [] : walk(p)) : p.endsWith(".ab1") ? [p] : [];
});

describe.skipIf(!existsSync(ROOT))("all real traces parse", () => {
  it("parses 288 traces", () => {
    const files = walk(ROOT);
    expect(files).toHaveLength(288);
    for (const f of files) { const b = readFileSync(f); parseAbif(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), f); }
  });
});
```

Note: `input/` lives in the main checkout, not the worktree. Symlink it into the worktree: `ln -s ../../input input`
(`input/` is git-ignored, so the symlink is too — verify with `git status`).

**Step 5: Commit** `git add -A && git commit -m "feat: ABIF parser validated against biopython"`

---

### Task 11: Read helpers — orientation, secondary peaks, Mott trim

**Files:** Create `src/core/sequence.ts`, `src/core/trim.ts`, `src/core/synthetic.ts`; Tests
`tests/unit/sequence.test.ts`, `tests/unit/trim.test.ts`, `tests/unit/synthetic.test.ts`

**Step 1: Failing tests**

```ts
// tests/unit/sequence.test.ts
import { describe, expect, it } from "vitest";
import { orientRead, reverseComplement, secondaryPeakRatios } from "@/core/sequence";
import { synthesizeTrace } from "@/core/synthetic";

describe("reverseComplement", () => {
  it("handles IUPAC and N", () => expect(reverseComplement("ACGTRYN")).toBe("NRYACGT"));
});

describe("secondaryPeakRatios", () => {
  it("is ~0 for clean peaks and ~fraction for mixed peaks", () => {
    const t = synthesizeTrace("ACGTACGT", { mixedAt: { 3: "A" }, mixedFraction: 0.5 });
    const r = secondaryPeakRatios(t);
    expect(r[0]).toBeLessThan(0.05);
    expect(r[3]).toBeCloseTo(0.5, 1);
  });
});

describe("orientRead", () => {
  const t = synthesizeTrace("AACCGGTTA", { qual: 30 });
  it("forward keeps order within trim", () => {
    const r = orientRead(t, { start: 1, end: 5 }, "forward");
    expect(r.seq).toBe("ACCG");
    expect(r.originalIndex).toEqual([1, 2, 3, 4]);
  });
  it("reverse complements and reverses metadata", () => {
    const r = orientRead(t, { start: 1, end: 5 }, "reverse");
    expect(r.seq).toBe("CGGT");
    expect(r.originalIndex).toEqual([4, 3, 2, 1]);
  });
});
```

```ts
// tests/unit/trim.test.ts
import { describe, expect, it } from "vitest";
import { mottTrim } from "@/core/trim";

describe("mottTrim", () => {
  it("keeps the high-quality core", () => {
    const q = [5, 8, 10, 40, 40, 40, 40, 40, 12, 6, 40, 3, 2];
    expect(mottTrim(q, 20)).toEqual({ start: 3, end: 8 });
  });
  it("returns empty range for all-bad reads", () => {
    expect(mottTrim([2, 3, 4], 20)).toEqual({ start: 0, end: 0 });
  });
});
```

(Check the first expectation by hand: with cutoff 0.01, Q40 adds ≈ +0.0099, Q12 adds ≈ −0.053, so the run ends
at index 7.)

```ts
// tests/unit/synthetic.test.ts
import { describe, expect, it } from "vitest";
import { synthesizeTrace } from "@/core/synthetic";

describe("synthesizeTrace", () => {
  it("places one peak per base on the right channel", () => {
    const t = synthesizeTrace("ACG", { spacing: 10 });
    expect(t.peaks).toEqual([10, 20, 30]);
    expect(t.channels.A[10]!).toBeGreaterThan(t.channels.C[10]!);
    expect(t.channels.G[30]!).toBeGreaterThan(t.channels.A[30]!);
  });
});
```

Run → FAIL.

**Step 2: Implement**

```ts
// src/core/sequence.ts
import type { Base, Trace } from "./abif";

const COMP: Record<string, string> = {
  A: "T", C: "G", G: "C", T: "A", R: "Y", Y: "R", S: "S", W: "W", K: "M", M: "K",
  B: "V", V: "B", D: "H", H: "D", N: "N", "-": "-",
};
export const reverseComplement = (s: string) =>
  Array.from(s.toUpperCase()).reverse().map((c) => COMP[c] ?? "N").join("");
export const isACGT = (c: string | undefined) => c === "A" || c === "C" || c === "G" || c === "T";

/** Second-highest / highest channel intensity at each called peak (0 = clean, ~1 = 50:50 mix). */
export function secondaryPeakRatios(t: Trace): number[] {
  return t.peaks.map((p) => {
    const v = (["A", "C", "G", "T"] as Base[]).map((b) => Math.max(0, t.channels[b][p] ?? 0)).sort((a, b) => b - a);
    return v[0]! > 0 ? v[1]! / v[0]! : 1;
  });
}

export interface OrientedRead {
  orientation: "forward" | "reverse";
  seq: string;
  quals: number[];
  secondary: number[];
  /** index into the original (untrimmed, forward) trace for each base of `seq` */
  originalIndex: number[];
}

export function orientRead(t: Trace, trim: { start: number; end: number }, orientation: "forward" | "reverse"): OrientedRead {
  const idx = Array.from({ length: trim.end - trim.start }, (_, k) => trim.start + k);
  if (orientation === "reverse") idx.reverse();
  const sec = secondaryPeakRatios(t);
  const seqF = idx.map((i) => t.bases[i] ?? "N").join("");
  return {
    orientation,
    seq: orientation === "forward" ? seqF : Array.from(seqF).map((c) => COMP[c] ?? "N").join(""),
    quals: idx.map((i) => t.quals[i] ?? 0),
    secondary: idx.map((i) => sec[i] ?? 1),
    originalIndex: idx,
  };
}
```

```ts
// src/core/trim.ts
/** Modified Mott trimming (as in phred/Staden): max-scoring run of (cutoff - errorProb). Half-open range. */
export function mottTrim(quals: ArrayLike<number>, cutoffQ = 20): { start: number; end: number } {
  const cutoff = 10 ** (-cutoffQ / 10);
  let best = 0, bestStart = 0, bestEnd = 0, run = 0, runStart = 0;
  for (let i = 0; i < quals.length; i++) {
    run += cutoff - 10 ** (-(quals[i] ?? 0) / 10);
    if (run <= 0) { run = 0; runStart = i + 1; continue; }
    if (run > best) { best = run; bestStart = runStart; bestEnd = i + 1; }
  }
  return { start: bestStart, end: bestEnd };
}
```

```ts
// src/core/synthetic.ts
import type { Base, Trace } from "./abif";

export interface SynthOptions {
  spacing?: number; sigma?: number; height?: number; qual?: number;
  mixedAt?: Record<number, string>; mixedFraction?: number; quals?: number[];
}

/** Simulated chromatogram for tests and negative controls (never presented as real data). */
export function synthesizeTrace(seq: string, o: SynthOptions = {}): Trace {
  const spacing = o.spacing ?? 12, sigma = o.sigma ?? 2.5, height = o.height ?? 1000;
  const len = spacing * (seq.length + 1);
  const channels = { A: new Int16Array(len), C: new Int16Array(len), G: new Int16Array(len), T: new Int16Array(len) };
  const add = (b: string, center: number, amp: number) => {
    if (!(b in channels)) return;
    for (let x = Math.max(0, center - 4 * sigma); x < Math.min(len, center + 4 * sigma); x++)
      channels[b as Base][x]! += Math.round(amp * Math.exp(-((x - center) ** 2) / (2 * sigma * sigma)));
  };
  const peaks = Array.from(seq, (_, i) => spacing * (i + 1));
  Array.from(seq.toUpperCase()).forEach((b, i) => {
    add(b, peaks[i]!, height);
    const m = o.mixedAt?.[i];
    if (m) add(m, peaks[i]!, height * (o.mixedFraction ?? 0.5));
  });
  return {
    fileName: "synthetic", sampleName: "synthetic", bases: seq.toUpperCase(),
    quals: o.quals ?? Array(seq.length).fill(o.qual ?? 40), peaks, channels, baseOrder: "GATC",
  };
}
```

**Step 3:** `pixi run test` → PASS. **Step 4: Commit** `feat: read orientation, secondary peaks, Mott trim, synthetic traces`.

---

### Task 12: Chromatogram geometry + canvas component

**Files:** Create `src/core/chromatogram.ts`, `src/ui/Chromatogram.tsx`; Test `tests/unit/chromatogram.test.ts`

**Step 1: Failing test**

```ts
import { describe, expect, it } from "vitest";
import { chromatogramGeometry } from "@/core/chromatogram";
import { synthesizeTrace } from "@/core/synthetic";

describe("chromatogramGeometry", () => {
  const t = synthesizeTrace("ACGT", { spacing: 10 });  // peaks 10,20,30,40; length 50
  const g = chromatogramGeometry(t, { start: 0, end: 50 }, 100, 50);
  it("has one path per channel with one point per pixel column", () => {
    expect(g.paths.map((p) => p.base).sort()).toEqual(["A", "C", "G", "T"]);
    expect(g.paths[0]!.points).toHaveLength(100);
  });
  it("puts the tallest peak at the top", () => {
    const a = g.paths.find((p) => p.base === "A")!;
    expect(Math.min(...a.points.map(([, y]) => y))).toBeCloseTo(0, 0);
  });
  it("positions base labels at peak x", () => {
    expect(g.labels.map((l) => [l.base, l.x])).toEqual([["A", 20], ["C", 40], ["G", 60], ["T", 80]]);
  });
  it("only labels bases inside the view", () => {
    expect(chromatogramGeometry(t, { start: 15, end: 35 }, 40, 50).labels.map((l) => l.base)).toEqual(["C", "G"]);
  });
});
```

Run → FAIL.

**Step 2: Implement `src/core/chromatogram.ts`**

```ts
import type { Base, Trace } from "./abif";

export interface ChromatogramGeometry {
  paths: { base: Base; points: [number, number][] }[];
  labels: { index: number; base: string; qual: number; x: number }[];
}

/** Pure layout: trace samples [view.start, view.end) → pixel polylines (max per column) + base labels. */
export function chromatogramGeometry(t: Trace, view: { start: number; end: number }, width: number, height: number): ChromatogramGeometry {
  const span = Math.max(1, view.end - view.start);
  const bases: Base[] = ["A", "C", "G", "T"];
  const cols = bases.map((b) => {
    const ch = t.channels[b];
    return Array.from({ length: width }, (_, x) => {
      const s0 = view.start + Math.floor((x * span) / width);
      const s1 = Math.max(s0 + 1, view.start + Math.floor(((x + 1) * span) / width));
      let m = 0;
      for (let s = s0; s < s1; s++) m = Math.max(m, ch[s] ?? 0);
      return m;
    });
  });
  const max = Math.max(1, ...cols.flat());
  return {
    paths: bases.map((b, k) => ({ base: b, points: cols[k]!.map((v, x) => [x, height - (v / max) * height] as [number, number]) })),
    labels: t.peaks.flatMap((p, i) =>
      p >= view.start && p < view.end ? [{ index: i, base: t.bases[i] ?? "N", qual: t.quals[i] ?? 0, x: ((p - view.start) / span) * width }] : []),
  };
}

export const BASE_COLORS: Record<Base, string> = { A: "#15803d", C: "#1d4ed8", G: "#111827", T: "#b91c1c" };
```

**Step 3:** `pixi run test` → PASS.

**Step 4: `src/ui/Chromatogram.tsx`** — canvas that draws the geometry; props: `trace`, `trim`, `onTrimChange`,
`highlight?: {start,end}` (base indices), `view` state with horizontal scroll/zoom buttons. Quality shown as grey
bars under each base; trimmed-off regions shaded; two draggable handles set trim start/end (snap to base peaks).
Draw only; all math in `chromatogramGeometry`. Add `data-testid="chromatogram"` on the canvas.

**Step 5:** Temporary dev wiring: `App.tsx` loads `tests/fixtures/abif/...`? No — instead add a file input that
parses with `parseAbif` and renders `<Chromatogram>`; check visually with `pixi run dev` (use VS Code port forwarding
or `ssh -L` from your laptop). Playwright check added in Task 22.

**Step 6: Commit** `feat: chromatogram geometry and canvas view`.

**Milestone 1 exit:** checks green, progress note, PR, merge, remove worktree.

---

# Milestone 2 — Expected alleles + pairwise alignment in a worker

Worktree: `feat/m2-align`.

### Task 13: Allele builder

**Files:** Create `src/core/alleles.ts`; Test `tests/unit/alleles.test.ts`

Concepts: an `Allele` is a sequence plus, per base, its MSU7 genomic position (`null` for mPing or inserted variant
bases). `tsd` and `element` are 0-based half-open indices into `seq`.

**Step 1: Failing tests** (use the same toy loci as the Python tests)

```ts
import { describe, expect, it } from "vitest";
import { buildExpectedAlleles, AlleleBuildError } from "@/core/alleles";
import type { Locus } from "@/core/schema";
import { reverseComplement } from "@/core/sequence";

const MPING = "GGCCAGTCACAATGG" + "AC".repeat(200) + "CCATTGTGACTGGCC";
const base = { chrom: "Chr1", assembly: "MSU7" as const, unsupportedReason: null, features: [] };
const nonref: Locus = { ...base, locusId: "Chr1:111-113", windowStart: 101, windowEnd: 123,
  sequence: "CCCCCCCCCCTAAGGGGGGGGGG", targetStartInSeq: 11, targetLength: 3, siteSource: "nonreference",
  geometry: "empty_window", variants: [
    { pos: 105, ref: "C", alts: ["T"], parents: ["HEG4"] },
    { pos: 120, ref: "G", alts: ["GAA"], parents: ["NB"] },
    { pos: 106, ref: "CC", alts: ["*", "C"], parents: ["HEG4"] } ] };
const refSeq = "CCCCCCCCCCTAA" + MPING + "TAAGGGGGGGGGG";
const ref: Locus = { ...base, locusId: "Chr2:214-643", windowStart: 201, windowEnd: 201 + refSeq.length - 1,
  sequence: refSeq, targetStartInSeq: 14, targetLength: 430, siteSource: "reference_genome",
  geometry: "inserted_window", variants: [] };

describe("buildExpectedAlleles — non-reference site", () => {
  const a = buildExpectedAlleles(nonref, "HEG4", MPING);
  it("applies only that parent's simple variants", () => {
    expect(a.empty.seq).toBe("CCCCTCCCCCTAAGGGGGGGGGG");
    expect(a.masked.map((m) => m.pos)).toEqual([106, 120]);   // own non-simple + other parent's
  });
  it("marks the TSD in the empty allele", () => {
    expect(a.empty.seq.slice(a.empty.tsd.start, a.empty.tsd.end)).toBe("TAA");
    expect(a.empty.gpos[a.empty.tsd.start]).toBe(111);
  });
  it("builds inserted alleles in both orientations with a duplicated TSD", () => {
    expect(a.inserted).toHaveLength(2);
    expect(a.inserted[0]!.seq).toBe("CCCCTCCCCCTAA" + MPING + "TAAGGGGGGGGGG");
    expect(a.inserted[1]!.seq).toBe("CCCCTCCCCCTAA" + reverseComplement(MPING) + "TAAGGGGGGGGGG");
    expect(a.inserted[0]!.element).toEqual({ start: 13, end: 443 });
  });
  it("NB allele gets the NB insertion with null genomic positions for inserted bases", () => {
    const nb = buildExpectedAlleles(nonref, "NB", MPING);
    expect(nb.empty.seq).toBe("CCCCCCCCCCTAAGGGGGGGAAGGG");
    expect(nb.empty.gpos.slice(19, 23)).toEqual([120, null, null, 121]);
  });
});

describe("buildExpectedAlleles — reference-genome site", () => {
  const a = buildExpectedAlleles(ref, "HEG4", MPING);
  it("inserted allele is the window", () => expect(a.inserted.map((x) => x.seq)).toEqual([refSeq]));
  it("empty allele removes element + one TSD copy, keeping the left copy", () => {
    expect(a.empty.seq).toBe("CCCCCCCCCCTAAGGGGGGGGGG");
    expect(a.empty.gpos[a.empty.tsd.start]).toBe(211);
    expect(a.empty.gpos[a.empty.tsd.end]).toBe(201 + 13 + 430 + 3);
  });
});

describe("errors", () => {
  it("rejects a variant whose REF does not match the window", () => {
    const bad = { ...nonref, variants: [{ pos: 105, ref: "G", alts: ["T"], parents: ["HEG4"] }] };
    expect(() => buildExpectedAlleles(bad, "HEG4", MPING)).toThrow(AlleleBuildError);
  });
  it("refuses unsupported geometry", () => {
    expect(() => buildExpectedAlleles({ ...nonref, geometry: "unsupported", unsupportedReason: "x" }, "HEG4", MPING)).toThrow(AlleleBuildError);
  });
});
```

Run → FAIL.

**Step 2: Implement `src/core/alleles.ts`**

```ts
import type { Locus, ParentalVariant } from "./schema";
import { reverseComplement } from "./sequence";

export const TSD_LENGTH = 3;
export class AlleleBuildError extends Error {}

export interface Allele {
  kind: "empty" | "inserted";
  label: string;
  seq: string;
  gpos: (number | null)[];
  tsd: { start: number; end: number };           // TSD copy flanking the junction (empty) / left TSD (inserted)
  element?: { start: number; end: number };      // mPing span (inserted only)
  warnings: string[];
}
export interface ExpectedAlleles { parent: string; empty: Allele; inserted: Allele[]; masked: ParentalVariant[]; applied: ParentalVariant[] }

interface B { base: string; gpos: number | null }

const isSimple = (v: ParentalVariant) => v.alts.length === 1 && !v.alts[0]!.includes("*");

function applyVariants(locus: Locus, parent: string): { bases: B[]; applied: ParentalVariant[]; masked: ParentalVariant[] } {
  const bases: B[] = Array.from(locus.sequence, (base, i) => ({ base, gpos: locus.windowStart + i }));
  const t0 = locus.windowStart + locus.targetStartInSeq - 1;
  const t1 = t0 + locus.targetLength - 1;
  const applied: ParentalVariant[] = [], masked: ParentalVariant[] = [];
  const mine = locus.variants.filter((v) => v.parents.includes(parent));
  for (const v of [...mine].sort((a, b) => b.pos - a.pos)) {
    const idx = v.pos - locus.windowStart;
    if (locus.sequence.slice(idx, idx + v.ref.length) !== v.ref)
      throw new AlleleBuildError(`Variant ${v.pos}:${v.ref} does not match the MSU7 window at ${locus.locusId}.`);
    const overlapsTarget = v.pos <= t1 + 1 && v.pos + v.ref.length - 1 >= t0 - 1;
    if (!isSimple(v) || overlapsTarget) { masked.push(v); continue; }
    const alt = v.alts[0]!;
    const repl: B[] = Array.from(alt, (base, k) => ({ base, gpos: k < v.ref.length ? v.pos + k : null }));
    bases.splice(idx, v.ref.length, ...repl);
    applied.push(v);
  }
  // Variants of other parents are masked too: a difference there must never be called a footprint.
  masked.push(...locus.variants.filter((v) => !v.parents.includes(parent)));
  return { bases, applied, masked: masked.sort((a, b) => a.pos - b.pos) };
}

const indexOfGpos = (bases: B[], g: number) => {
  const i = bases.findIndex((b) => b.gpos === g);
  if (i < 0) throw new AlleleBuildError(`Genomic position ${g} not found in allele.`);
  return i;
};
const mk = (kind: Allele["kind"], label: string, bases: B[], tsd: Allele["tsd"], element?: Allele["element"], warnings: string[] = []): Allele =>
  ({ kind, label, seq: bases.map((b) => b.base).join(""), gpos: bases.map((b) => b.gpos), tsd, element, warnings });

export function buildExpectedAlleles(locus: Locus, parent: string, mping: string): ExpectedAlleles {
  if (locus.geometry === "unsupported") throw new AlleleBuildError(locus.unsupportedReason ?? "Unsupported locus geometry.");
  const { bases, applied, masked } = applyVariants(locus, parent);
  const g0 = locus.windowStart + locus.targetStartInSeq - 1;
  const mpingBases = (s: string): B[] => Array.from(s, (base) => ({ base, gpos: null }));

  if (locus.geometry === "empty_window") {
    if (locus.targetLength !== TSD_LENGTH) throw new AlleleBuildError("Empty-site windows must have a 3-bp target.");
    const ts = indexOfGpos(bases, g0), te = ts + TSD_LENGTH;
    const empty = mk("empty", `${parent} empty site`, bases, { start: ts, end: te });
    const inserted = (["+", "-"] as const).map((o) => {
      const el = mpingBases(o === "+" ? mping : reverseComplement(mping));
      const b = [...bases.slice(0, te), ...el, ...bases.slice(ts)];
      return mk("inserted", `${parent} with mPing (${o})`, b, { start: ts, end: te }, { start: te, end: te + el.length });
    });
    return { parent, empty, inserted, masked, applied };
  }

  // inserted_window: reference-genome site; window already contains the element.
  const es = indexOfGpos(bases, g0), ee = es + locus.targetLength;
  const left = bases.slice(es - TSD_LENGTH, es).map((b) => b.base).join("");
  const right = bases.slice(ee, ee + TSD_LENGTH).map((b) => b.base).join("");
  const warnings = left === right ? [] : [`Target-site duplications differ (${left} vs ${right}).`];
  const inserted = mk("inserted", `${parent} with mPing (reference)`, bases, { start: es - TSD_LENGTH, end: es }, { start: es, end: ee }, warnings);
  const emptyBases = [...bases.slice(0, es), ...bases.slice(ee + TSD_LENGTH)];
  const empty = mk("empty", `${parent} empty site`, emptyBases, { start: es - TSD_LENGTH, end: es }, undefined, warnings);
  return { parent, empty, inserted: [inserted], masked, applied };
}

/** Which parent's haplotype the RIL's excised allele derives from (assumption 3 in the plan). */
export function donorForEntry(donorParents: string[], parentHeg4: string): string {
  if (donorParents.length === 1) return donorParents[0]!;
  return donorParents.includes(parentHeg4) ? parentHeg4 : donorParents[0]!;
}
```

Note on the reference-site test: `empty.gpos[tsd.end]` = first base after the removed element + right TSD.

**Step 3:** `pixi run test` → PASS. Add a private test (`tests/private/alleles-real.test.ts`, skipped without
`input/`) that builds alleles for **every** locus in `public/data/loci` for both parents of each index entry and
asserts no throw, and that for every `empty_window` locus `inserted[0].seq.length - empty.seq.length === 433`.
(It reads only public JSON but is slow; keep it in `tests/private`.) Fix any REF mismatches by investigating the
data, not by loosening the check.

**Step 4: Commit** `feat: expected allele builder with parental variants`.

---

### Task 14: Local affine-gap alignment (Gotoh)

**Files:** Create `src/core/align.ts`; Test `tests/unit/align.test.ts`

**Step 1: Failing tests**

```ts
import { describe, expect, it } from "vitest";
import { localAlign, DEFAULT_SCORING } from "@/core/align";

describe("localAlign", () => {
  it("finds an exact substring", () => {
    const a = localAlign("GATTACA", "CCCCGATTACACCCC");
    expect(a).toMatchObject({ queryStart: 0, queryEnd: 7, targetStart: 4, targetEnd: 11, cigar: "7M" });
    expect(a.score).toBe(7 * DEFAULT_SCORING.match);
  });
  it("opens one gap for a 3-bp deletion in the query", () => {
    const t = "ACGTTGCAAGCTTACGGATCCATGCATGCAAGG";
    const q = t.slice(0, 15) + t.slice(18);
    expect(localAlign(q, t).cigar).toBe("15M3D15M");
  });
  it("reports an insertion in the query", () => {
    const t = "ACGTTGCAAGCTTACGGATCCATGCATGCAAGG";
    const q = t.slice(0, 16) + "TTAC" + t.slice(16);
    expect(localAlign(q, t).cigar).toBe("16M4I17M");
  });
  it("scores N as neutral", () => {
    expect(localAlign("GATNACA", "GATTACA").cigar).toBe("7M");
  });
});
```

Note: gap placement in repeats can shift; the deletion/insertion tests use sequences without repeats at the
boundaries. Verify by hand if a test fails before changing code.

Run → FAIL.

**Step 2: Implement `src/core/align.ts`**

```ts
export interface Scoring { match: number; mismatch: number; gapOpen: number; gapExtend: number }
export const DEFAULT_SCORING: Scoring = { match: 2, mismatch: -3, gapOpen: 5, gapExtend: 2 };
export type Op = "M" | "I" | "D";   // I = base in query (read) absent from target; D = target base absent from read
export interface Alignment {
  score: number; queryStart: number; queryEnd: number; targetStart: number; targetEnd: number;
  ops: Op[]; cigar: string;
}

const NEG = -1e9;
const isACGT = (c: number) => c === 65 || c === 67 || c === 71 || c === 84;

/** Smith-Waterman with affine gaps (Gotoh). Gap of length k costs gapOpen + (k-1)*gapExtend. */
export function localAlign(query: string, target: string, s: Scoring = DEFAULT_SCORING): Alignment {
  const n = query.length, m = target.length, W = m + 1;
  const H = new Float64Array((n + 1) * W), E = new Float64Array((n + 1) * W).fill(NEG), F = new Float64Array((n + 1) * W).fill(NEG);
  const tH = new Uint8Array((n + 1) * W), tE = new Uint8Array((n + 1) * W), tF = new Uint8Array((n + 1) * W);
  let best = 0, bi = 0, bj = 0;
  for (let i = 1; i <= n; i++) {
    const qc = query.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const k = i * W + j, up = k - W, left = k - 1, diag = up - 1;
      const eOpen = H[up]! - s.gapOpen, eExt = E[up]! - s.gapExtend;
      E[k] = eOpen >= eExt ? eOpen : eExt; tE[k] = eOpen >= eExt ? 1 : 2;
      const fOpen = H[left]! - s.gapOpen, fExt = F[left]! - s.gapExtend;
      F[k] = fOpen >= fExt ? fOpen : fExt; tF[k] = fOpen >= fExt ? 1 : 2;
      const tc = target.charCodeAt(j - 1);
      const sub = !isACGT(qc) || !isACGT(tc) ? 0 : qc === tc ? s.match : s.mismatch;
      let h = 0, p = 0;
      const d = H[diag]! + sub;
      if (d > h) { h = d; p = 1; }
      if (E[k]! > h) { h = E[k]!; p = 2; }
      if (F[k]! > h) { h = F[k]!; p = 3; }
      H[k] = h; tH[k] = p;
      if (h > best) { best = h; bi = i; bj = j; }
    }
  }
  const ops: Op[] = [];
  let i = bi, j = bj, state: "H" | "E" | "F" = "H";
  while (i > 0 && j >= 0) {
    const k = i * W + j;
    if (state === "H") {
      const p = tH[k];
      if (p === 0) break;
      if (p === 1) { ops.push("M"); i--; j--; } else state = p === 2 ? "E" : "F";
    } else if (state === "E") { ops.push("I"); state = tE[k] === 1 ? "H" : "E"; i--; }
    else { ops.push("D"); state = tF[k] === 1 ? "H" : "F"; j--; }
  }
  ops.reverse();
  return { score: best, queryStart: i, queryEnd: bi, targetStart: j, targetEnd: bj, ops, cigar: toCigar(ops) };
}

export function toCigar(ops: Op[]): string {
  let out = "", run = 0, prev: Op | null = null;
  for (const o of ops) { if (o === prev) run++; else { if (prev) out += `${run}${prev}`; prev = o; run = 1; } }
  return prev ? out + `${run}${prev}` : "";
}
```

**Step 3:** `pixi run test` → PASS. Add a performance guard test: aligning a 900-bp read to a 1,436-bp allele
completes in < 500 ms (generous; it should be ~20–50 ms).

**Step 4: Commit** `feat: local affine-gap alignment`.

---

### Task 15: Analysis worker + client

**Files:** Create `src/workers/analysis.worker.ts`, `src/workers/client.ts`

The worker receives `{ id, trace, locus, entry, mping, settings, trim? }`, builds alleles for the donor parent,
runs `classifyRead` (Task 18; until then, return alignments for all candidates), and posts the result. Use plain
`postMessage` with an `id` → Promise map in `client.ts`. Create the worker with
`new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" })`.

No unit test for the worker shell (it only forwards to tested core functions); it is covered by the Task 22
Playwright test. Commit `feat: analysis web worker`.

**Milestone 2 exit:** checks green, progress note, PR, merge, remove worktree.

---

# Milestone 3 — Classifier, guards, concordance

Worktree: `feat/m3-classify`.

### Task 16: Event extraction + normalization + signatures

**Files:** Create `src/core/events.ts`; Test `tests/unit/events.test.ts`

**Step 1: Failing tests**

```ts
import { describe, expect, it } from "vitest";
import { extractEvents, leftNormalize, toSignature, readIntervalForTarget } from "@/core/events";
import { localAlign } from "@/core/align";

const allele = { seq: "ACGTTGCAAGCTTAAGGATCCATGCATGCAAGG", gpos: Array.from({ length: 33 }, (_, i) => 1001 + i) };

describe("extractEvents", () => {
  it("finds a deletion inside the window, in genomic coordinates", () => {
    const read = allele.seq.slice(0, 12) + allele.seq.slice(15);
    const aln = localAlign(read, allele.seq);
    const ev = extractEvents(aln, read, allele, { start: 8, end: 20 });
    expect(ev.map((e) => [e.type, e.genomicPos, e.length])).toEqual([["D", 1013, 3]]);
  });
  it("ignores events outside the window", () => {
    const read = allele.seq.slice(0, 3) + "A" + allele.seq.slice(4);
    const aln = localAlign(read, allele.seq);
    expect(extractEvents(aln, read, allele, { start: 10, end: 20 })).toEqual([]);
  });
});

describe("leftNormalize", () => {
  it("shifts a deletion left through a repeat", () => {
    expect(leftNormalize({ type: "D", alleleStart: 5, length: 2, seq: "AA" }, "CCCAAAAGG")).toMatchObject({ alleleStart: 3, seq: "AA" });
  });
  it("shifts an insertion left through a repeat", () => {
    expect(leftNormalize({ type: "I", alleleStart: 7, length: 2, seq: "AA" }, "CCCAAAAGG")).toMatchObject({ alleleStart: 3, seq: "AA" });
  });
});

describe("toSignature", () => {
  it("uses pipeline notation in genomic order", () => {
    expect(toSignature([
      { type: "I", genomicPos: 1020, length: 2, seq: "GT" },
      { type: "D", genomicPos: 1013, length: 3, seq: "TTA" },
    ] as never)).toBe("1013_D_3-1020_I_GT");
    expect(toSignature([])).toBe("Perfect");
  });
});

describe("readIntervalForTarget", () => {
  it("maps an allele window to read indices", () => {
    const aln = localAlign(allele.seq.slice(5, 30), allele.seq);
    expect(readIntervalForTarget(aln, { start: 10, end: 20 })).toEqual({ start: 5, end: 15 });
  });
});
```

Run → FAIL.

**Step 2: Implement `src/core/events.ts`**

```ts
import type { Alignment } from "./align";
import { isACGT } from "./sequence";

export interface RawEvent { type: "D" | "I" | "X"; alleleStart: number; length: number; seq: string; readStart?: number; readEnd?: number }
export interface FootprintEvent extends RawEvent { genomicPos: number; knownVariant?: boolean }
type AlleleLike = { seq: string; gpos: (number | null)[] };

export function leftNormalize<T extends RawEvent>(e: T, ref: string): T {
  if (e.type === "X") return e;
  let { alleleStart: p, seq } = e;
  if (e.type === "D") {
    while (p > 0 && ref[p - 1] === ref[p + e.length - 1]) p--;
    return { ...e, alleleStart: p, seq: ref.slice(p, p + e.length) };
  }
  while (p > 0 && ref[p - 1] === seq[seq.length - 1]) { seq = ref[p - 1] + seq.slice(0, -1); p--; }
  return { ...e, alleleStart: p, seq };
}

const genomic = (a: AlleleLike, idx: number) => {
  for (let k = idx; k >= 0; k--) { const g = a.gpos[k]; if (g != null) return g; }
  return -1;
};

export function extractEvents(aln: Alignment, read: string, a: AlleleLike, win: { start: number; end: number }): FootprintEvent[] {
  const out: RawEvent[] = [];
  let i = aln.queryStart, j = aln.targetStart;
  for (let k = 0; k < aln.ops.length; k++) {
    const op = aln.ops[k];
    if (op === "M") {
      if (isACGT(read[i]) && read[i] !== a.seq[j]) out.push({ type: "X", alleleStart: j, length: 1, seq: read[i]!, readStart: i, readEnd: i + 1 });
      i++; j++;
    } else if (op === "I") {
      const r0 = i; let s = "";
      while (aln.ops[k] === "I") { s += read[i]; i++; k++; }
      k--; out.push({ type: "I", alleleStart: j, length: s.length, seq: s, readStart: r0, readEnd: i });
    } else {
      const j0 = j;
      while (aln.ops[k] === "D") { j++; k++; }
      k--; out.push({ type: "D", alleleStart: j0, length: j - j0, seq: a.seq.slice(j0, j), readStart: i, readEnd: i });
    }
  }
  return out
    .map((e) => leftNormalize(e, a.seq))
    .filter((e) => e.type === "I" ? e.alleleStart >= win.start && e.alleleStart <= win.end
                                  : e.alleleStart < win.end && e.alleleStart + e.length > win.start)
    .map((e) => ({ ...e, genomicPos: e.type === "I" ? genomic(a, e.alleleStart - 1) : genomic(a, e.alleleStart) }));
}

export function toSignature(events: Pick<FootprintEvent, "type" | "genomicPos" | "length" | "seq">[]): string {
  if (!events.length) return "Perfect";
  return [...events].sort((x, y) => x.genomicPos - y.genomicPos)
    .map((e) => e.type === "D" ? `${e.genomicPos}_D_${e.length}` : `${e.genomicPos}_${e.type}_${e.seq}`).join("-");
}

/** Read indices [start,end) aligned to allele indices [win.start, win.end). */
export function readIntervalForTarget(aln: Alignment, win: { start: number; end: number }): { start: number; end: number } {
  let i = aln.queryStart, j = aln.targetStart, s = -1, e = -1;
  for (const op of aln.ops) {
    const inWin = j >= win.start && j < win.end;
    if (op !== "D" && inWin) { if (s < 0) s = i; e = i + 1; }
    if (op === "M") { i++; j++; } else if (op === "I") i++; else j++;
  }
  return s < 0 ? { start: 0, end: 0 } : { start: s, end: e };
}
```

**Step 3:** PASS. **Step 4: Commit** `feat: footprint event extraction and signatures`.

---

### Task 17: Signature parsing/apply (for concordance)

**Files:** Create `src/core/signature.ts`; Test `tests/unit/signature.test.ts`

Functions:
- `parseSignature(s): {kind:"events", events} | {kind:"perfect"} | {kind:"legacy", netIndel:number} | {kind:"empty"}`
  — handles `pos_D_n`, `pos_I_seq`, `pos_X_base` joined by `-`; `Perfect`; legacy `+N:SEQ`, `-N:`, `-N:SEQ`; `""`.
- `netIndel(events)` — Σ I lengths − Σ D lengths.
- `applyEvents(allele, events)` — returns the sequence after applying events at genomic positions (D removes
  `gpos ∈ [pos, pos+n)`, I inserts after the base with `gpos === pos`, X replaces the base at `pos`).

Tests (write first, see fail):
- `parseSignature("27685182_D_3")` → one D event at 27685182 length 3.
- `parseSignature("100_D_2-105_I_GT-110_X_A")` → three events.
- `parseSignature("+10:GTGACACAGT")` → legacy net +10; `parseSignature("-26:")` → legacy −26.
- `applyEvents` on the toy allele for D, I, X each gives the hand-computed sequence.

Implement, PASS, commit `feat: parse and apply pipeline footprint signatures`.

---

### Task 18: Classifier with guards

**Files:** Create `src/core/classify.ts`, `src/core/settings.ts`; Test `tests/unit/classify.test.ts`

`src/core/settings.ts`:

```ts
import { DEFAULT_SCORING, type Scoring } from "./align";
export interface AnalysisSettings {
  trimQ: number; minReadLength: number; junctionFlank: number; minAnchor: number; minJunctionQ: number;
  maxSecondaryRatio: number; minFlankIdentity: number; minAlleleScoreMargin: number; scoring: Scoring;
}
export const DEFAULT_SETTINGS: AnalysisSettings = {
  trimQ: 20, minReadLength: 80, junctionFlank: 20, minAnchor: 30, minJunctionQ: 20,
  maxSecondaryRatio: 0.3, minFlankIdentity: 0.95, minAlleleScoreMargin: 20, scoring: DEFAULT_SCORING,
};
```

**Step 1: Failing tests** — build a realistic toy locus (random-but-fixed 500-bp flanks via a seeded generator in
`tests/helpers/random-seq.ts`, TSD `TAA`, 430-bp mPing), then synthesize reads with `synthesizeTrace`:

| Test | Read | Expected `call` | Expected `reasons` contains |
|---|---|---|---|
| precise | 300 bp left flank + TAA + 300 bp right flank | `precise_excision` | — |
| deletion | as precise but delete 3 bp left of TSD | `deletion_footprint`, signature `<g>_D_3` | — |
| insertion | insert `CA` after TSD | `insertion_footprint` | — |
| complex | delete 2 + substitute 1 | `complex_footprint` | — |
| unchanged | 300 bp flank + TAA + 300 bp of mPing | `unchanged_insertion` | — |
| reverse read | reverse complement of "deletion" read | `deletion_footprint`, `orientation: "reverse"` | — |
| low quality | precise read with Q10 at junction | `inconclusive`; `tentativeCall: precise_excision` | "quality" |
| mixed | precise read with `mixedAt` (50 %) across junction | `inconclusive` | "mixed" |
| short anchor | read ends 10 bp past TSD | `inconclusive` | "does not extend" |
| known variant | read carries the other parent's masked SNP 5 bp from TSD | `precise_excision`, event flagged `knownVariant` | — |
| unsupported | locus geometry unsupported | `inconclusive` | "instructor" |

Run → FAIL.

**Step 2: Implement `src/core/classify.ts`**

```ts
import type { Trace } from "./abif";
import { localAlign, type Alignment } from "./align";
import type { Allele, ExpectedAlleles } from "./alleles";
import { extractEvents, readIntervalForTarget, toSignature, type FootprintEvent } from "./events";
import type { ParentalVariant } from "./schema";
import { orientRead, type OrientedRead } from "./sequence";
import { DEFAULT_SETTINGS, type AnalysisSettings } from "./settings";
import { mottTrim } from "./trim";

export type CallType = "precise_excision" | "insertion_footprint" | "deletion_footprint" | "complex_footprint" | "unchanged_insertion" | "inconclusive";
export interface Candidate { read: OrientedRead; allele: Allele; aln: Alignment }
export interface CallResult {
  call: CallType; tentativeCall: CallType; reasons: string[];
  events: FootprintEvent[]; knownVariantEvents: FootprintEvent[]; signature: string;
  best: Candidate | null; candidates: Candidate[]; trim: { start: number; end: number };
  metrics: { scoreMargin: number; flankIdentity: number; minJunctionQ: number; maxJunctionSecondary: number };
}

const spans = (aln: Alignment, at: number, anchor: number, atEnd = at) => aln.targetStart <= at - anchor && aln.targetEnd >= atEnd + anchor;

function flankIdentity(c: Candidate, win: { start: number; end: number }): number {
  let i = c.aln.queryStart, j = c.aln.targetStart, cols = 0, same = 0;
  for (const op of c.aln.ops) {
    const out = j < win.start || j >= win.end;
    if (out) { cols++; if (op === "M" && (c.read.seq[i] === c.allele.seq[j] || c.read.seq[i] === "N")) same++; }
    if (op === "M") { i++; j++; } else if (op === "I") i++; else j++;
  }
  return cols ? same / cols : 0;
}

const overlapsVariant = (e: FootprintEvent, vs: ParentalVariant[]) =>
  vs.some((v) => e.genomicPos >= v.pos - 1 && e.genomicPos < v.pos + v.ref.length);

function typeFromEvents(ev: FootprintEvent[]): CallType {
  if (!ev.length) return "precise_excision";
  if (ev.every((e) => e.type === "I")) return "insertion_footprint";
  if (ev.every((e) => e.type === "D")) return "deletion_footprint";
  return "complex_footprint";
}

export function classifyRead(trace: Trace, alleles: ExpectedAlleles, s: AnalysisSettings = DEFAULT_SETTINGS, trimIn?: { start: number; end: number }): CallResult {
  const trim = trimIn ?? mottTrim(trace.quals, s.trimQ);
  const empty: CallResult = { call: "inconclusive", tentativeCall: "inconclusive", reasons: [], events: [], knownVariantEvents: [],
    signature: "", best: null, candidates: [], trim, metrics: { scoreMargin: 0, flankIdentity: 0, minJunctionQ: 0, maxJunctionSecondary: 0 } };
  if (trim.end - trim.start < s.minReadLength) return { ...empty, reasons: [`Only ${trim.end - trim.start} good-quality bases after trimming (need ${s.minReadLength}).`] };

  const candidates: Candidate[] = [];
  for (const o of ["forward", "reverse"] as const) {
    const read = orientRead(trace, trim, o);
    for (const allele of [alleles.empty, ...alleles.inserted]) candidates.push({ read, allele, aln: localAlign(read.seq, allele.seq, s.scoring) });
  }
  candidates.sort((a, b) => b.aln.score - a.aln.score);
  const best = candidates[0]!;
  const rival = candidates.find((c) => c.allele.kind !== best.allele.kind);
  const scoreMargin = best.aln.score - (rival?.aln.score ?? 0);
  const reasons: string[] = [];
  if (scoreMargin < s.minAlleleScoreMargin) reasons.push("The read matches the empty-site and mPing-containing alleles about equally well.");

  if (best.allele.kind === "inserted") {
    const el = best.allele.element!;
    if (!spans(best.aln, el.start, s.minAnchor) && !spans(best.aln, el.end, s.minAnchor))
      reasons.push(`The read does not extend at least ${s.minAnchor} bp into both rice DNA and mPing at a junction.`);
    return { ...empty, call: reasons.length ? "inconclusive" : "unchanged_insertion", tentativeCall: "unchanged_insertion",
      reasons, best, candidates, metrics: { ...empty.metrics, scoreMargin, flankIdentity: flankIdentity(best, { start: el.start - s.junctionFlank, end: el.end + s.junctionFlank }) } };
  }

  const tsd = best.allele.tsd;
  const win = { start: tsd.start - s.junctionFlank, end: tsd.end + s.junctionFlank };
  if (!spans(best.aln, tsd.start, s.minAnchor, tsd.end))
    reasons.push(`The read does not extend at least ${s.minAnchor} bp past both sides of the excision site.`);

  const all = extractEvents(best.aln, best.read.seq, best.allele, win);
  const knownVariantEvents = all.filter((e) => overlapsVariant(e, alleles.masked)).map((e) => ({ ...e, knownVariant: true }));
  const events = all.filter((e) => !overlapsVariant(e, alleles.masked));

  const r = readIntervalForTarget(best.aln, win);
  const q = best.read.quals.slice(r.start, r.end), sec = best.read.secondary.slice(r.start, r.end), bases = best.read.seq.slice(r.start, r.end);
  const minJunctionQ = q.length ? Math.min(...q) : 0;
  const maxJunctionSecondary = sec.length ? Math.max(...sec) : 1;
  if (minJunctionQ < s.minJunctionQ) reasons.push(`Some bases near the excision site have low quality (lowest Q${minJunctionQ}; need Q${s.minJunctionQ}).`);
  if (maxJunctionSecondary > s.maxSecondaryRatio) reasons.push(`Overlapping peaks near the excision site suggest a mixed sample (secondary peak ${(maxJunctionSecondary * 100).toFixed(0)}% of main peak).`);
  if (bases.includes("N")) reasons.push("The basecaller could not call some bases (N) near the excision site.");
  const fid = flankIdentity(best, win);
  if (fid < s.minFlankIdentity) reasons.push(`The flanking sequence matches the expected allele only ${(fid * 100).toFixed(1)}% (need ${s.minFlankIdentity * 100}%).`);

  const tentativeCall = typeFromEvents(events);
  return { call: reasons.length ? "inconclusive" : tentativeCall, tentativeCall, reasons, events, knownVariantEvents,
    signature: toSignature(events), best, candidates, trim, metrics: { scoreMargin, flankIdentity: fid, minJunctionQ, maxJunctionSecondary } };
}
```

For the `unsupported` case, the worker catches `AlleleBuildError` and returns `inconclusive` with the reason
"This site needs instructor review: …" — add that branch in `classifyEntry(trace, locus, entry, mping, settings)`
(a thin wrapper in `classify.ts` that calls `donorForEntry` + `buildExpectedAlleles` + `classifyRead`). The test
table's "unsupported" row targets `classifyEntry`.

**Step 3:** PASS. If a guard fires unexpectedly on a clean synthetic read, debug with
@superpowers:systematic-debugging — do not loosen thresholds to make tests pass.

**Step 4: Commit** `feat: footprint classifier with inconclusive guards`.

---

### Task 19: Private concordance run on real traces

**Files:** Create `scripts/concordance.ts`; pixi task `concordance = "pnpm exec tsx scripts/concordance.ts"`;
outputs `results/concordance/<YYYY-MM-DD>/{per_trace.tsv,summary.md}`; log to `logs/concordance.<timestamp>.log`.

Behavior:
1. Read `private/answer_key.json` (traces + entries), `public/data/index.json`, locus JSON, `mping.json`.
2. For each trace row with `sample_type == ril` and non-empty `entry_id`: parse AB1 from `input/sanger_traces/<trace_path>`,
   run `classifyEntry`, record: entry_id, trace_path, direction, expected_status, pipeline signature, app call,
   app signature, reasons, metrics.
3. Agreement columns:
   - `net_indel_agree`: app `netIndel(events)` == pipeline net indel (from `footprint_net_indel_bp` or parsed signature).
   - `sequence_agree` (pos_ notation only): `applyEvents(emptyAllele, appEvents)` == `applyEvents(emptyAllele, pipelineEvents)`
     over the junction window.
   - `pipeline no_call` rows are reported separately.
4. `summary.md`: counts by expected_status × app call; agreement rates; list of disagreements with trace paths.
5. Refuse to overwrite an existing dated directory unless `--force`.

There is no unit test for the script shell; its core pieces are tested. Add a private Vitest
(`tests/private/concordance.test.ts`) asserting **zero confident contradictions**: no trace where the app makes a
non-inconclusive call whose net indel disagrees with a high-quality pipeline call. Record the rates; do not tune
thresholds to the answer key without writing down why in `docs/decisions/`.

Run: `pixi run concordance` → review `summary.md` with the user before Milestone 4. **Park here** if agreement is
poor; that is a scientific decision for the user.

Commit `feat: private concordance run against pipeline calls` (script only; results are git-ignored).

**Milestone 3 exit:** checks green, concordance summary shared with user, progress note, PR, merge.

---

# Milestone 4 — Vertical slice UI + demos + e2e

Worktree: `feat/m4-slice`.

### Task 20: Demo trace selection

**Files:** Create `scripts/select_demos.ts`; `public/demo/*.ab1` (copies); `public/demo/demos.json`

1. Using the concordance results, list candidates where the app call is confident and agrees with the pipeline:
   one `precise_excision`, one deletion footprint, one insertion or complex footprint, one trace the app calls
   `inconclusive` for low quality / mixed signal (pick one whose `sheet_notes` says "Bad" if available).
2. Show the list to the user and **park for their pick** (they approved publishing demos, not specific files).
3. Copy chosen files to `public/demo/` (rename to `demo-<n>-<line>-<locus-safe>.ab1`), write `demos.json`:

```json
{ "demos": [ { "id": "demo-1", "file": "demo-1-....ab1", "entryId": "Pop1|RIL..|Chr..", "direction": "F",
  "description": "Clean read across a precise excision", "expectedCall": "precise_excision", "expectedSignature": "Perfect" } ] }
```

4. Add a Vitest `tests/unit/demos.test.ts` that parses each demo, runs `classifyEntry` with public data and asserts
   `expectedCall` (this runs in CI, so CI exercises the full core pipeline on real traces).

Commit `feat: public demo traces with expected calls`.

### Task 21: Interpretation workflow state (pure)

**Files:** Create `src/core/interpretation.ts`; Test `tests/unit/interpretation.test.ts`

Reducer states: `evidence` → `submitted` (student call + justification ≥ 20 chars) → `revealed` (automatic call
shown) → `complete`. If student call ≠ automatic call, `complete` requires a reconciliation text ≥ 20 chars and a
choice of final call (student may keep their call). The automatic call must be **unavailable** to the UI before
`revealed` (selector returns `null`).

Tests first: illegal transitions throw; agree path skips reconciliation; disagree path requires it; reveal
selector hides the call in `evidence`/`submitted`. Implement, PASS, commit.

### Task 22: Slice UI

**Files:** Create `src/ui/data.ts` (fetch + zod-validate `index.json`, locus JSON, `mping.json` using
`import.meta.env.BASE_URL`), `src/ui/LocusPicker.tsx`, `src/ui/TraceLoader.tsx`, `src/ui/AlignmentView.tsx`,
`src/ui/InterpretationPanel.tsx`; Modify `src/ui/App.tsx`.

Step-by-step page with numbered cards:
1. **Pick your RIL and site** — population → line → site (`label`), shadcn `Select`. Shows parents and which parent
   carries the insertion; adjacent-pair and unsupported notes.
2. **Open your sequencing file** — file input (`.ab1`) + "Try an example" buttons from `demos.json`. Shows file
   name and SHA-256. Errors from `AbifError` shown as a friendly alert.
3. **Inspect the chromatogram** — `<Chromatogram>` with trim handles; plain-language hint about quality bars.
4. **Alignment** — `AlignmentView`: read vs expected empty allele and vs inserted allele around the junction
   (±60 bp), TSD highlighted, mismatches/indels coloured, orientation stated ("this read was reverse-complemented").
   Toggle "show second peaks", "flip orientation" (forces orientation), all troubleshooting tools logged.
5. **Your interpretation** — radio group of call types + justification textarea. Submit.
6. **Compare with the automatic analysis** — revealed call, reasons, signature, metrics; reconcile if different.
   "Advanced settings" collapsible exposes `AnalysisSettings` (re-runs the worker).

Every user-facing string is plain language; jargon gets a one-line tooltip.

### Task 23: End-to-end test

**Files:** Create `tests/e2e/slice.spec.ts`

```ts
import { expect, test } from "@playwright/test";
import demos from "../../public/demo/demos.json" with { type: "json" };

for (const d of demos.demos) {
  test(`demo ${d.id}: student call then reveal`, async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: new RegExp(`Try example.*${d.id}`, "i") }).click();
    await expect(page.getByTestId("chromatogram")).toBeVisible();
    await expect(page.getByTestId("alignment")).toBeVisible();
    await expect(page.getByTestId("automatic-call")).toHaveCount(0);           // hidden before student commits
    await page.getByLabel("Precise excision").check();
    await page.getByLabel("Explain your reasoning").fill("The read continues across the site with no gaps.");
    await page.getByRole("button", { name: "Submit my interpretation" }).click();
    await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", d.expectedCall);
  });
}

test("chromatogram canvas is not blank", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /Try example/i }).first().click();
  const painted = await page.getByTestId("chromatogram").evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) return true;
    return false;
  });
  expect(painted).toBe(true);
});
```

Adjust labels to match the implemented UI (keep labels and test in sync). Run `pixi run e2e` → PASS.

### Task 24: Docs

**Files:** `docs/decisions/0001-architecture.md` (single app + pure core; alternatives), `0002-data-privacy.md`
(public/private split, guard test), `0003-coordinates.md` (1-based genomic vs 0-based internal; reference-site
left-TSD convention; signature notation), `0004-classification.md` (algorithm, thresholds, guards, known limits),
`README.md` (what it is, `pixi run` commands, how to regenerate data, how to deploy), and
`docs/progress/<date>-m4.md`.

**Milestone 4 exit = vertical slice done:** `pixi run check`, `pixi run build`, `pixi run e2e` green locally (or
e2e green in CI if Chromium cannot run on the cluster), CI green on the PR, concordance summary reviewed with the
user. Then write the Milestone 5–6 plan (MUSCLE MSA with self-hosted Biowasm files, gene SVG, guided questions,
report export, first Pages deploy).
