import { expect, type Page, test } from "@playwright/test";
import demos from "../../public/demo/demos.json" with { type: "json" };
import expected from "../fixtures/demo-expected.json" with { type: "json" };
import { CALL_INFO } from "../../src/core/presentation";
import type { CallType } from "../../src/core/classify";
import { FILE_INPUT, FIXTURE, openDemo, tracePixels } from "./helpers";

/** Text that only belongs to the revealed automatic analysis. */
const REVEAL_ONLY = ["Footprint signature", "Key numbers", "Why the app did not make a call", "About this example"];

const STUDENT_CALL: CallType = "precise_excision";
const JUSTIFICATION = "The read continues across the site with no gaps.";
const RECONCILIATION = "The app found evidence I missed, so I compared the alignment and the peaks again.";

async function submitCall(page: Page, call: CallType = STUDENT_CALL) {
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel(CALL_INFO[call].label).check();
  await page.getByLabel("Explain your reasoning").fill(JUSTIFICATION);
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
}

async function pick(page: Page, label: string, option: string | RegExp) {
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option }).click();
}

const inStep6 = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest("section[aria-labelledby=step-6-title]") != null);

for (const demo of demos.demos) {
  const d = { ...demo, ...expected[demo.id as keyof typeof expected] };
  test(`${d.id}: evidence, student call, then reveal (${d.expectedCall})`, async ({ page }) => {
    await page.goto("/");
    await openDemo(page, d.id);
    const canvas = page.getByTestId("chromatogram");
    await expect(canvas).toBeVisible();
    await expect.poll(() => tracePixels(canvas)).toBeGreaterThan(2000);
    await expect(page.getByTestId("alignment")).toBeVisible();
    await expect(page.getByTestId("site-summary")).toContainText(d.entryId.split("|")[2]!);
    await expect(page.getByTestId("automatic-call")).toHaveCount(0); // hidden before the student commits
    await expect(page.getByText(d.lesson)).toHaveCount(0); // the example's lesson would give the answer away
    const body = page.locator("body");
    for (const t of REVEAL_ONLY) await expect(body).not.toContainText(t);

    await submitCall(page);
    const auto = page.getByTestId("automatic-call");
    await expect(auto).toHaveAttribute("data-call", d.expectedCall);
    await expect(page.getByText(d.lesson)).toBeVisible();
    await expect(body).toContainText("Key numbers");
    await expect.poll(() => inStep6(page)).toBe(true); // focus moved to the revealed analysis
    await expect(page.getByTestId("interpretation-status")).toContainText("The automatic analysis is shown below");
    // Answers are locked once the automatic call is shown: no manual start-over in any step.
    await expect(page.getByRole("button", { name: /start .*over/i })).toHaveCount(0);

    if (d.expectedCall !== STUDENT_CALL) {
      await expect(page.getByText("Different calls")).toBeVisible();
      await page.getByLabel("Which evidence supports each call?").fill(RECONCILIATION);
      await page.getByRole("radiogroup", { name: "Your final call" }).getByLabel(CALL_INFO[d.expectedCall as CallType].label).check();
      await page.getByRole("button", { name: "Save my reconciliation" }).click();
      await expect(page.getByRole("button", { name: "Finish this site" })).toBeFocused();
    } else {
      await expect(page.getByText("Same call")).toBeVisible();
    }
    await page.getByRole("button", { name: "Finish this site" }).click();
    await expect(page.getByTestId("complete")).toContainText(CALL_INFO[d.expectedCall as CallType].label);
    await expect(page.getByTestId("complete")).toBeFocused();
  });
}

test("picking population, line and site updates the site summary; uploading a file aligns it", async ({ page }) => {
  await page.goto("/");
  await pick(page, "Population", "Pop3");
  await pick(page, "RIL (line)", "B_206");
  await pick(page, "mPing site", /Chr2:7567164/);
  const summary = page.getByTestId("site-summary");
  await expect(summary).toContainText("Chr2:7567164-7567166");
  await expect(summary).toContainText("Parents of B_206");
  await expect(summary).toContainText("Where is this site relative to genes?");
  await expect(summary).not.toContainText(/protein-coding|intron|upstream|downstream|between genes|LOC_Os/i);

  await page.getByLabel(FILE_INPUT).setInputFiles(FIXTURE);
  await expect(page.getByTestId("loaded-file")).toContainText("B_206_F_B07_061.ab1");
  await expect(page.getByTestId("loaded-file")).toContainText("SHA-256");
  await expect(page.getByTestId("alignment")).toBeVisible();
  await expect(page.getByTestId("alignment")).toContainText("Your read vs the empty site");

  // Troubleshooting tools are logged.
  await page.getByRole("button", { name: "Show second peaks" }).click();
  await page.getByRole("button", { name: "Flip orientation" }).click();
  await expect(page.getByText(/\(you chose\)/)).toBeVisible();
  await page.getByText(/Your troubleshooting log/).click();
  await expect(page.getByTestId("tool-log").locator("li")).toHaveCount(2);

  // Changing the site resets nothing destructive but changes the summary.
  await pick(page, "mPing site", /Chr1:40261725/);
  await expect(summary).toContainText("Chr1:40261725");
});

test("a revealed call stays locked: another read starts afresh, returning restores it", async ({ page }) => {
  await page.goto("/");
  await openDemo(page, "demo-1");
  await expect(page.getByTestId("alignment")).toBeVisible();
  await submitCall(page);
  await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", "precise_excision");
  await openDemo(page, "demo-2");
  await expect(page.getByTestId("site-summary")).toContainText("Chr1:39904180");
  await expect(page.getByRole("button", { name: "Submit my interpretation" })).toBeVisible();
  await expect(page.getByTestId("automatic-call")).toHaveCount(0);
  await openDemo(page, "demo-1");
  await expect(page.getByTestId("site-summary")).toContainText("Chr5:15213006");
  await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", "precise_excision");
  await expect(page.getByTestId("student-call")).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit my interpretation" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /start .*over/i })).toHaveCount(0);
});

test("a non-AB1 upload shows a friendly error", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel(FILE_INPUT).setInputFiles({
    name: "notes.ab1",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("this is not a trace file"),
  });
  await expect(page.getByRole("alert")).toContainText("That file could not be opened");
  await expect(page.getByTestId("chromatogram")).toHaveCount(0);
});

test("an analysis error after submit can be retried or started over", async ({ page }) => {
  await page.goto("/");
  await openDemo(page, "demo-1");
  await expect(page.getByTestId("alignment")).toBeVisible();
  // An invalid scoring setting makes the analysis worker fail.
  await page.getByText("Advanced settings").click();
  const mismatch = page.getByLabel("Mismatch score", { exact: true });
  await mismatch.fill("5");
  await mismatch.press("Enter");
  await expect(page.getByText("The analysis could not run")).toBeVisible();
  await submitCall(page);
  const panel = page.getByTestId("analysis-failed");
  await expect(panel).toContainText("could not finish");
  await expect(page.getByTestId("automatic-call")).toHaveCount(0);
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel).toBeVisible(); // still failing with the same settings
  await panel.getByRole("button", { name: "Start over" }).click();
  await expect(page.getByRole("button", { name: "Submit my interpretation" })).toBeVisible();
  // Fix the settings, submit again: the reveal follows.
  await page.getByRole("button", { name: "Reset to defaults" }).click();
  await submitCall(page);
  await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", "precise_excision");
});

test("advanced settings start closed and re-run the analysis", async ({ page }) => {
  await page.goto("/");
  await openDemo(page, "demo-1");
  await submitCall(page);
  await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", "precise_excision");
  const quality = page.getByLabel("Lowest quality score near the site", { exact: true });
  await expect(quality).toBeHidden();
  await page.getByText("Advanced settings").click();
  await quality.fill("99");
  await quality.press("Enter");
  await expect(page.getByText(/the analysis now says/)).toContainText("Inconclusive");
  await expect(page.getByText("Current analysis (after your changes)")).toBeVisible();
  // The recorded call does not change.
  await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", "precise_excision");
  await page.getByRole("button", { name: "Reset to defaults" }).click();
  await expect(page.getByText(/the analysis now says/)).toHaveCount(0);
  await expect(page.getByText("Current analysis (after your changes)")).toHaveCount(0);
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no horizontal page scroll before and after the reveal", async ({ page }) => {
    const noPageScroll = () => page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth);
    await page.goto("/");
    expect(await noPageScroll()).toBe(true);
    await openDemo(page, "demo-2");
    await expect(page.getByTestId("alignment")).toBeVisible();
    await page.getByRole("button", { name: "Show second peaks" }).click();
    expect(await noPageScroll()).toBe(true);
    await submitCall(page);
    await expect(page.getByTestId("automatic-call")).toBeVisible();
    await page.getByText("Advanced settings").click();
    expect(await noPageScroll()).toBe(true);
  });
});
