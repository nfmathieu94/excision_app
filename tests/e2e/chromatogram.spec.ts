import { expect, test } from "@playwright/test";
import { FILE_INPUT, FIXTURE, tracePixels } from "./helpers";

test("opening an AB1 file draws a chromatogram that survives zooming", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel(FILE_INPUT).setInputFiles(FIXTURE);

  await expect(page.getByTestId("sample-name")).toHaveText(/B_206_F/);
  await expect(page.getByTestId("loaded-file")).toContainText("371 bases");
  const canvas = page.getByTestId("chromatogram");
  await expect(canvas).toBeVisible();
  await expect.poll(() => tracePixels(canvas)).toBeGreaterThan(2000);
  // Default view is zoomed in far enough to read letters.
  await expect(page.getByText("Zoom in to read the bases.")).toBeHidden();

  for (const name of ["Zoom in", "Zoom out", "Zoom out", "Zoom out"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect.poll(() => tracePixels(canvas), { message: `after ${name}` }).toBeGreaterThan(2000);
  }
});

test("trim can be changed with buttons", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel(FILE_INPUT).setInputFiles(FIXTURE);
  const startGroup = page.getByRole("group", { name: "Trim start" });
  const before = await startGroup.textContent();
  await page.getByRole("button", { name: "Move trim start one base right" }).click();
  await expect(startGroup).not.toHaveText(before ?? "");
});
