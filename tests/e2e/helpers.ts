import type { Locator, Page } from "@playwright/test";
import { TOKENS, type Mode, type ThemeId } from "../../src/core/theme";

export const hexRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** The four trace colours of a theme × mode (default: Lab Notebook light, what a fresh light-mode browser shows). */
export const traceRgb = (theme: ThemeId = "notebook", mode: Mode = "light") => {
  const t = TOKENS[theme][mode];
  return [t.baseA, t.baseC, t.baseG, t.baseT].map(hexRgb);
};
export const TRACE_RGB = traceRgb();

/** Pixels close to one of the four trace colours (ignores white, grey shading, grey quality bars, purple handles). */
export function tracePixels(canvas: Locator, colours: number[][] = TRACE_RGB): Promise<number> {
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

export const FIXTURE = "tests/fixtures/abif/B_206_F_B07_061.ab1";
export const FILE_INPUT = "Open your sequencing file (.ab1)";

/** Click an example's "Try an example" button by demo id (demo-N → "example N,"). */
export async function openDemo(page: Page, id: string) {
  const n = id.replace("demo-", "");
  await page.getByRole("button", { name: new RegExp(`^Try an example: example ${n},`) }).click();
}
