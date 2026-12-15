import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { appLocation, describeLocationAnswer, explainLocation, LOCATION_KINDS, type LocationKind } from "../../src/core/locationAnswer";
import { CALL_INFO } from "../../src/core/presentation";
import type { CallType } from "../../src/core/classify";
import { openDemo } from "./helpers";
import { RegionSchema, type Region } from "../../src/core/schema";

// Two sites from the demos: a + strand gene (demo-3) and a − strand gene (demo-1).
const PLUS = { pop: "Pop3", line: "B_207", site: /Chr7:2675928/, demo: "demo-3", siteText: "Chr7:2675928", call: "insertion_footprint" as CallType, file: "Chr7_2675928-2675930.json" };
const MINUS = { pop: "Pop3", line: "B_138", site: /Chr5:15213006/, demo: "demo-1", siteText: "Chr5:15213006", call: "precise_excision" as CallType, file: "Chr5_15213006-15213008.json" };

const regionOf = (file: string): Region => RegionSchema.parse(JSON.parse(readFileSync(`public/data/regions/${file}`, "utf8")));
function expectedFor(file: string) {
  const region = regionOf(file);
  const app = appLocation(region);
  return { region, app, explanation: explainLocation(app, region), described: describeLocationAnswer(app) };
}

const JUSTIFICATION = "The amber line sits on the thick box of the first gene.";
const RECONCILIATION = "I misread which end of the gene is its start; the arrow points the other way.";
const kindLabel = (k: LocationKind) => LOCATION_KINDS.find((x) => x.kind === k)!.label;

async function pick(page: Page, label: string, option: string | RegExp) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: typeof option === "string" }).click();
}
/** Open the site's example read and finish the footprint interpretation (the genome step, step 7, unlocks then). */
async function pickSite(page: Page, s: typeof PLUS) {
  await openDemo(page, s.demo);
  await expect(page.getByTestId("site-summary")).toContainText(s.siteText);
  const done = page.getByTestId("complete");
  const submit = page.getByRole("button", { name: "Submit my interpretation" });
  await expect(done.or(submit)).toBeVisible(); // wait for this site's own interpretation state to be on screen
  if (await done.isVisible()) return; // returning to a site already finished
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel(CALL_INFO[s.call].label).check();
  await page.getByLabel("Explain your reasoning").fill("The read shows what the app should find at the site.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await page.getByRole("button", { name: "Finish this site" }).click();
  await expect(done).toBeVisible();
}
const step7 = (page: Page) => page.locator("section[aria-labelledby=step-7-title]");

/** None of the app's location (category phrase, gene explanation) is anywhere in the page, attributes included. */
async function expectNoAppLocation(page: Page, exp: ReturnType<typeof expectedFor>) {
  await expect(page.getByTestId("app-location")).toHaveCount(0);
  await expect(page.getByTestId("location-explanation")).toHaveCount(0);
  const html = await page.content();
  for (const t of [exp.explanation, exp.described, "The gene models say", "so it is", "so the site is", "data-category"]) {
    expect(html, t).not.toContain(t);
  }
  if (/kb_/.test(exp.app.category)) expect(html).not.toContain(exp.app.category);
}

async function answer(page: Page, scope: string, kind: LocationKind, gene: string, band?: number) {
  await page.getByRole("radiogroup", { name: scope }).getByLabel(kindLabel(kind)).check();
  if (band) {
    const dir = kind === "upstream" ? "upstream" : "downstream";
    await page.getByRole("radiogroup", { name: `Distance ${dir} of the gene` }).getByLabel(band === 1 ? "within 1 kb" : `${band - 1}–${band} kb`, { exact: true }).check();
  }
  await pick(page, scope === "Where is the site?" ? "Nearest gene" : "Final nearest gene", gene);
}

test("step 7 is locked, and fetches nothing, until the footprint interpretation is complete", async ({ page }) => {
  const regionRequests: string[] = [];
  page.on("request", (r) => r.url().includes("/data/regions/") && regionRequests.push(r.url()));
  await page.goto("/");
  const locked = "Finish your footprint interpretation first; then place the site in its genomic context.";
  await expect(step7(page)).toContainText(locked);
  await expect(step7(page)).toHaveAttribute("data-state", "todo");
  await openDemo(page, PLUS.demo);
  await expect(page.getByTestId("alignment")).toBeVisible();
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel(CALL_INFO[PLUS.call].label).check();
  await page.getByLabel("Explain your reasoning").fill("The read shows what the app should find at the site.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await expect(page.getByTestId("automatic-call")).toBeVisible(); // revealed, not yet finished
  await expect(step7(page)).toContainText(locked);
  await expect(page.getByTestId("genome-browser")).toHaveCount(0);
  await expectNoAppLocation(page, expectedFor(PLUS.file));
  expect(regionRequests).toEqual([]);
  await page.getByRole("button", { name: "Finish this site" }).click();
  await expect(page.getByTestId("genome-browser")).toBeVisible();
  await expect(step7(page)).not.toContainText(locked);
  expect(regionRequests).toHaveLength(1);
});

test("+ strand site: browser renders; wrong answer → reveal → reconcile → done", async ({ page }) => {
  const exp = expectedFor(PLUS.file);
  expect(exp.app.category).toBe("3kb_upstream");
  await page.goto("/");
  await pickSite(page, PLUS);

  const browser = page.getByTestId("genome-browser");
  await expect(browser).toBeVisible();
  await expect(browser.locator("g.gb-track")).toHaveCount(exp.region.genes.length);
  for (const g of exp.region.genes) await expect(browser.locator(`g.gb-track[data-gene="${g.id}"]`)).toBeAttached();
  await expect(page.getByTestId("site-marker")).toBeVisible();
  await expect(browser).toContainText("mPing site · Chr7:2,675,928–2,675,930");
  await expectNoAppLocation(page, exp);

  // A wrong answer: inside a CDS of the first gene that is not the app's gene.
  const wrongGene = exp.region.genes.find((g) => g.id !== exp.app.geneId)?.id ?? "No gene (more than 5 kb from every gene)";
  await answer(page, "Where is the site?", "CDS", wrongGene);
  await page.getByLabel("How did you decide?").fill(JUSTIFICATION);
  await expectNoAppLocation(page, exp);
  await page.getByRole("button", { name: "Submit my location answer" }).click();

  const app = page.getByTestId("app-location");
  await expect(app).toHaveAttribute("data-category", exp.app.category);
  await expect(app).toHaveAttribute("data-gene", exp.app.geneId!);
  await expect(page.getByTestId("location-explanation")).toHaveText(exp.explanation);
  await expect(page.getByTestId("location-explanation")).toContainText("points right (+ strand)");
  await expect(page.getByText("Different answers")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What the gene models say" })).toBeFocused();
  await expect(page.getByTestId("location-status")).toContainText("The app's location is shown");
  // Answers are locked once the app's answer is shown: no manual start-over.
  await expect(step7(page).getByRole("button", { name: /start .*over/i })).toHaveCount(0);

  await page.getByLabel("Why do the answers differ?").fill(RECONCILIATION);
  await answer(page, "Your final answer", "upstream", exp.app.geneId!, 3);
  await page.getByRole("button", { name: "Save my location reconciliation" }).click();
  const finish = page.getByRole("button", { name: "Finish the location step" });
  await expect(finish).toBeFocused();
  await finish.click();
  const done = page.getByTestId("location-complete");
  await expect(done).toBeFocused();
  await expect(done).toContainText(exp.described);
  await expect(step7(page)).toHaveAttribute("data-state", "done");
});

test("− strand site: a matching answer needs no reconciliation", async ({ page }) => {
  test.slow(); // opens two examples and finishes both interpretations before the genome step
  const exp = expectedFor(MINUS.file);
  expect(exp.app.category).toBe("1kb_upstream");
  expect(exp.region.genes.find((g) => g.id === exp.app.geneId)!.strand).toBe("-");
  await page.goto("/");
  await pickSite(page, MINUS);
  await expect(page.getByTestId("genome-browser")).toBeVisible();
  await expect(page.locator(`g.gb-track[data-gene="${exp.app.geneId}"]`)).toHaveAttribute("data-strand", "-");
  await expectNoAppLocation(page, exp);

  await answer(page, "Where is the site?", "upstream", exp.app.geneId!, 1);
  await page.getByLabel("How did you decide?").fill("The site is right of the gene, which points left, under 1 kb.");
  await page.getByRole("button", { name: "Submit my location answer" }).click();
  await expect(page.getByTestId("app-location")).toHaveAttribute("data-category", "1kb_upstream");
  await expect(page.getByTestId("location-explanation")).toHaveText(exp.explanation);
  await expect(page.getByTestId("location-explanation")).toContainText("points left (− strand)");
  await expect(page.getByTestId("location-reveal").getByText("Same answer")).toBeVisible();
  await expect(step7(page).getByRole("button", { name: /start .*over/i })).toHaveCount(0);
  await expect(page.getByLabel("Why do the answers differ?")).toHaveCount(0);
  await page.getByRole("button", { name: "Finish the location step" }).click();
  await expect(page.getByTestId("location-complete")).toBeVisible();

  // Another site has its own (blank) step; coming back restores the locked, finished answer.
  await pickSite(page, PLUS);
  await expect(page.getByRole("button", { name: "Submit my location answer" })).toBeVisible();
  await expect(page.getByTestId("app-location")).toHaveCount(0);
  await pickSite(page, MINUS);
  await expect(page.getByTestId("location-complete")).toBeVisible();
  await expect(page.getByTestId("app-location")).toHaveAttribute("data-category", "1kb_upstream");
  await expect(page.getByRole("button", { name: "Submit my location answer" })).toHaveCount(0);
});

test("zoom, pan, drag, keyboard and zoom to site", async ({ page }) => {
  await page.goto("/");
  await pickSite(page, PLUS);
  const range = page.getByTestId("genome-view-range");
  await expect(range).toContainText("20 kb"); // whole region
  const before = await range.textContent();

  await page.getByRole("button", { name: "Genome zoom in" }).click();
  await expect(range).toContainText("10 kb");
  const zoomed = await range.textContent();
  expect(zoomed).not.toBe(before);

  await page.getByRole("button", { name: "Genome pan right" }).click();
  await expect(range).not.toHaveText(zoomed ?? "");

  // Keyboard pan on the focused view.
  const frame = page.getByRole("group", { name: /Genome view of Chr7/ });
  const k0 = await range.textContent();
  await frame.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(range).not.toHaveText(k0 ?? "");
  await page.keyboard.press("+");
  await expect(range).toContainText("5.0 kb");

  // Drag pan.
  const d0 = await range.textContent();
  const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 150, box.y + 8, { steps: 5 });
  await page.mouse.up();
  await expect(range).not.toHaveText(d0 ?? "");

  // Pan the site out of view, then bring it back.
  await page.getByRole("button", { name: "Zoom to site" }).click();
  for (let i = 0; i < 6; i++) await page.getByRole("button", { name: "Genome pan right" }).click();
  await expect(page.getByTestId("site-marker")).toHaveCount(0);
  await expect(page.getByText("mPing site is off view")).toBeVisible();
  await page.getByRole("button", { name: "Zoom to site" }).click();
  await expect(range).toContainText("2.0 kb");
  const marker = page.getByTestId("site-marker");
  await expect(marker).toBeVisible();
  const x = Number(await marker.getAttribute("data-x"));
  const w = Number(await page.getByTestId("genome-svg").getAttribute("width"));
  expect(x).toBeGreaterThan(0.4 * w);
  expect(x).toBeLessThan(0.6 * w);

  // Hover tooltip on a gene part.
  await page.getByRole("button", { name: "Whole region" }).click();
  await page.locator(".gb-block").first().hover();
  await expect(page.getByTestId("genome-tooltip")).toContainText(/bp\)/);
});

test("keyboard: one tab stop for the plot, [ and ] step through gene parts, skip link", async ({ page }) => {
  await page.goto("/");
  await pickSite(page, MINUS);
  const frame = page.getByRole("group", { name: /Genome view of Chr5/ });
  await expect(frame).toBeVisible();
  // Gene parts are not tab stops.
  for (const el of await page.locator("[data-part]").all()) await expect(el).toHaveAttribute("tabindex", "-1");
  await frame.focus();
  await page.keyboard.press("]");
  const inPart = () => page.evaluate(() => document.activeElement?.hasAttribute("data-part") ?? false);
  await expect.poll(inPart).toBe(true);
  const tip = page.getByTestId("genome-tooltip");
  await expect(tip).toBeVisible();
  const first = await tip.textContent();
  await page.keyboard.press("]");
  await expect(tip).not.toHaveText(first ?? "");
  await page.keyboard.press("[");
  await expect(tip).toHaveText(first ?? "");
  await page.keyboard.press("Escape");
  await expect(frame).toBeFocused();
  // Tab leaves the plot in one step.
  await page.keyboard.press("Tab");
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-testid=genome-svg]") == null)).toBe(true);
  await expect(page.getByTestId("genome-browser")).toContainText("[ and ]");
  // Skip link jumps over the browser to the answer.
  const skip = page.getByRole("link", { name: "Skip to your answer" });
  await skip.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#location-answer")).toBeFocused();
});

test("feature table toggle lists every gene part", async ({ page }) => {
  const { region } = expectedFor(PLUS.file);
  await page.goto("/");
  await pickSite(page, PLUS);
  const toggle = page.getByRole("button", { name: "Show feature table" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  const table = page.getByTestId("feature-table");
  await expect(table).toBeVisible();
  const n = region.genes
    .flatMap((g) => g.transcripts)
    .reduce((s, t) => s + (t.cds.length + t.fivePrimeUtr.length + t.threePrimeUtr.length > 0 ? t.cds.length + t.fivePrimeUtr.length + t.threePrimeUtr.length : t.exons.length) + t.introns.length, 0);
  await expect(table.locator("tbody tr")).toHaveCount(n);
  await expect(table).toContainText(region.genes[0]!.id);
  await page.getByRole("button", { name: "Hide feature table" }).click();
  await expect(table).toHaveCount(0);
});

test("a missing region file shows a friendly message and can be retried", async ({ page }) => {
  let fail = true;
  await page.route("**/data/regions/**", (r) => (fail ? r.fulfill({ status: 404, body: "not found" }) : r.continue()));
  await page.goto("/");
  await pickSite(page, PLUS);
  await expect(page.getByTestId("region-error")).toContainText("could not be loaded");
  await expect(page.getByRole("button", { name: "Submit my location answer" })).toHaveCount(0);
  fail = false;
  await page.getByTestId("region-error").getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("genome-browser")).toBeVisible();
  await expect(page.getByTestId("region-error")).toHaveCount(0);
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the genome view fits; no horizontal page scroll before and after the reveal", async ({ page }) => {
    const noPageScroll = () => page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth);
    await page.goto("/");
    await pickSite(page, MINUS);
    await expect(page.getByTestId("genome-browser")).toBeVisible();
    expect(await noPageScroll()).toBe(true);
    const svgW = Number(await page.getByTestId("genome-svg").getAttribute("width"));
    expect(svgW).toBeLessThanOrEqual(390);
    await page.getByRole("button", { name: "Zoom to site" }).click();
    await page.getByRole("button", { name: "Show feature table" }).click();
    expect(await noPageScroll()).toBe(true);
    await answer(page, "Where is the site?", "intron", expectedFor(MINUS.file).app.geneId!);
    await page.getByLabel("How did you decide?").fill(JUSTIFICATION);
    await page.getByRole("button", { name: "Submit my location answer" }).click();
    await expect(page.getByTestId("app-location")).toBeVisible();
    expect(await noPageScroll()).toBe(true);
  });
});
