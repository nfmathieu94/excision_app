// WCAG contrast of theme tokens that carry text (measured from src/index.css, light and dark).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/index.css", "utf8");
function block(selector: string): string {
  const i = css.indexOf(`${selector} {`);
  if (i < 0) throw new Error(`no ${selector} block`);
  return css.slice(i, css.indexOf("}", i));
}
function token(selector: string, name: string): string {
  const m = new RegExp(`${name}:\\s*([^;]+);`).exec(block(selector));
  if (!m) throw new Error(`${name} missing in ${selector}`);
  return m[1]!.trim();
}

/** Relative luminance of an `oklch(L C h)` colour (sRGB gamut-clipped). */
function oklchLuminance(v: string): number {
  const m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(v);
  if (!m) throw new Error(`not a plain oklch colour: ${v}`);
  const [L, C, H] = [Number(m[1]), Number(m[2]), (Number(m[3]) * Math.PI) / 180];
  const a = C * Math.cos(H);
  const b = C * Math.sin(H);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mm = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (x: number) => Math.min(1, Math.max(0, x));
  const r = clip(4.0767416621 * l - 3.3077115913 * mm + 0.2309699292 * s);
  const g = clip(-1.2684380046 * l + 2.6097574011 * mm - 0.3413193965 * s);
  const bl = clip(-0.0041960863 * l - 0.7034186147 * mm + 1.707614701 * s);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}
const contrast = (x: string, y: string) => {
  const [a, b] = [oklchLuminance(x), oklchLuminance(y)].sort((p, q) => q - p);
  return (a! + 0.05) / (b! + 0.05);
};

describe("theme contrast", () => {
  it("luminance helper matches known colours", () => {
    expect(oklchLuminance("oklch(1 0 0)")).toBeCloseTo(1, 3);
    expect(oklchLuminance("oklch(0 0 0)")).toBeCloseTo(0, 6);
  });

  it.each([":root", ".dark"])("site flag text on the TSD amber is ≥ 4.5:1 (%s)", (theme) => {
    expect(contrast(token(theme, "--tsd-foreground"), token(theme, "--tsd"))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([":root", ".dark"])("alignment bases on the TSD highlight are ≥ 4.5:1 (%s)", (theme) => {
    expect(contrast(token(theme, "--foreground"), token(theme, "--tsd"))).toBeGreaterThanOrEqual(4.5);
  });
});
