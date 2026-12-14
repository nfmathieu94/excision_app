import { expect, test } from "@playwright/test";

const FIXTURE = "tests/fixtures/abif/B_206_F_B07_061.ab1";

test("opening an AB1 file draws a chromatogram", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Open a Sanger trace (.ab1)").setInputFiles(FIXTURE);

  await expect(page.getByTestId("sample-name")).toHaveText(/B_206_F/);
  await expect(page.getByText("371 bases")).toBeVisible();
  const canvas = page.getByTestId("chromatogram");
  await expect(canvas).toBeVisible();

  // Non-blank: count pixels that are neither white nor transparent.
  await expect
    .poll(() =>
      canvas.evaluate((el) => {
        const c = el as HTMLCanvasElement;
        const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
        let ink = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3]! > 0 && (d[i]! < 240 || d[i + 1]! < 240 || d[i + 2]! < 240)) ink++;
        }
        return ink;
      }),
    )
    .toBeGreaterThan(1000);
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
