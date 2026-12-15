import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { appLocation, LOCATION_KINDS } from "../../src/core/locationAnswer";
import { STORAGE_KEY } from "../../src/core/persistence";
import { CALL_INFO } from "../../src/core/presentation";
import { parseReport } from "../../src/core/report";
import { RegionSchema } from "../../src/core/schema";
import { openDemo } from "./helpers";

// Per-site report: complete a demo site, open the report, download and re-open the JSON, persistence across a
// reload, "Clear my work", print media, phone width. Set REPORT_SHOTS_DIR to also save screenshots and a PDF.
const SHOTS = process.env.REPORT_SHOTS_DIR;
const SITE = { demo: "demo-1", siteText: "Chr5:15213006", line: "B_138", file: "Chr5_15213006-15213008.json" };
const region = RegionSchema.parse(JSON.parse(readFileSync(`public/data/regions/${SITE.file}`, "utf8")));
const APP = appLocation(region); // 1kb_upstream of a − strand gene (asserted in genome.spec.ts)
const NAME = "Ada Lovelace";
const SECTION = "Lab section 3";
const REPORT_FILE = "mping-report_B_138_Chr5-15213006-15213008.json";

async function finishFootprint(page: Page, demo = SITE.demo, call: keyof typeof CALL_INFO = "precise_excision") {
  await openDemo(page, demo);
  await expect(page.getByTestId("alignment")).toBeVisible();
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel(CALL_INFO[call].label).check();
  await page.getByLabel("Explain your reasoning").fill("The read joins both flanks with nothing extra or missing.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await page.getByRole("button", { name: "Finish this site" }).click();
  await expect(page.getByTestId("complete")).toBeVisible();
}

async function finishLocation(page: Page) {
  await expect(page.getByTestId("genome-browser")).toBeVisible();
  await page.getByRole("radiogroup", { name: "Where is the site?" }).getByLabel(LOCATION_KINDS.find((k) => k.kind === "upstream")!.label).check();
  await page.getByRole("radiogroup", { name: "Distance upstream of the gene" }).getByLabel("within 1 kb", { exact: true }).check();
  await page.getByRole("combobox", { name: "Nearest gene", exact: true }).click();
  await page.getByRole("option", { name: APP.geneId!, exact: true }).click();
  await page.getByLabel("How did you decide?").fill("The site is right of the gene, which points left, under 1 kb.");
  await page.getByRole("button", { name: "Submit my location answer" }).click();
  await page.getByRole("button", { name: "Finish the location step" }).click();
  await expect(page.getByTestId("location-complete")).toBeVisible();
}

const noPageScroll = (page: Page) => page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth);

test("complete a demo site → report → JSON → reload keeps work → clear → re-open the saved report", async ({ page }) => {
  test.slow();
  await page.goto("/");
  await finishFootprint(page);
  await finishLocation(page);

  // Open the report from the end of step 7.
  await page.getByTestId("report-button-step7").click();
  const view = page.getByTestId("report-view");
  await expect(view).toHaveAttribute("data-mode", "live");
  await expect(page.getByRole("heading", { level: 1, name: /B_138 · Chr5:15,213,006–15,213,008/ })).toBeFocused();
  await expect(page.getByTestId("report-example")).toContainText("Example — not your data");
  await expect(page.getByTestId("report-site")).toContainText("Pop3");
  await expect(page.getByTestId("report-site")).toContainText("HEG4");
  await expect(page.getByTestId("report-read")).toHaveCount(1);
  await expect(page.getByTestId("report-read")).toContainText("demo-1-B_138-Chr5_15213006-15213008-R.ab1");
  await expect(page.getByTestId("report-chromatogram")).toBeVisible();
  await expect(page.getByTestId("report-alignment")).toContainText("Your read vs the empty site");
  await expect(page.getByTestId("report-footprint")).toHaveAttribute("data-status", "complete");
  await expect(page.getByTestId("report-footprint")).toContainText("Final call: Precise excision");
  await expect(page.getByTestId("report-location")).toHaveAttribute("data-status", "complete");
  await expect(page.getByTestId("report-app-location")).toContainText(APP.geneId!);
  await expect(page.getByTestId("report-incomplete")).toHaveCount(0);
  await expect(view).toContainText("automatic calls are aids, not ground truth");
  await page.getByLabel("Your name").fill(NAME);
  await page.getByLabel("Lab section").fill(SECTION);
  await expect(page.locator(".rpt-meta")).toContainText(NAME);

  // Download the JSON and check it.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download JSON" }).click()]);
  expect(download.suggestedFilename()).toBe(REPORT_FILE);
  const jsonPath = test.info().outputPath(REPORT_FILE);
  await download.saveAs(jsonPath);
  const json = readFileSync(jsonPath, "utf8");
  const parsed = parseReport(json);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  const r = parsed.report;
  expect(r.example).toBe(true);
  expect(r.student).toEqual({ name: NAME, section: SECTION });
  expect(r.site).toMatchObject({ line: "B_138", chrom: "Chr5", siteStart: 15213006 });
  expect(r.app.version).toMatch(/^([0-9a-f]{7,}|dev)$/);
  expect(r.data.dataVersion).toBe("v1");
  expect(Object.keys(r.data.manifestHashes).length).toBeGreaterThan(0);
  expect(r.reads).toHaveLength(1);
  expect(r.reads[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(r.reads[0]!.chromatogramPng).toMatch(/^data:image\/png;base64,/);
  expect(r.reads[0]!.chromatogramPng!.length).toBeLessThanOrEqual(200_000);
  expect(r.reads[0]!.footprint).toMatchObject({ status: "complete", agreement: "agree", finalCall: "precise_excision" });
  expect(r.location).toMatchObject({ status: "complete", agreement: "agree", final: { category: APP.category, geneId: APP.geneId } });

  if (SHOTS) await page.screenshot({ path: join(SHOTS, "report-desktop.png"), fullPage: true });

  // Print media: the app chrome is hidden, the sheet stays.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("group", { name: "Report actions" })).toBeHidden();
  await expect(page.getByTestId("app-footer")).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: /mPing Excision Explorer/ })).toBeHidden();
  await expect(page.getByLabel("Your name")).toBeHidden();
  await expect(page.locator(".rpt-sheet")).toBeVisible();
  if (SHOTS) {
    await page.screenshot({ path: join(SHOTS, "report-print.png"), fullPage: true });
    await page.pdf({ path: join(SHOTS, "report-sample.pdf"), format: "A4", printBackground: true });
  }
  await page.emulateMedia({ media: "screen" });

  // Opening a saved report changes neither the live work nor what is saved in the browser.
  await page.getByRole("button", { name: "Back to the workflow" }).click();
  const storedBefore = await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);
  await page.getByLabel("Open a saved report (.json)").setInputFiles(jsonPath);
  await expect(page.getByTestId("saved-report-banner")).toBeVisible();
  await page.getByRole("button", { name: "Back to the workflow" }).click();
  await expect(page.getByTestId("location-complete")).toBeVisible();
  await expect(page.getByTestId("complete")).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).toBe(storedBefore);

  // Reload: answers persist (restored site, locked/finished state), the report is still available.
  await page.reload();
  await expect(page.getByTestId("restore-notice")).toContainText("reopen the .ab1 file");
  await expect(page.getByTestId("site-summary")).toContainText(SITE.siteText);
  await expect(page.getByTestId("location-complete")).toBeVisible();
  await expect(page.getByTestId("saved-reads")).toContainText("finished · final call Precise excision");
  await page.getByTestId("report-button-saved").click();
  await expect(page.getByTestId("report-footprint")).toHaveAttribute("data-status", "complete");
  await expect(page.getByTestId("report-location")).toHaveAttribute("data-status", "complete");
  await expect(page.getByTestId("report-chromatogram")).toHaveCount(0);
  await expect(page.getByTestId("report-read")).toContainText("Reopen it in step 2");
  await expect(page.getByLabel("Your name")).toHaveValue(NAME);
  await page.getByRole("button", { name: "Back to the workflow" }).click();
  // Reopening the same read brings back its locked, finished interpretation.
  await openDemo(page, SITE.demo);
  await expect(page.getByTestId("complete")).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit my interpretation" })).toHaveCount(0);

  // Clear my work (with confirmation) wipes it.
  await page.getByRole("button", { name: "Clear my work" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).not.toBeNull();
  await page.getByRole("button", { name: "Clear my work" }).click();
  await page.getByRole("button", { name: "Yes, clear my work" }).click();
  await expect(page.getByTestId("cleared-status")).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).toBeNull();
  await page.reload();
  await expect(page.getByTestId("restore-notice")).toHaveCount(0);
  await expect(page.getByTestId("site-summary")).toHaveCount(0);
  await expect(page.getByTestId("location-locked")).toBeVisible();

  // Re-open the downloaded JSON: read-only render.
  await page.getByLabel("Open a saved report (.json)").setInputFiles(jsonPath);
  await expect(page.getByTestId("saved-report-banner")).toContainText("Viewing a saved report");
  await expect(page.getByTestId("report-view")).toHaveAttribute("data-mode", "saved");
  await expect(page.getByRole("button", { name: "Download JSON" })).toHaveCount(0);
  await expect(page.getByLabel("Your name")).toHaveCount(0);
  await expect(page.locator(".rpt-meta")).toContainText(NAME);
  await expect(page.getByTestId("report-chromatogram")).toBeVisible();
  await expect(page.getByTestId("report-location")).toHaveAttribute("data-status", "complete");
  await page.getByRole("button", { name: "Back to the workflow" }).click();

  // A tampered file is refused with a friendly message.
  const tampered = JSON.parse(json);
  tampered.reads[0].footprint.finalCall = "teleported";
  await page.getByLabel("Open a saved report (.json)").setInputFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(tampered)) });
  await expect(page.getByTestId("saved-report-error")).toContainText("changed or damaged");
  await expect(page.getByTestId("report-view")).toHaveCount(0);
});

test("footprint only: the report opens from step 6 with the location marked incomplete", async ({ page }) => {
  await page.goto("/");
  await finishFootprint(page, "demo-2", "deletion_footprint");
  await page.getByTestId("report-button-step6").click();
  await expect(page.getByTestId("report-footprint")).toHaveAttribute("data-status", "complete");
  await expect(page.getByTestId("report-location")).toHaveAttribute("data-status", "not_started");
  await expect(page.getByTestId("report-location")).toContainText("Incomplete");
  await expect(page.getByTestId("report-example")).toBeVisible();
});

test("two reads (R then F) of one site: one report, a page break between reads when printed", async ({ page }) => {
  test.slow();
  await page.goto("/");
  await finishFootprint(page, "demo-6", "insertion_footprint");
  await finishFootprint(page, "demo-5", "inconclusive");
  await page.getByTestId("report-button-step6").click();
  const reads = page.getByTestId("report-read");
  await expect(reads).toHaveCount(2);
  await expect(reads.nth(0)).toContainText("demo-6-B_151-Chr5_15210313-15210315-R.ab1"); // first analysed comes first
  await expect(reads.nth(1)).toContainText("demo-5-B_151-Chr5_15210313-15210315-F.ab1");
  await expect(reads.nth(0).getByTestId("report-chromatogram")).toBeVisible(); // captured when switching reads
  await expect(reads.nth(1).getByTestId("report-chromatogram")).toBeVisible();
  await page.emulateMedia({ media: "print" });
  const breakBefore = (i: number) => reads.nth(i).evaluate((el) => getComputedStyle(el).breakBefore);
  expect(await breakBefore(0)).not.toBe("page");
  expect(await breakBefore(1)).toBe("page");
  if (SHOTS) await page.pdf({ path: join(SHOTS, "report-sample-two-reads.pdf"), format: "Letter", printBackground: true });
});

test("a file opened but not interpreted is listed compactly, not as a full read section", async ({ page }) => {
  test.slow();
  await page.goto("/");
  await finishFootprint(page, "demo-6", "insertion_footprint");
  await openDemo(page, "demo-5"); // same site, analysed but no call submitted
  await expect(page.getByTestId("alignment")).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit my interpretation" })).toBeVisible();
  await page.getByTestId("report-button-saved").click();
  await expect(page.getByTestId("report-read")).toHaveCount(1);
  await expect(page.getByTestId("report-read")).toContainText("demo-6-B_151-Chr5_15210313-15210315-R.ab1");
  await expect(page.getByTestId("report-read")).not.toContainText("of 2");
  const other = page.getByTestId("report-not-interpreted");
  await expect(other).toContainText("Other files opened (not interpreted)");
  await expect(other.getByRole("listitem")).toHaveCount(1);
  await expect(other).toContainText("demo-5-B_151-Chr5_15210313-15210315-F.ab1");
  await expect(other).toContainText("RICE_REPEAT_F");
  await expect(other).toContainText(/SHA-256 [0-9a-f]{12}…/);
  // The JSON keeps it under reads with status not_started.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download JSON" }).click()]);
  const path = test.info().outputPath("opened.json");
  await download.saveAs(path);
  const r = parseReport(readFileSync(path, "utf8"));
  expect(r.ok && r.report.reads.map((x) => x.footprint.status)).toEqual(["complete", "not_started"]);
});

async function downloadReport(page: Page, name: string) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download JSON" }).click()]);
  const path = test.info().outputPath(name);
  await download.saveAs(path);
  const r = parseReport(readFileSync(path, "utf8"));
  if (!r.ok) throw new Error(r.error);
  return r.report;
}
/** The report chromatogram was drawn with this trim (first-last, 1-based) and the report prints the same trim. */
async function expectSnapshotTrim(page: Page, trim: string) {
  await expect(page.getByTestId("report-chromatogram")).toHaveAttribute("data-trim", trim);
  const [first, last] = trim.split("-");
  await expect(page.getByTestId("report-read")).toContainText(`bases ${Number(first).toLocaleString("en-US")}–${Number(last).toLocaleString("en-US")} kept`);
}
const withoutTime = <T extends { generatedAt: string }>(r: T) => ({ ...r, generatedAt: "" });

test("evidence is frozen at the reveal and restored when a saved read is reopened", async ({ page }) => {
  test.slow();
  await page.goto("/");
  await openDemo(page, "demo-2");
  await expect(page.getByTestId("alignment")).toBeVisible();
  const nudge = page.getByRole("button", { name: "Move trim start one base right" });
  await nudge.click();
  await nudge.click();
  const trimText = await page.getByRole("group", { name: "Trim start" }).textContent();
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel(CALL_INFO.deletion_footprint.label).check();
  await page.getByLabel("Explain your reasoning").fill("Fourteen bases are missing across the site.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await page.getByRole("button", { name: "Finish this site" }).click();
  await page.getByTestId("report-button-step6").click();
  const a = await downloadReport(page, "a.json");
  expect(a.reads[0]!.troubleshooting).toHaveLength(1);
  const frozenTrim = `${a.reads[0]!.trim.firstBase}-${a.reads[0]!.trim.lastBase}`;
  await expectSnapshotTrim(page, frozenTrim);

  // A change after the reveal shows in the app but not in the report.
  await page.getByRole("button", { name: "Back to the workflow" }).click();
  await nudge.click();
  await expect(page.getByRole("group", { name: "Trim start" })).not.toHaveText(trimText ?? "");
  await page.getByTestId("report-button-step6").click();
  const b = await downloadReport(page, "b.json");
  expect(b.reads[0]!.trim).toEqual(a.reads[0]!.trim);
  // The picture's shaded region uses the frozen trim too (not the one nudged after the reveal).
  await expectSnapshotTrim(page, frozenTrim);
  expect(b.reads[0]!.alignmentExcerpt).toBe(a.reads[0]!.alignmentExcerpt);

  // Reload and reopen the same read: its evidence comes back, and the report is identical.
  await page.reload();
  await openDemo(page, "demo-2");
  await expect(page.getByTestId("complete")).toBeVisible();
  await expect(page.getByRole("group", { name: "Trim start" })).toHaveText(trimText ?? "");
  await expect(page.getByTestId("tool-log")).toBeAttached();
  await page.getByTestId("report-button-step6").click();
  await expect(page.getByTestId("report-chromatogram")).toBeVisible();
  const c = await downloadReport(page, "c.json");
  // Identical to the report made before the reload, except the troubleshooting log, which stays live (it also
  // records the change made after the reveal, exactly as before the reload).
  expect(c.reads[0]!.troubleshooting).toEqual(b.reads[0]!.troubleshooting);
  const noLog = (r: typeof a) => ({ ...withoutTime(r), reads: r.reads.map((x) => ({ ...x, troubleshooting: [] })) });
  expect(noLog(c)).toEqual(noLog(a));
  expect(withoutTime(c)).toEqual(withoutTime(b));
});

test("a revealed but unfinished read stays locked after a reload", async ({ page }) => {
  await page.goto("/");
  await openDemo(page, "demo-3");
  await expect(page.getByTestId("alignment")).toBeVisible();
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel(CALL_INFO.precise_excision.label).check(); // the app says insertion
  await page.getByLabel("Explain your reasoning").fill("The read joins both flanks with nothing extra or missing.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await expect(page.getByTestId("automatic-call")).toBeVisible();
  await page.reload();
  await openDemo(page, "demo-3");
  await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", "insertion_footprint");
  await expect(page.getByRole("button", { name: "Submit my interpretation" })).toHaveCount(0);
  await expect(page.getByLabel("Which evidence supports each call?")).toBeVisible();
});

test("two tabs: a tab that was still before the reveal cannot downgrade a finished answer", async ({ page, context }) => {
  test.slow();
  await page.goto("/");
  const other = await context.newPage();
  await other.goto("/"); // opened before any work exists
  await finishFootprint(page);
  const stored = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "{}"), STORAGE_KEY);
  // The other tab picks up the finished answer from the first tab and saves without undoing it.
  await openDemo(other, SITE.demo);
  await expect(other.getByTestId("complete")).toBeVisible();
  await expect(other.getByRole("button", { name: "Submit my interpretation" })).toHaveCount(0);
  await other.getByRole("button", { name: "Show second peaks" }).click(); // a change → a save
  const reads = (await stored()).sites["Pop3|B_138|Chr5:15213006-15213008"].reads;
  expect(reads[0].interpretation.phase).toBe("complete");
  await other.close();
});

test("work saved by a newer app version is not overwritten, with a notice", async ({ page }) => {
  await page.addInitScript((k) => {
    if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify({ version: 99, sites: {} }));
  }, STORAGE_KEY);
  await page.goto("/");
  await expect(page.getByTestId("restore-notice")).toContainText("newer version of the app");
  await finishFootprint(page, "demo-2", "deletion_footprint");
  expect(JSON.parse((await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY))!)).toEqual({ version: 99, sites: {} });
});

test("a saved-report file over 5 MB is refused before reading", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Open a saved report (.json)").setInputFiles({ name: "big.json", mimeType: "application/json", buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 32) });
  await expect(page.getByTestId("saved-report-error")).toContainText("too large");
});

test("works when browser storage throws: nothing saved, a warning, reports still work", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });
  await page.goto("/");
  await expect(page.getByTestId("restore-notice")).toContainText("not letting the app save your work");
  await finishFootprint(page, "demo-2", "deletion_footprint");
  await page.getByTestId("report-button-step6").click();
  await expect(page.getByTestId("report-view")).toBeVisible();
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the report fits without horizontal page scroll", async ({ page }) => {
    await page.goto("/");
    await finishFootprint(page, "demo-2", "deletion_footprint");
    await page.getByTestId("report-button-step6").click();
    await expect(page.getByTestId("report-alignment")).toBeVisible();
    await expect(page.getByTestId("report-chromatogram")).toBeVisible();
    expect(await noPageScroll(page)).toBe(true);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "report-phone.png"), fullPage: true });
  });
});
