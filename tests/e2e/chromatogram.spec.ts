import { expect, type Locator, test } from "@playwright/test";
import { BASE_COLORS } from "../../src/core/chromatogram";

const FIXTURE = "tests/fixtures/abif/B_206_F_B07_061.ab1";
const TRACE_RGB = Object.values(BASE_COLORS).map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));

/** Pixels close to one of the four trace colours (ignores white, grey shading, grey quality bars, purple handles). */
function tracePixels(canvas: Locator, colours: number[][]): Promise<number> {
  return canvas.evaluate((el, cols) => {
    const c = el as HTMLCanvasElement;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let hits = 0;
    for (let i = 0; i < d.length; i += 4) {
      for (const [r, g, b] of cols) {
        if (Math.abs(d[i]! - r!) + Math.abs(d[i + 1]! - g!) + Math.abs(d[i + 2]! - b!) < 60) {
          hits++;
          break;
        }
      }
    }
    return hits;
  }, colours);
}

test("opening an AB1 file draws a chromatogram that survives zooming", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Open a Sanger trace (.ab1)").setInputFiles(FIXTURE);

  await expect(page.getByTestId("sample-name")).toHaveText(/B_206_F/);
  await expect(page.getByText("371 bases")).toBeVisible();
  const canvas = page.getByTestId("chromatogram");
  await expect(canvas).toBeVisible();
  await expect.poll(() => tracePixels(canvas, TRACE_RGB)).toBeGreaterThan(2000);
  // Default view is zoomed in far enough to read letters.
  await expect(page.getByText("Zoom in to read the bases.")).toBeHidden();

  for (const name of ["Zoom in", "Zoom out", "Zoom out", "Zoom out"]) {
    await page.getByRole("button", { name }).click();
    await expect.poll(() => tracePixels(canvas, TRACE_RGB), { message: `after ${name}` }).toBeGreaterThan(2000);
  }
});

test("trim can be changed with buttons", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Open a Sanger trace (.ab1)").setInputFiles(FIXTURE);
  const startGroup = page.getByRole("group", { name: "Trim start" });
  const before = await startGroup.textContent();
  await page.getByRole("button", { name: "Move trim start one base right" }).click();
  await expect(startGroup).not.toHaveText(before ?? "");
});

test("a non-AB1 file shows a plain error", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Open a Sanger trace (.ab1)").setInputFiles({
    name: "notes.ab1",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("this is not a trace file"),
  });
  await expect(page.getByRole("alert")).toContainText("could not be opened");
});
