import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { parseReport } from "../../src/core/report";
import { openDemo } from "./helpers";

// Step-4 multiple alignment (MUSCLE via self-hosted Aioli). Runs in both projects: the site at / ("chromium") and
// under /excision_app/ ("subpath"). Every request to biowasm.com fails the test. Set MSA_SHOTS_DIR to save
// screenshots of the panel.
const SHOTS = process.env.MSA_SHOTS_DIR;
const F = "read1_F_demo-5-B_151-Chr5_15210313-15210315-F";
const R = "read2_R_demo-6-B_151-Chr5_15210313-15210315-R";

/** Abort and record any request to biowasm.com (the WASM must come from this site). */
async function forbidBiowasm(page: Page): Promise<string[]> {
  const hits: string[] = [];
  await page.route(/^https?:\/\/([^/]*\.)?biowasm\.com\//, (route) => {
    hits.push(route.request().url());
    return route.abort();
  });
  page.on("request", (r) => {
    if (/^https?:\/\/([^/]*\.)?biowasm\.com\//.test(r.url()) && !hits.includes(r.url())) hits.push(r.url());
  });
  return hits;
}

async function msaDone(page: Page) {
  await expect(page.getByTestId("msa")).toHaveAttribute("data-status", "done", { timeout: 45_000 });
}

const projectName = () => test.info().project.name;

test("two reads of one site (demo-5 F, demo-6 R) → MUSCLE rows, TSD highlighted, self-hosted WASM, report excerpt", async ({ page }) => {
  test.slow();
  const hits = await forbidBiowasm(page);
  const wasm: string[] = [];
  page.on("request", (r) => r.url().includes("/wasm/biowasm/") && wasm.push(new URL(r.url()).pathname));
  await page.goto("./");

  await openDemo(page, "demo-5");
  await expect(page.getByTestId("alignment")).toBeVisible();
  await msaDone(page);
  await expect(page.getByTestId("msa-row")).toHaveCount(4); // empty + 2 inserted (±) + 1 read
  await openDemo(page, "demo-6");
  await expect(page.getByTestId("msa").getByTestId("msa-row").filter({ hasText: "Read 2 (R)" })).toHaveCount(1, { timeout: 45_000 });
  await msaDone(page);

  const rows = page.getByTestId("msa-row");
  expect(await rows.count()).toBeGreaterThanOrEqual(4);
  const names = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-name")));
  expect(names).toEqual(["expected_empty", "expected_mPing_plus", "expected_mPing_minus", F, R]);
  // TSD: at least the 3 columns of the empty site's copy, highlighted on the expected rows.
  expect(await page.locator("[data-testid=msa] .msa-col[data-tsd]").count()).toBeGreaterThanOrEqual(3);
  expect(await page.locator("[data-testid=msa] .msa-cell[data-tsd]").count()).toBeGreaterThanOrEqual(6);
  // The box opens with the TSD in view.
  const tsdInBox = await page.locator("[data-testid=msa] .aln-scroll").evaluate((el) => {
    const c = el.querySelector(".msa-col[data-tsd]")!.getBoundingClientRect(), b = el.getBoundingClientRect();
    return c.left >= b.left && c.right <= b.right;
  });
  expect(tsdInBox).toBe(true);
  await expect(page.getByTestId("msa-note")).toContainText("MUSCLE weighs all the sequences together");
  // Licence footnote: MUSCLE is GPL-3.0, served from this site; the link works under the base path too.
  const licence = page.getByTestId("msa-licence");
  await expect(licence).toContainText("MUSCLE 5.2 (GPL-3.0, self-hosted)");
  const href = await licence.getByRole("link", { name: "licence" }).getAttribute("href");
  const licenceUrl = new URL(href!, page.url());
  expect(licenceUrl.pathname).toBe(`${projectName() === "subpath" ? "/excision_app/" : "/"}wasm/biowasm/LICENSES.md`);
  const res = await page.request.get(licenceUrl.href);
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain("GPL-3.0");

  // WASM came from this site, under the base path.
  const base = projectName() === "subpath" ? "/excision_app/" : "/";
  expect(wasm).toContain(`${base}wasm/biowasm/muscle/5.1.0/muscle.wasm`);
  expect(wasm).toContain(`${base}wasm/biowasm/base/1.0.0/base.wasm`);

  if (SHOTS && projectName() === "chromium") {
    await page.getByTestId("msa").screenshot({ path: `${SHOTS}/msa-panel.png` });
    await page.getByRole("button", { name: "Show all mPing bases" }).click();
    await page.getByTestId("msa").screenshot({ path: `${SHOTS}/msa-panel-mping-expanded.png` });
    await page.getByRole("button", { name: "Fold the mPing bases" }).click();
  }

  // Finish the reverse read and open the report: the excerpt is in the page and in the JSON.
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel("Insertion footprint").check();
  await page.getByLabel("Explain your reasoning").fill("Both reads show one extra T next to the TSD.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await page.getByRole("button", { name: "Finish this site" }).click();
  await page.getByTestId("report-button-step6").click();
  const excerpt = page.getByTestId("report-msa");
  await expect(excerpt).toContainText("MUSCLE multiple alignment, TSD ± 30 columns");
  await expect(excerpt).toContainText("read1_F = demo-5-B_151-Chr5_15210313-15210315-F.ab1");
  await expect(excerpt).toContainText("read2_R = demo-6-B_151-Chr5_15210313-15210315-R.ab1");
  await expect(page.getByTestId("report-msa-figure")).toContainText("biowasm muscle/5.1.0");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON" }).click();
  const parsed = parseReport(readFileSync((await (await download).path())!, "utf8"));
  expect(parsed.ok).toBe(true);
  if (parsed.ok) {
    expect(parsed.report.version).toBe(1);
    expect(parsed.report.msa).toMatchObject({ tool: "MUSCLE", package: "biowasm muscle/5.1.0", sequences: ["expected_empty", "expected_mPing_plus", "expected_mPing_minus", F, R] });
  }
  if (SHOTS && projectName() === "chromium") await page.getByTestId("report-msa-figure").screenshot({ path: `${SHOTS}/msa-report.png` });

  expect(hits).toEqual([]);
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the multiple alignment scrolls inside its box, not the page", async ({ page }) => {
    const hits = await forbidBiowasm(page);
    await page.goto("./");
    await openDemo(page, "demo-6");
    await msaDone(page);
    const box = page.locator("[data-testid=msa] .aln-scroll");
    expect(await box.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth)).toBe(true);
    if (SHOTS && projectName() === "chromium") await page.getByTestId("msa").screenshot({ path: `${SHOTS}/msa-phone.png` });
    expect(hits).toEqual([]);
  });
});

test("a read revealed before a reload rejoins the alignment when reopened (frozen evidence), with no 'reopen' prompt", async ({ page }) => {
  test.slow();
  const hits = await forbidBiowasm(page);
  await page.goto("./");
  await openDemo(page, "demo-5");
  await msaDone(page);
  await openDemo(page, "demo-6");
  await expect(page.getByTestId("msa-row")).toHaveCount(5, { timeout: 45_000 });
  await msaDone(page);
  // Reveal demo-6, then change its trim afterwards (the pairwise view follows; the MSA keeps the frozen evidence).
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel("Insertion footprint").check();
  await page.getByLabel("Explain your reasoning").fill("One extra T next to the TSD.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await page.getByRole("button", { name: "Finish this site" }).click();
  await page.getByRole("button", { name: "Move trim start one base right" }).click();
  await msaDone(page);
  const before = await page.getByTestId("msa-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-name")));
  expect(before).toHaveLength(5);

  await page.reload();
  await openDemo(page, "demo-6");
  await expect(page.getByTestId("complete")).toBeVisible();
  await msaDone(page);
  // demo-5 (saved, not reopened) is the only read not in the alignment; demo-6 keeps its saved read number.
  await expect(page.getByTestId("msa-not-open")).toContainText("1 read saved");
  const names = await page.getByTestId("msa-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-name")));
  expect(names).toEqual(["expected_empty", "expected_mPing_plus", "expected_mPing_minus", R]);
  await openDemo(page, "demo-5");
  await expect(page.getByTestId("msa-row")).toHaveCount(5, { timeout: 45_000 });
  await msaDone(page);
  await expect(page.getByTestId("msa-not-open")).toHaveCount(0);
  expect(await page.getByTestId("msa-row").evaluateAll((els) => els.map((e) => e.getAttribute("data-name")))).toEqual(before);
  expect(hits).toEqual([]);
});
