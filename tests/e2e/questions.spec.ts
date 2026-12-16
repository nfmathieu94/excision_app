import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { appLocation, LOCATION_KINDS, type LocationKind } from "../../src/core/locationAnswer";
import { CALL_INFO } from "../../src/core/presentation";
import { CONTENT } from "../../src/core/questions";
import { RegionSchema } from "../../src/core/schema";
import { openDemo } from "./helpers";

// Guided questions: tool cards and evidence questions from the start, outcome-specific questions only after the
// reveal and following the student's OWN final answer, gene lookup links, autosave across a reload, the report's
// questions section, and phone width. Set QUESTIONS_SHOTS_DIR to save screenshots (desktop + phone).
const SHOTS = process.env.QUESTIONS_SHOTS_DIR;
const SITE = { demo: "demo-1", file: "Chr5_15213006-15213008.json" }; // precise excision; 1 kb upstream of a − strand gene
const region = RegionSchema.parse(JSON.parse(readFileSync(`public/data/regions/${SITE.file}`, "utf8")));
const APP = appLocation(region);
const ANSWER = "I compared the peak heights with the quality bars along the read.";

const q = (id: string) => CONTENT.questions.find((x) => x.id === id)!;
/** A distinctive start of the question's text as it appears in the HTML (stops before characters HTML may escape). */
const snippet = (id: string) => q(id).text.split(/["&<>]/)[0]!.slice(0, 45);
const partTexts = (...parts: string[]) => CONTENT.questions.filter((x) => parts.includes(x.part)).map((x) => [x.id, snippet(x.id)] as const);

async function expectAbsent(page: Page, items: readonly (readonly [string, string])[]) {
  const html = await page.content();
  for (const [id, text] of items) {
    expect(html, id).not.toContain(text);
    await expect(page.getByTestId(`question-${id}`)).toHaveCount(0);
  }
}
const noPageScroll = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth);
const field = (page: Page, id: string) => page.getByTestId(`question-${id}`).getByRole("textbox");
const kindLabel = (k: LocationKind) => LOCATION_KINDS.find((x) => x.kind === k)!.label;

async function shoot(page: Page, name: string, target: ReturnType<Page["getByTestId"]>) {
  if (!SHOTS) return;
  await target.scrollIntoViewIfNeeded();
  await target.screenshot({ path: `${SHOTS}/questions-${name}-desktop.png` });
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await target.scrollIntoViewIfNeeded();
  await target.screenshot({ path: `${SHOTS}/questions-${name}-phone.png` });
  await page.setViewportSize(size);
}

async function submitCall(page: Page, call: keyof typeof CALL_INFO) {
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel(CALL_INFO[call].label).check();
  await page.getByLabel("Explain your reasoning").fill("The read joins both flanks; I looked closely at the junction.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await expect(page.getByTestId("automatic-call")).toBeVisible();
}

async function pickGene(page: Page, label: string, gene: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: gene, exact: true }).click();
}

test("on load: tool cards with tool names, evidence questions, the 4a/4b split with a placeholder, and nothing outcome-specific", async ({ page }) => {
  await page.goto("/");
  for (const t of CONTENT.tools) {
    const card = page.getByTestId(`tool-card-${t.id}`);
    await expect(card).toBeVisible();
    await expect(card).toContainText(t.name);
    await expect(card).toContainText(`step ${t.step}`);
  }
  for (const id of ["B3-quality", "B3-trim", "B4-junction", "B4-strands", "B4-msa-vs-pairwise", "B5-confidence"]) {
    await expect(page.getByTestId(`question-${id}`)).toBeVisible();
    await expect(page.getByTestId(`question-${id}`)).toContainText(q(id).text);
  }
  await expect(page.getByRole("heading", { name: "4a. Pairwise alignment" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "4b. Multiple alignment" })).toBeVisible();
  await expect(page.getByTestId("msa-placeholder")).toHaveText("Open a read in step 2 to line up all your reads here.");
  await expect(page.getByTestId("msa")).toHaveCount(0);
  // No site yet: the answer boxes wait (answers are saved per site).
  await expect(field(page, "B3-quality")).toBeDisabled();
  await expectAbsent(page, partTexts("C", "D", "E"));
  await expect(page.getByTestId("gene-links")).toHaveCount(0);
  // Optional questions carry a visible badge.
  for (const id of ["X-peers", "X-parents", "X-mping", "X-creative"]) await expect(page.getByTestId(`question-${id}`).getByTestId("optional-badge")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await noPageScroll(page)).toBe(true);
});

test("C and D branches follow the student's own final answers (kept against the app), with gene links", async ({ page }) => {
  test.slow();
  await page.goto("/");
  await openDemo(page, SITE.demo);
  await expect(page.getByTestId("alignment")).toBeVisible();
  // 4b now shows the multiple alignment.
  await expect(page.getByTestId("msa")).toHaveAttribute("data-status", "done", { timeout: 30_000 });
  await expect(page.getByTestId("msa-placeholder")).toHaveCount(0);
  await shoot(page, "step4", page.locator("section[aria-labelledby=step-4-title]"));
  await expectAbsent(page, partTexts("C", "D", "E"));

  // The app says precise excision; the student says deletion footprint and keeps it.
  await submitCall(page, "deletion_footprint");
  await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", "precise_excision");
  await expect(page.getByTestId("question-C-compare")).toBeVisible();
  await expect(page.getByTestId("question-C-mechanism")).toBeVisible();
  // Positive control: the snippets used for the leak checks do match the page once a question is shown.
  expect(await page.content()).toContain(snippet("C-compare"));
  // Not reconciled yet: no branch, and still no D/E.
  await expectAbsent(page, [...partTexts("D", "E"), ...["C-fp-origin", "C-fp-frame", "C-pe-meaning", "C-ui-why", "C-inc-next"].map((id) => [id, snippet(id)] as const)]);
  await page.getByLabel("Which evidence supports each call?").fill("I trust the gap I saw in the alignment over the app's call.");
  await page.getByRole("radiogroup", { name: "Your final call" }).getByLabel(CALL_INFO.deletion_footprint.label).check();
  await page.getByRole("button", { name: "Save my reconciliation" }).click();
  await expect(page.getByTestId("question-C-fp-origin")).toBeVisible();
  await expect(page.getByTestId("question-C-fp-frame")).toBeVisible();
  await expectAbsent(page, ["C-pe-meaning", "C-ui-why", "C-inc-next"].map((id) => [id, snippet(id)] as const));
  await field(page, "C-fp-origin").fill(ANSWER);
  await shoot(page, "c-block", page.getByTestId("questions-step6"));
  await page.getByRole("button", { name: "Finish this site" }).click();

  // Step 7: nothing from D/E before the location answer is submitted.
  await expect(page.getByTestId("genome-browser")).toBeVisible();
  await expectAbsent(page, partTexts("D", "E"));
  await expect(page.getByTestId("gene-links")).toHaveCount(0);
  // The app says 1 kb upstream; the student says intron of the same gene and keeps it.
  expect(APP.category).toBe("1kb_upstream");
  await page.getByRole("radiogroup", { name: "Where is the site?" }).getByLabel(kindLabel("intron")).check();
  await pickGene(page, "Nearest gene", APP.geneId!);
  await page.getByLabel("How did you decide?").fill("The amber line sits inside the thin line of the gene model.");
  await page.getByRole("button", { name: "Submit my location answer" }).click();
  await expect(page.getByTestId("app-location")).toBeVisible();
  await expect(page.getByTestId("question-D-gene")).toBeVisible();
  await expect(page.getByTestId("question-E-experiment")).toBeVisible();
  await expectAbsent(page, ["D-cds", "D-utr", "D-intron", "D-flank", "D-intergenic"].map((id) => [id, snippet(id)] as const));

  // Gene links: the student's gene (= the app's gene here) at least, all RGAP pages in a new tab.
  const links = page.getByTestId("gene-link");
  await expect(page.getByTestId("gene-links").locator(`[data-gene="${APP.geneId}"]`)).toHaveAttribute("href", `https://rice.uga.edu/cgi-bin/ORF_infopage.cgi?orf=${APP.geneId}`);
  for (const l of await links.all()) {
    await expect(l).toHaveAttribute("href", /^https:\/\/rice\.uga\.edu\/cgi-bin\/ORF_infopage\.cgi\?orf=LOC_Os\d{2}g\d{5}$/);
    await expect(l).toHaveAttribute("target", "_blank");
    await expect(l).toHaveAttribute("rel", "noopener noreferrer");
  }

  await page.getByLabel("Why do the answers differ?").fill("I still read the site as inside the gene, between two exons.");
  await page.getByRole("radiogroup", { name: "Your final answer" }).getByLabel(kindLabel("intron")).check();
  await pickGene(page, "Final nearest gene", APP.geneId!);
  await page.getByRole("button", { name: "Save my location reconciliation" }).click();
  await expect(page.getByTestId("question-D-intron")).toBeVisible();
  await expectAbsent(page, ["D-cds", "D-utr", "D-flank", "D-intergenic", "D-pe-impact", "D-ui-impact", "D-inc-impact"].map((id) => [id, snippet(id)] as const));
  await shoot(page, "d-block", page.getByTestId("questions-step7-d"));
});

test("agreeing answers: matching branches; answers autosave across a reload; the report lists answered and not answered", async ({ page }) => {
  test.slow();
  await page.goto("/");
  await openDemo(page, SITE.demo);
  await expect(page.getByTestId("alignment")).toBeVisible();
  // A tool card's questions fold open; B questions are inline.
  await page.getByTestId("tool-card-abif").getByText(/Look it up/).click();
  await field(page, "A-what.abif").fill(ANSWER);
  await expect(page.getByTestId("tool-card-abif").getByTestId("question-progress")).toHaveText("1 of 3 answered");
  // Screen-reader announcements change only when the answered state (or a block's count) flips, not per keystroke.
  const status = page.getByTestId("question-B3-quality").getByTestId("question-status");
  const blockStatus = page.getByTestId("questions-step3").getByTestId("question-progress-status");
  await expect(status).toHaveAttribute("aria-live", "polite");
  await expect(status).toHaveAttribute("role", "status");
  const before = await status.textContent();
  const blockBefore = await blockStatus.textContent();
  await field(page, "B3-quality").fill("I compared");
  await expect(status).toHaveText(before!);
  await expect(blockStatus).toHaveText(blockBefore!);
  await field(page, "B3-quality").fill(ANSWER);
  await expect(status).toHaveText("This answer now counts as answered.");
  await expect(blockStatus).toHaveText("Read the chromatogram: 1 of 2 answered");
  await field(page, "B3-quality").fill(`${ANSWER} More.`);
  await expect(status).toHaveText("This answer now counts as answered.");
  await field(page, "B3-quality").fill(ANSWER);
  await field(page, "B3-trim").fill("Kept it."); // too short to count
  await expect(page.getByTestId("question-B3-trim")).toContainText(`of 20 letters`);
  await expect(page.getByTestId("questions-step3").getByTestId("question-progress")).toHaveText("1 of 2 answered");

  await submitCall(page, "precise_excision");
  await expect(page.getByTestId("question-C-pe-meaning")).toBeVisible();
  await expectAbsent(page, ["C-fp-origin", "C-ui-why", "C-inc-next"].map((id) => [id, snippet(id)] as const));
  await field(page, "C-pe-meaning").fill(ANSWER);
  await page.getByRole("button", { name: "Finish this site" }).click();

  await expect(page.getByTestId("genome-browser")).toBeVisible();
  await page.getByRole("radiogroup", { name: "Where is the site?" }).getByLabel(kindLabel("upstream")).check();
  await page.getByRole("radiogroup", { name: "Distance upstream of the gene" }).getByLabel("within 1 kb", { exact: true }).check();
  await pickGene(page, "Nearest gene", APP.geneId!);
  await page.getByLabel("How did you decide?").fill("The site is right of the gene, which points left, under 1 kb.");
  await page.getByRole("button", { name: "Submit my location answer" }).click();
  await expect(page.getByTestId("question-D-flank")).toBeVisible();
  await expect(page.getByTestId("question-D-pe-impact")).toBeVisible();
  await expectAbsent(page, ["D-intron", "D-cds", "D-ui-impact", "D-inc-impact"].map((id) => [id, snippet(id)] as const));
  await field(page, "D-hypothesis").fill(ANSWER);
  await page.getByRole("button", { name: "Finish the location step" }).click();

  // Autosave: everything comes back after a reload (the last site is reopened).
  await page.reload();
  await expect(page.getByTestId("question-D-hypothesis")).toBeVisible();
  await expect(field(page, "D-hypothesis")).toHaveValue(ANSWER);
  await expect(field(page, "C-pe-meaning")).toHaveValue(ANSWER);
  await expect(field(page, "B3-quality")).toHaveValue(ANSWER);
  await expect(field(page, "B3-trim")).toHaveValue("Kept it.");
  await page.getByTestId("tool-card-abif").getByText(/Look it up/).click();
  await expect(field(page, "A-what.abif")).toHaveValue(ANSWER);

  // Optional questions skipped: the report is still available.
  await page.getByTestId("report-button-step7").click();
  const rq = page.getByTestId("report-questions");
  await expect(rq).toBeVisible();
  const item = (id: string) => rq.locator(`[data-testid=report-question][data-id="${id}"]`);
  for (const id of ["A-what.abif", "B3-quality", "C-pe-meaning", "D-hypothesis"]) {
    await expect(item(id)).toHaveAttribute("data-answered", "true");
    await expect(item(id)).toContainText(ANSWER);
  }
  await expect(item("B3-trim")).toHaveAttribute("data-answered", "false");
  await expect(item("B3-trim")).toContainText("Not answered");
  await expect(item("B4-junction")).toContainText("Not answered");
  await expect(item("X-peers")).toContainText("Skipped (optional)");
  await expect(rq.locator("[data-testid=report-question-part][data-part=X]")).toContainText("Optional");
  await expect(page.getByTestId("report-questions-missing")).toContainText("required questions were not answered");
  // Only the branches the student saw are listed.
  await expect(item("C-fp-origin")).toHaveCount(0);
  await expect(item("D-intron")).toHaveCount(0);
  await shoot(page, "report", rq);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await noPageScroll(page)).toBe(true);
  await page.getByRole("button", { name: "Back to the workflow" }).click();
  expect(await noPageScroll(page)).toBe(true);
});

test("step 6 reflection follows the read on screen: a second, unrevealed read hides it", async ({ page }) => {
  test.slow();
  await page.goto("/");
  await openDemo(page, SITE.demo);
  await expect(page.getByTestId("alignment")).toBeVisible();
  await submitCall(page, "precise_excision");
  await expect(page.getByTestId("question-C-compare")).toBeVisible();
  await page.getByRole("button", { name: "Finish this site" }).click();
  // Another read of the same site (the fixture file), not yet interpreted: no reflection block on screen for it.
  await page.getByLabel("Open your sequencing file (.ab1)").setInputFiles("tests/fixtures/abif/B_206_F_B07_061.ab1");
  await expect(page.getByRole("button", { name: "Submit my interpretation" })).toBeVisible();
  await expect(page.getByTestId("questions-step6")).toHaveCount(0);
});

test("two tabs: an answer typed in one tab appears in the other, and neither overwrites the other's newer answer", async ({ context }) => {
  test.slow();
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  for (const p of [tabA, tabB]) {
    await p.goto("/");
    await openDemo(p, SITE.demo);
    await expect(p.getByTestId("alignment")).toBeVisible();
  }
  await field(tabA, "B3-quality").fill(ANSWER);
  // Tab B's storage listener brings in tab A's answer.
  await expect(field(tabB, "B3-quality")).toHaveValue(ANSWER);
  // Tab B edits another question, and later the same one: tab A follows both.
  await field(tabB, "B3-trim").fill("I kept the app's trim; the ends were noisy.");
  await expect(field(tabA, "B3-trim")).toHaveValue("I kept the app's trim; the ends were noisy.");
  await field(tabB, "B3-quality").fill(`${ANSWER} Edited in tab B.`);
  await expect(field(tabA, "B3-quality")).toHaveValue(`${ANSWER} Edited in tab B.`);
  // Tab A then saves something else: it must not bring back its older B3-quality text.
  await field(tabA, "B4-junction").fill("The TSD appears once, with clean flanks either side.");
  await expect(field(tabB, "B4-junction")).toHaveValue("The TSD appears once, with clean flanks either side.");
  await expect(field(tabB, "B3-quality")).toHaveValue(`${ANSWER} Edited in tab B.`);
  await tabA.reload();
  await expect(field(tabA, "B3-quality")).toHaveValue(`${ANSWER} Edited in tab B.`);
});
