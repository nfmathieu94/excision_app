import { expect, test } from "@playwright/test";
import { openDemo, tracePixels } from "./helpers";

// Runs in the "subpath" project: the site built and served under /excision_app/ as on GitHub Pages.
test("works when served under /excision_app/", async ({ page }) => {
  await page.goto("./");
  expect(new URL(page.url()).pathname).toBe("/excision_app/");
  await openDemo(page, "demo-2");
  await expect.poll(() => tracePixels(page.getByTestId("chromatogram"))).toBeGreaterThan(2000);
  await expect(page.getByTestId("alignment")).toBeVisible();
  await expect(page.getByTestId("site-summary")).toContainText("Chr1:39904180-39904182");
  await page.getByRole("radiogroup", { name: "Your call" }).getByLabel("Deletion footprint").check();
  await page.getByLabel("Explain your reasoning").fill("Fourteen bases are missing across the site.");
  await page.getByRole("button", { name: "Submit my interpretation" }).click();
  await expect(page.getByTestId("automatic-call")).toHaveAttribute("data-call", "deletion_footprint");
  await page.getByRole("button", { name: "Finish this site" }).click();
  // The region file is fetched under the sub-path too.
  await expect(page.getByTestId("genome-browser")).toBeVisible();
  await expect(page.getByTestId("site-marker")).toBeVisible();
  await expect(page.getByTestId("region-error")).toHaveCount(0);
  // The report reads the data manifest under the sub-path too.
  await page.getByTestId("report-button-step7").click();
  await expect(page.getByTestId("report-view")).toContainText("v1 · MSU7");
});
