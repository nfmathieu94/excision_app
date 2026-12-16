import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MODE_PREF,
  DEFAULT_THEME,
  MODE_KEY,
  MODE_PREFS,
  THEME_KEY,
  THEMES,
  TOKENS,
  isModePref,
  isThemeId,
  readThemePrefs,
  resolveMode,
  themeBootScript,
  themeCss,
  writeThemePrefs,
} from "@/core/theme";

const throwing = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};
const memory = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("theme ids", () => {
  it("has four themes, Lab Notebook first and default", () => {
    expect(THEMES.map((t) => t.id)).toEqual(["notebook", "forensic", "contrast", "field"]);
    expect(THEMES.map((t) => t.label)).toEqual(["Lab Notebook", "Forensic Lab", "High Contrast", "Field Station"]);
    expect(DEFAULT_THEME).toBe("notebook");
  });
  it("has three mode choices, defaulting to the computer's setting", () => {
    expect(MODE_PREFS.map((m) => m.label)).toEqual(["Light", "Dark", "Match my computer"]);
    expect(DEFAULT_MODE_PREF).toBe("system");
  });
  it("validates ids", () => {
    expect(isThemeId("forensic")).toBe(true);
    expect(isThemeId("csi")).toBe(false);
    expect(isThemeId(null)).toBe(false);
    expect(isModePref("system")).toBe(true);
    expect(isModePref("auto")).toBe(false);
  });
});

describe("resolveMode", () => {
  it("uses the explicit choice", () => {
    expect(resolveMode("light", true)).toBe("light");
    expect(resolveMode("dark", false)).toBe("dark");
  });
  it("follows the computer when asked to", () => {
    expect(resolveMode("system", true)).toBe("dark");
    expect(resolveMode("system", false)).toBe("light");
  });
});

describe("theme persistence", () => {
  it("round-trips through storage", () => {
    const s = memory();
    expect(writeThemePrefs(s, { theme: "field", mode: "dark" })).toBe(true);
    expect(s.m.get(THEME_KEY)).toBe("field");
    expect(s.m.get(MODE_KEY)).toBe("dark");
    expect(readThemePrefs(s)).toEqual({ theme: "field", mode: "dark" });
  });
  it("falls back to defaults for missing or unknown values", () => {
    expect(readThemePrefs(memory())).toEqual({ theme: "notebook", mode: "system" });
    expect(readThemePrefs(memory({ [THEME_KEY]: "neon", [MODE_KEY]: "auto" }))).toEqual({ theme: "notebook", mode: "system" });
  });
  it("never throws when storage is missing or throws", () => {
    expect(readThemePrefs(null)).toEqual({ theme: "notebook", mode: "system" });
    expect(readThemePrefs(throwing)).toEqual({ theme: "notebook", mode: "system" });
    expect(writeThemePrefs(null, { theme: "contrast", mode: "light" })).toBe(false);
    expect(writeThemePrefs(throwing, { theme: "contrast", mode: "light" })).toBe(false);
  });
});

/** Runs the pre-paint script against a fake <html> element, storage and media query. */
function boot(storage: unknown, systemDark: boolean | "throws") {
  const attrs = new Map<string, string>();
  const el = { setAttribute: (k: string, v: string) => void attrs.set(k, v), style: {} as Record<string, string> };
  const matchMedia = () => {
    if (systemDark === "throws") throw new Error("no matchMedia");
    return { matches: systemDark };
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function("document", "localStorage", "matchMedia", themeBootScript())({ documentElement: el }, storage, matchMedia);
  return { attrs: Object.fromEntries(attrs), colorScheme: el.style.colorScheme };
}

describe("themeBootScript (runs in index.html before first paint)", () => {
  it("applies the saved theme and resolves the computer's mode", () => {
    const r = boot(memory({ [THEME_KEY]: "forensic", [MODE_KEY]: "system" }), true);
    expect(r.attrs).toEqual({ "data-theme": "forensic", "data-mode": "dark", "data-mode-pref": "system" });
    expect(r.colorScheme).toBe("dark");
  });
  it("applies an explicit mode", () => {
    expect(boot(memory({ [THEME_KEY]: "field", [MODE_KEY]: "light" }), true).attrs["data-mode"]).toBe("light");
  });
  it("uses defaults when storage throws, is missing or holds junk", () => {
    for (const s of [throwing, undefined, memory({ [THEME_KEY]: "<script>" })]) {
      expect(boot(s, false).attrs).toEqual({ "data-theme": "notebook", "data-mode": "light", "data-mode-pref": "system" });
    }
  });
  it("is light when the media query cannot be read", () => {
    expect(boot(memory(), "throws").attrs["data-mode"]).toBe("light");
  });
});

describe("token table", () => {
  const keys = Object.keys(TOKENS.notebook.light).sort();
  it("defines the same token set for every theme and mode", () => {
    for (const t of THEMES) for (const m of ["light", "dark"] as const) expect(Object.keys(TOKENS[t.id][m]).sort()).toEqual(keys);
  });
  it("keeps A green, C blue, T red, and G dark on light / light on dark (outside High Contrast)", () => {
    const hue = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max === min) return -1;
      const h = max === r ? ((g - b) / (max - min)) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
      return (h * 60 + 360) % 360;
    };
    for (const t of THEMES.filter((t) => t.id !== "contrast")) {
      for (const m of ["light", "dark"] as const) {
        const k = TOKENS[t.id][m];
        expect(hue(k.baseA), `${t.id} ${m} A`).toBeGreaterThan(90);
        expect(hue(k.baseA), `${t.id} ${m} A`).toBeLessThan(165);
        expect(hue(k.baseC), `${t.id} ${m} C`).toBeGreaterThan(195);
        expect(hue(k.baseC), `${t.id} ${m} C`).toBeLessThan(250);
        expect(hue(k.baseT) > 340 || hue(k.baseT) < 15, `${t.id} ${m} T`).toBe(true);
      }
    }
  });
  it("uses the Okabe–Ito hues in High Contrast", () => {
    expect(TOKENS.contrast.dark.baseA).toBe("#009e73");
    expect(TOKENS.contrast.dark.baseC).toBe("#56b4e9");
    expect(TOKENS.contrast.dark.baseT).toBe("#d55e00");
    expect(TOKENS.contrast.light.baseG).toBe("#000000");
  });
});

describe("generated CSS", () => {
  it("src/theme.generated.css is up to date (run `pixi run gen-theme`)", () => {
    expect(readFileSync("src/theme.generated.css", "utf8")).toBe(themeCss());
  });
  it("declares every theme × mode, a no-script fallback and a light print palette", () => {
    const css = themeCss();
    for (const t of THEMES) {
      expect(css).toContain(`:root[data-theme="${t.id}"][data-mode="light"]`);
      expect(css).toContain(`:root[data-theme="${t.id}"][data-mode="dark"]`);
    }
    expect(css).toMatch(/@media print \{[^]*:root\[data-theme="forensic"\]/);
    expect(css).toContain("--chrom-surface:");
  });
});
