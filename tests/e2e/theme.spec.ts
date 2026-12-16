import { expect, type Page, test } from "@playwright/test";
import { MODE_KEY, THEME_KEY, THEMES, TOKENS, type Mode, type ThemeId } from "../../src/core/theme";
import { FILE_INPUT, FIXTURE, hexRgb, openDemo, tracePixels, traceRgb } from "./helpers";

const rgbString = (hex: string) => `rgb(${hexRgb(hex).join(", ")})`;
const attrs = (page: Page) =>
  page.evaluate(() => {
    const d = document.documentElement;
    return { theme: d.dataset.theme, mode: d.dataset.mode, pref: d.dataset.modePref };
  });
const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const preset = (page: Page, theme: ThemeId, mode: string) =>
  page.addInitScript(
    ([tk, mk, t, m]) => {
      // Only on the first load: later reloads must show what the page itself saved.
      if (sessionStorage.getItem("preset")) return;
      sessionStorage.setItem("preset", "1");
      localStorage.setItem(tk!, t!);
      localStorage.setItem(mk!, m!);
    },
    [THEME_KEY, MODE_KEY, theme, mode],
  );

async function choose(page: Page, theme: ThemeId, mode: "light" | "dark" | "system") {
  await page.getByLabel("Theme").selectOption(theme);
  const label = { light: "Light", dark: "Dark", system: "Match my computer" }[mode];
  await page.getByRole("radiogroup", { name: "Mode" }).getByRole("radio", { name: label, exact: true }).check();
}

/** The most common colour of the chromatogram's top pixel row (the canvas surface; letters start lower). */
const surfaceColour = (page: Page) =>
  page.getByTestId("chromatogram").evaluate((el) => {
    const c = el as HTMLCanvasElement;
    const d = c.getContext("2d")!.getImageData(0, 1, c.width, 1).data;
    const counts = new Map<string, number>();
    for (let i = 0; i < d.length; i += 4) {
      const k = `${d[i]},${d[i + 1]},${d[i + 2]}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0]![0].split(",").map(Number);
  });
const near = (a: number[], b: number[], tol = 4) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

test("defaults: Lab Notebook, matching the computer (light and dark)", async ({ page }) => {
  await page.goto("/");
  expect(await attrs(page)).toEqual({ theme: "notebook", mode: "light", pref: "system" });
  expect(await bodyBg(page)).toBe(rgbString(TOKENS.notebook.light.background));
  await page.emulateMedia({ colorScheme: "dark" });
  // "Match my computer" follows a live change of the system setting.
  await expect.poll(() => attrs(page)).toEqual({ theme: "notebook", mode: "dark", pref: "system" });
  await expect.poll(() => bodyBg(page)).toBe(rgbString(TOKENS.notebook.dark.background));
});

for (const t of THEMES) {
  for (const mode of ["light", "dark"] as const) {
    test(`switch to ${t.label} / ${mode}: attributes, colours, kept after a reload`, async ({ page }) => {
      await page.goto("/");
      await choose(page, t.id, mode);
      expect(await attrs(page)).toEqual({ theme: t.id, mode, pref: mode });
      await expect.poll(() => bodyBg(page)).toBe(rgbString(TOKENS[t.id][mode].background));
      await page.reload();
      expect(await attrs(page)).toEqual({ theme: t.id, mode, pref: mode });
      await expect(page.getByLabel("Theme")).toHaveValue(t.id);
      await expect(page.getByRole("radio", { name: mode === "light" ? "Light" : "Dark", exact: true })).toBeChecked();
    });
  }
}

test("no flash: the saved theme is on <html> and painted before the app's script runs", async ({ page }) => {
  await preset(page, "forensic", "dark");
  // Block the app bundle: whatever is styled now was done by the inline boot script and the stylesheet alone.
  await page.route(/\/assets\/index-[^/]*\.js$/, (r) => r.abort());
  await page.goto("/");
  expect(await page.locator("#root").innerHTML()).toBe("");
  expect(await attrs(page)).toEqual({ theme: "forensic", mode: "dark", pref: "dark" });
  expect(await bodyBg(page)).toBe(rgbString(TOKENS.forensic.dark.background));
});

test("the picker works from the keyboard", async ({ page }) => {
  await page.goto("/");
  const light = page.getByRole("radio", { name: "Light", exact: true });
  await light.focus();
  await page.keyboard.press("Space");
  await expect(light).toBeChecked();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Dark", exact: true })).toBeChecked();
  expect((await attrs(page)).mode).toBe("dark");
  await page.getByLabel("Theme").focus();
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await attrs(page)).theme).toBe("forensic");
});

test("works when browser storage throws: themes still switch, nothing crashes", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  expect(await attrs(page)).toEqual({ theme: "notebook", mode: "light", pref: "system" });
  await choose(page, "field", "dark");
  expect(await attrs(page)).toEqual({ theme: "field", mode: "dark", pref: "dark" });
  expect(errors).toEqual([]);
});

test("the chromatogram canvas redraws with the theme's surface and base colours", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel(FILE_INPUT).setInputFiles(FIXTURE);
  const canvas = page.getByTestId("chromatogram");
  await expect.poll(() => tracePixels(canvas)).toBeGreaterThan(2000);
  expect(near(await surfaceColour(page), hexRgb(TOKENS.notebook.light.chromSurface))).toBe(true);
  const combos: [ThemeId, Mode][] = [["forensic", "dark"], ["field", "light"], ["contrast", "dark"], ["notebook", "dark"]];
  for (const [theme, mode] of combos) {
    await choose(page, theme, mode);
    await expect(canvas).toHaveAttribute("data-theme-drawn", `${theme}-${mode}`);
    await expect.poll(() => surfaceColour(page), { message: `${theme} ${mode} surface` }).toEqual(hexRgb(TOKENS[theme][mode].chromSurface));
    await expect.poll(() => tracePixels(canvas, traceRgb(theme, mode)), { message: `${theme} ${mode} traces` }).toBeGreaterThan(2000);
  }
});

test("High Contrast: the peak-colour legend shows the Okabe–Ito colours", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel(FILE_INPUT).setInputFiles(FIXTURE);
  for (const mode of ["light", "dark"] as const) {
    await choose(page, "contrast", mode);
    const k = TOKENS.contrast[mode];
    for (const [b, hex] of [["A", k.baseA], ["C", k.baseC], ["G", k.baseG], ["T", k.baseT]] as const) {
      await expect(page.getByTestId(`legend-${b}`)).toHaveCSS("color", rgbString(hex));
    }
  }
  expect(TOKENS.contrast.dark.baseA).toBe("#009e73"); // Okabe–Ito bluish green
});

test("printing uses the current theme's light palette on white paper", async ({ page }) => {
  await preset(page, "forensic", "dark");
  await page.goto("/");
  await page.emulateMedia({ media: "print" });
  expect(await bodyBg(page)).toBe("rgb(255, 255, 255)");
  const k = TOKENS.forensic.light;
  const vars = await page.evaluate(() => {
    const s = getComputedStyle(document.documentElement);
    return { fg: s.getPropertyValue("--foreground").trim(), tsd: s.getPropertyValue("--tsd").trim(), card: s.getPropertyValue("--card").trim() };
  });
  expect(vars).toEqual({ fg: k.foreground, tsd: k.tsd, card: k.card });
  await expect(page.locator("body")).toHaveCSS("color", rgbString(k.foreground));
  // No glow in print: the step heading's text shadow is gone, and the picker is hidden.
  await expect(page.locator("h1")).toHaveCSS("text-shadow", "none");
  await expect(page.getByTestId("theme-picker")).toBeHidden();
});

const scanAnimation = (page: Page) =>
  page.evaluate(() => {
    const shell = document.querySelector(".app-shell")!;
    shell.setAttribute("data-analysing", "true");
    return getComputedStyle(shell, "::after").animationName;
  });

test("Forensic Lab: the scan sweep animates while analysing, but not in print", async ({ page }) => {
  await preset(page, "forensic", "dark");
  await page.goto("/");
  expect(await scanAnimation(page)).toBe("scan-sweep");
  await page.emulateMedia({ media: "print" });
  expect(await scanAnimation(page)).toBe("none");
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  test("Forensic Lab: no scan sweep or blinking when the computer asks for reduced motion", async ({ page }) => {
    await preset(page, "forensic", "dark");
    await page.goto("/");
    expect(await scanAnimation(page)).toBe("none");
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".eyebrow")!, "::before").animationName)).toBe("none");
  });
});

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  for (const t of THEMES) {
    test(`${t.label}: no horizontal page scroll with an example open`, async ({ page }) => {
      await preset(page, t.id, "dark");
      await page.goto("/");
      const noPageScroll = () => page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth);
      expect(await noPageScroll()).toBe(true);
      await openDemo(page, "demo-2");
      await expect(page.getByTestId("alignment")).toBeVisible();
      expect(await noPageScroll()).toBe(true);
    });
  }
});
