// Screenshots of every theme × mode: steps 3-4 with demo-2 loaded, and the step-6 reveal.
// Usage: start a preview (pnpm build && pnpm preview --port 4182), then
//   pnpm exec tsx scripts/theme-screenshots.ts <outdir> [baseURL]
import { mkdirSync } from "node:fs";
import { chromium, type Page } from "@playwright/test";
import { MODE_KEY, THEME_KEY, THEMES } from "../src/core/theme";

const OUT = process.argv[2];
const BASE = process.argv[3] ?? "http://localhost:4182/";
if (!OUT) {
  console.error("usage: tsx scripts/theme-screenshots.ts <outdir> [baseURL]");
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

/** Page-relative box (boundingBox is viewport-relative; full-page clips are page-relative). */
async function pageBox(page: Page, selector: string) {
  return page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { y: r.top + window.scrollY, height: r.height };
  });
}

async function toReveal(page: Page) {
  await page.getByRole("button", { name: /^Try an example: example 2,/ }).click();
  await page.getByTestId("alignment").waitFor();
  await page.getByTestId("chromatogram").scrollIntoViewIfNeeded();
}

const browser = await chromium.launch();
for (const t of THEMES) {
  for (const mode of ["light", "dark"] as const) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
    await ctx.addInitScript(([tk, mk, theme, m]) => {
      localStorage.setItem(tk!, theme!);
      localStorage.setItem(mk!, m!);
    }, [THEME_KEY, MODE_KEY, t.id, mode]);
    const page = await ctx.newPage();
    await page.goto(BASE);
    await toReveal(page);
    await page.waitForTimeout(400);
    const a = await pageBox(page, "section[aria-labelledby=step-3-title]");
    const b = await pageBox(page, "section[aria-labelledby=step-4-title]");
    await page.screenshot({
      path: `${OUT}/theme-${t.id}-${mode}-steps34.png`,
      fullPage: true,
      clip: { x: 0, y: a.y - 24, width: 1280, height: Math.min(b.y + b.height - a.y + 48, 3600) },
    });
    await page.getByRole("radiogroup", { name: "Your call" }).getByRole("radio").first().check();
    await page.getByLabel("Explain your reasoning").fill("The read continues across the site with no gaps.");
    await page.getByRole("button", { name: "Submit my interpretation" }).click();
    await page.getByTestId("automatic-call").waitFor();
    await page.waitForTimeout(400);
    const c = await pageBox(page, "section[aria-labelledby=step-6-title]");
    await page.screenshot({
      path: `${OUT}/theme-${t.id}-${mode}-reveal.png`,
      fullPage: true,
      clip: { x: 0, y: c.y - 24, width: 1280, height: Math.min(c.height + 48, 3200) },
    });
    if (process.env.HEADERS) await page.screenshot({ path: `${OUT}/header-${t.id}-${mode}.png`, fullPage: true, clip: { x: 0, y: 0, width: 1280, height: 330 } });
    console.log(`${t.id} ${mode} done`);
    await ctx.close();
  }
}
await browser.close();
