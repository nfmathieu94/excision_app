// Themes and light/dark mode: ids, the saved preference, the pre-paint boot script, and the token table that is the
// single source of truth for every colour and font. `themeCss()` turns the table into src/theme.generated.css
// (regenerate with `pixi run gen-theme`; a unit test fails when the file is stale). The contrast test reads the
// table directly, and the chromatogram canvas draws from it, so the page, the canvas and the tests cannot drift.
// Pure: no DOM, no React. Every storage access is wrapped in try/catch (storage may be blocked or full).

export const THEMES = [
  { id: "notebook", label: "Lab Notebook" },
  { id: "forensic", label: "Forensic Lab" },
  { id: "contrast", label: "High Contrast" },
  { id: "field", label: "Field Station" },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];

export const MODE_PREFS = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "system", label: "Match my computer" },
] as const;
export type ModePref = (typeof MODE_PREFS)[number]["id"];
/** The mode actually shown. */
export type Mode = "light" | "dark";

export const DEFAULT_THEME: ThemeId = "notebook";
export const DEFAULT_MODE_PREF: ModePref = "system";
export const THEME_KEY = "mping-excision-explorer:theme";
export const MODE_KEY = "mping-excision-explorer:mode";

export interface ThemePrefs {
  theme: ThemeId;
  mode: ModePref;
}

export const isThemeId = (v: unknown): v is ThemeId => THEMES.some((t) => t.id === v);
export const isModePref = (v: unknown): v is ModePref => MODE_PREFS.some((m) => m.id === v);

export const resolveMode = (pref: ModePref, systemPrefersDark: boolean): Mode =>
  pref === "system" ? (systemPrefersDark ? "dark" : "light") : pref;

/** The saved choice, or the defaults (never throws). */
export function readThemePrefs(storage: { getItem(k: string): string | null } | null | undefined): ThemePrefs {
  const out: ThemePrefs = { theme: DEFAULT_THEME, mode: DEFAULT_MODE_PREF };
  if (!storage) return out;
  try {
    const t = storage.getItem(THEME_KEY);
    if (isThemeId(t)) out.theme = t;
  } catch {
    // Storage blocked: defaults.
  }
  try {
    const m = storage.getItem(MODE_KEY);
    if (isModePref(m)) out.mode = m;
  } catch {
    // Storage blocked: defaults.
  }
  return out;
}

/** Saves the choice; false when it could not be saved (the choice still applies for this visit). */
export function writeThemePrefs(storage: { setItem(k: string, v: string): void } | null | undefined, p: ThemePrefs): boolean {
  if (!storage) return false;
  try {
    storage.setItem(THEME_KEY, p.theme);
    storage.setItem(MODE_KEY, p.mode);
    return true;
  } catch {
    return false;
  }
}

/** Attributes set on <html>: the theme, the mode shown, and the saved mode choice. */
export const HTML_ATTRS = { theme: "data-theme", mode: "data-mode", modePref: "data-mode-pref" } as const;

/**
 * Inline script for index.html's <head>: applies the saved theme and mode before the first paint (no flash of the
 * wrong theme). Same rules as readThemePrefs + resolveMode, written as plain ES5 so it runs before any module.
 * Uses the globals `document`, `localStorage` and `matchMedia`.
 */
export function themeBootScript(): string {
  const themes = JSON.stringify(THEMES.map((t) => t.id));
  const modes = JSON.stringify(MODE_PREFS.map((m) => m.id));
  return [
    "(function(){",
    `var t=${JSON.stringify(DEFAULT_THEME)},m=${JSON.stringify(DEFAULT_MODE_PREF)},dark=false,s,v;`,
    `try{s=localStorage;v=s.getItem(${JSON.stringify(THEME_KEY)});if(${themes}.indexOf(v)>=0)t=v;`,
    `v=s.getItem(${JSON.stringify(MODE_KEY)});if(${modes}.indexOf(v)>=0)m=v}catch(e){}`,
    `if(m==="system"){try{dark=!!matchMedia("(prefers-color-scheme: dark)").matches}catch(e){}}else dark=m==="dark";`,
    "var d=document.documentElement;",
    `d.setAttribute(${JSON.stringify(HTML_ATTRS.theme)},t);`,
    `d.setAttribute(${JSON.stringify(HTML_ATTRS.mode)},dark?"dark":"light");`,
    `d.setAttribute(${JSON.stringify(HTML_ATTRS.modePref)},m);`,
    'd.style.colorScheme=dark?"dark":"light";',
    "})();",
  ].join("");
}

// ---- Tokens ------------------------------------------------------------------------------------------------------

/**
 * Every theme × mode defines exactly these tokens. Colours that carry text or graphics are opaque `#rrggbb` (the
 * contrast test checks them); washes (border on dark, grid, shading) may be any CSS colour. Each becomes a CSS
 * custom property: camelCase → kebab-case (`chromSurface` → `--chrom-surface`).
 */
export interface ThemeTokens {
  // shadcn surfaces and text
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  popover: string;
  popoverForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  border: string;
  input: string;
  ring: string;
  // the mPing site (target site duplication) is always amber/yellow: the page text says "yellow band", "amber line"
  tsd: string;
  tsdForeground: string;
  tsdEdge: string;
  // alignment differences
  mismatch: string;
  ins: string;
  del: string;
  element: string;
  // page details
  gridLine: string;
  num: string;
  warn: string;
  ok: string;
  bad: string;
  marginRule: string;
  glow: string;
  shadow: string;
  // bases: A green, C blue, G black (light) / light grey (dark), T red; Okabe–Ito in High Contrast
  baseA: string;
  baseC: string;
  baseG: string;
  baseT: string;
  // chromatogram canvas (the page text says "purple handles", "grey bars", "yellow band")
  chromSurface: string;
  chromQual: string;
  chromHandle: string;
  chromSite: string;
  chromTrim: string;
  chromMuted: string;
  // type and shape
  ffSans: string;
  ffDisplay: string;
  ffMono: string;
  radius: string;
}

const FONT = {
  geist: "'Geist Variable', ui-sans-serif, system-ui, sans-serif",
  fraunces: "'Fraunces Variable', 'Iowan Old Style', Georgia, serif",
  jetbrains: "'JetBrains Mono Variable', ui-monospace, monospace",
  oxanium: "'Oxanium Variable', 'Geist Variable', ui-sans-serif, sans-serif",
  atkinson: "'Atkinson Hyperlegible Next Variable', 'Geist Variable', ui-sans-serif, system-ui, sans-serif",
  atkinsonMono: "'Atkinson Hyperlegible Mono Variable', 'JetBrains Mono Variable', ui-monospace, monospace",
  alegreya: "'Alegreya Variable', 'Iowan Old Style', Georgia, serif",
};

/** Lab Notebook: the original look. Paper grid, Fraunces, rice green, amber site. */
const notebook: Record<Mode, ThemeTokens> = {
  light: {
    background: "#f9f5ed", foreground: "#171d26", card: "#fffdf8", cardForeground: "#171d26",
    popover: "#fffdf8", popoverForeground: "#171d26", primary: "#1b6c3a", primaryForeground: "#fdfaf3",
    secondary: "#e4efe2", secondaryForeground: "#14301c", muted: "#f1ece3", mutedForeground: "#545b66",
    accent: "#f9ebbe", accentForeground: "#3e290f", destructive: "#c42524", border: "#dad4c6", input: "#d4cdbf",
    ring: "#3f8456",
    tsd: "#fddc5b", tsdForeground: "#3e290f", tsdEdge: "#b97f00",
    mismatch: "#ffbab3", ins: "#a5d7ff", del: "#f0bfea", element: "#006363",
    gridLine: "rgb(104 133 148 / 0.09)", num: "#1b6c3a", warn: "#a14a06", ok: "#047857", bad: "#b91c1c",
    marginRule: "rgb(214 110 110 / 0.55)", glow: "transparent", shadow: "rgb(23 29 38 / 0.08)",
    baseA: "#15803d", baseC: "#1d4ed8", baseG: "#111827", baseT: "#b91c1c",
    chromSurface: "#fffdf8", chromQual: "#8a8f98", chromHandle: "#7c3aed", chromSite: "rgb(250 204 21 / 0.25)",
    chromTrim: "rgb(100 116 139 / 0.35)", chromMuted: "#5f6570",
    ffSans: FONT.geist, ffDisplay: FONT.fraunces, ffMono: FONT.jetbrains, radius: "0.625rem",
  },
  dark: {
    background: "#0d1218", foreground: "#efebe2", card: "#131a22", cardForeground: "#efebe2",
    popover: "#192028", popoverForeground: "#efebe2", primary: "#6bc987", primaryForeground: "#0b121a",
    secondary: "#1e3424", secondaryForeground: "#efebe2", muted: "#1f2730", mutedForeground: "#b1aa9d",
    accent: "#41340a", accentForeground: "#f6eed8", destructive: "#fa686a", border: "rgb(255 255 255 / 0.13)",
    input: "rgb(255 255 255 / 0.17)", ring: "#5fae78",
    tsd: "#7d5e00", tsdForeground: "#faf5e6", tsdEdge: "#e3b831",
    mismatch: "#9a3936", ins: "#175d9b", del: "#7f3e7a", element: "#72d0d0",
    gridLine: "rgb(171 194 206 / 0.06)", num: "#6bc987", warn: "#f5b94a", ok: "#4ad3a0", bad: "#ff8a8a",
    marginRule: "rgb(230 120 120 / 0.4)", glow: "transparent", shadow: "rgb(0 0 0 / 0.35)",
    baseA: "#5bd38a", baseC: "#7aa7ff", baseG: "#d4d4d8", baseT: "#ff7b7b",
    chromSurface: "#131a22", chromQual: "#6f7886", chromHandle: "#a78bfa", chromSite: "rgb(250 204 21 / 0.2)",
    chromTrim: "rgb(120 132 150 / 0.28)", chromMuted: "#9ca3af",
    ffSans: FONT.geist, ffDisplay: FONT.fraunces, ffMono: FONT.jetbrains, radius: "0.625rem",
  },
};

/** Forensic Lab: an evidence room. Oscilloscope-black, neon teal readouts, UV violet, evidence-tape yellow. */
const forensic: Record<Mode, ThemeTokens> = {
  light: {
    // "Clean room / lightbox": cold white light, precise teal instruments, violet UV accents.
    background: "#eef4f6", foreground: "#0b1d26", card: "#fbfeff", cardForeground: "#0b1d26",
    popover: "#ffffff", popoverForeground: "#0b1d26", primary: "#006d75", primaryForeground: "#f2ffff",
    secondary: "#dcf1f0", secondaryForeground: "#08343a", muted: "#e3edf0", mutedForeground: "#455d66",
    accent: "#ece4ff", accentForeground: "#3b1f6e", destructive: "#c2153a", border: "#b9d3da", input: "#9fbec7",
    ring: "#00838c",
    tsd: "#ffe14d", tsdForeground: "#2e2500", tsdEdge: "#a88400",
    mismatch: "#ffc2cc", ins: "#bfe3ff", del: "#e6cfff", element: "#6b2fc4",
    gridLine: "rgb(0 109 117 / 0.07)", num: "#006d75", warn: "#8f5200", ok: "#006b47", bad: "#b4162f",
    marginRule: "rgb(0 131 140 / 0.35)", glow: "rgb(0 163 173 / 0.22)", shadow: "rgb(11 29 38 / 0.1)",
    baseA: "#0f7a3a", baseC: "#1747c7", baseG: "#0b0f14", baseT: "#b3141f",
    chromSurface: "#fbfeff", chromQual: "#7c8f96", chromHandle: "#7c3aed", chromSite: "rgb(255 214 10 / 0.32)",
    chromTrim: "rgb(70 100 115 / 0.28)", chromMuted: "#4f666e",
    ffSans: FONT.geist, ffDisplay: FONT.oxanium, ffMono: FONT.jetbrains, radius: "0.25rem",
  },
  dark: {
    background: "#05090d", foreground: "#d8f3f0", card: "#0a1219", cardForeground: "#d8f3f0",
    popover: "#0e1821", popoverForeground: "#d8f3f0", primary: "#22e0c8", primaryForeground: "#03201c",
    secondary: "#0c2a2b", secondaryForeground: "#c9f5ef", muted: "#0f1c24", mutedForeground: "#86aab0",
    accent: "#261640", accentForeground: "#e9d8ff", destructive: "#ff5c7a", border: "#173640", input: "#245563",
    ring: "#3cf2dc",
    tsd: "#5c4a00", tsdForeground: "#fff3b0", tsdEdge: "#ffd60a",
    mismatch: "#5a1726", ins: "#0f3d66", del: "#4a1d5c", element: "#c9a7ff",
    gridLine: "rgb(34 224 200 / 0.055)", num: "#22e0c8", warn: "#ffc53d", ok: "#3ef0a0", bad: "#ff6b81",
    marginRule: "rgb(34 224 200 / 0.3)", glow: "rgb(34 224 200 / 0.4)", shadow: "rgb(0 0 0 / 0.5)",
    baseA: "#4dff9a", baseC: "#4fb3ff", baseG: "#c8d3d9", baseT: "#ff5a6e",
    chromSurface: "#03070a", chromQual: "#58777f", chromHandle: "#b26bff", chromSite: "rgb(255 214 10 / 0.16)",
    chromTrim: "rgb(70 90 100 / 0.38)", chromMuted: "#7f9ca3",
    ffSans: FONT.geist, ffDisplay: FONT.oxanium, ffMono: FONT.jetbrains, radius: "0.25rem",
  },
};

/** High Contrast: maximal legibility. Pure black/white, Atkinson Hyperlegible, Okabe–Ito bases, thick focus. */
const contrast: Record<Mode, ThemeTokens> = {
  light: {
    background: "#ffffff", foreground: "#000000", card: "#ffffff", cardForeground: "#000000",
    popover: "#ffffff", popoverForeground: "#000000", primary: "#003f8f", primaryForeground: "#ffffff",
    secondary: "#e8f0fb", secondaryForeground: "#000000", muted: "#f0f0f0", mutedForeground: "#2e2e2e",
    accent: "#fff6b3", accentForeground: "#000000", destructive: "#a8001c", border: "#1a1a1a", input: "#000000",
    ring: "#000000",
    tsd: "#f0e442", tsdForeground: "#000000", tsdEdge: "#8a5d00",
    mismatch: "#f7c5aa", ins: "#bde0f7", del: "#efc9de", element: "#7d2a5e",
    gridLine: "transparent", num: "#003f8f", warn: "#7a4100", ok: "#005c42", bad: "#a8001c",
    marginRule: "rgb(0 0 0 / 0.6)", glow: "transparent", shadow: "transparent",
    // Okabe–Ito hues, deepened on white: bluish green and vermillion so glyphs reach 4.5:1, blue so it stays apart
    // from bluish green for tritanopes (tests/unit/contrast.test.ts).
    baseA: "#00785a", baseC: "#004a99", baseG: "#000000", baseT: "#b34700",
    chromSurface: "#ffffff", chromQual: "#6b6b6b", chromHandle: "#6a1fd1", chromSite: "rgb(240 228 66 / 0.5)",
    chromTrim: "rgb(0 0 0 / 0.2)", chromMuted: "#3d3d3d",
    ffSans: FONT.atkinson, ffDisplay: FONT.atkinson, ffMono: FONT.atkinsonMono, radius: "0.375rem",
  },
  dark: {
    background: "#000000", foreground: "#ffffff", card: "#0a0a0a", cardForeground: "#ffffff",
    popover: "#141414", popoverForeground: "#ffffff", primary: "#f0e442", primaryForeground: "#000000",
    secondary: "#1a1a1a", secondaryForeground: "#ffffff", muted: "#161616", mutedForeground: "#d6d6d6",
    accent: "#2e2a00", accentForeground: "#fff8b0", destructive: "#ff7a66", border: "#e6e6e6", input: "#ffffff",
    ring: "#ffffff",
    tsd: "#4d4500", tsdForeground: "#ffffff", tsdEdge: "#f0e442",
    mismatch: "#6b2a00", ins: "#003d66", del: "#5c1f45", element: "#e7a6cc",
    gridLine: "transparent", num: "#f0e442", warn: "#ffc94d", ok: "#3fd6a5", bad: "#ff8a7a",
    marginRule: "rgb(255 255 255 / 0.6)", glow: "transparent", shadow: "transparent",
    baseA: "#009e73", baseC: "#56b4e9", baseG: "#e6e6e6", baseT: "#d55e00",
    chromSurface: "#000000", chromQual: "#8c8c8c", chromHandle: "#c08cff", chromSite: "rgb(240 228 66 / 0.3)",
    chromTrim: "rgb(255 255 255 / 0.16)", chromMuted: "#c2c2c2",
    ffSans: FONT.atkinson, ffDisplay: FONT.atkinson, ffMono: FONT.atkinsonMono, radius: "0.375rem",
  },
};

/** Field Station: a rice-paddy research hut. Linen and straw, paddy green, clay, water-teal; Alegreya headings. */
const field: Record<Mode, ThemeTokens> = {
  light: {
    background: "#f1ebdc", foreground: "#2a2418", card: "#fbf7ec", cardForeground: "#2a2418",
    popover: "#fbf7ec", popoverForeground: "#2a2418", primary: "#3d6b35", primaryForeground: "#f8f5e9",
    secondary: "#e0e8cf", secondaryForeground: "#23361d", muted: "#ebe3d0", mutedForeground: "#5f5541",
    accent: "#f0d9c4", accentForeground: "#5a2e14", destructive: "#a5361c", border: "#d6cbb2", input: "#c4b898",
    ring: "#5b8035",
    tsd: "#efc75e", tsdForeground: "#3b2a07", tsdEdge: "#9a6f05",
    mismatch: "#f2b8a0", ins: "#b9d4dc", del: "#dcc3d6", element: "#2a6464",
    gridLine: "rgb(96 116 64 / 0.07)", num: "#3d6b35", warn: "#87500a", ok: "#2f6b2f", bad: "#a33a1f",
    marginRule: "rgb(165 54 28 / 0.4)", glow: "transparent", shadow: "rgb(60 45 20 / 0.12)",
    baseA: "#2e7d32", baseC: "#1f5fae", baseG: "#1c1a14", baseT: "#b3261e",
    chromSurface: "#fbf7ec", chromQual: "#8d8472", chromHandle: "#7a3fbf", chromSite: "rgb(222 176 40 / 0.3)",
    chromTrim: "rgb(110 95 70 / 0.28)", chromMuted: "#665b46",
    ffSans: FONT.geist, ffDisplay: FONT.alegreya, ffMono: FONT.jetbrains, radius: "0.875rem",
  },
  dark: {
    background: "#13180f", foreground: "#ece5d3", card: "#1b2216", cardForeground: "#ece5d3",
    popover: "#222a1d", popoverForeground: "#ece5d3", primary: "#a3cf7f", primaryForeground: "#142010",
    secondary: "#2a3a22", secondaryForeground: "#ece5d3", muted: "#242c1f", mutedForeground: "#b8ae96",
    accent: "#3d2b1c", accentForeground: "#f3dcc4", destructive: "#f08a6c", border: "#36402d", input: "#4a5640",
    ring: "#a3cf7f",
    tsd: "#6b5214", tsdForeground: "#fdf1d0", tsdEdge: "#e2b84a",
    mismatch: "#7a3524", ins: "#2a4f5c", del: "#563a52", element: "#8fd3c8",
    gridLine: "rgb(200 220 170 / 0.045)", num: "#a3cf7f", warn: "#f0c060", ok: "#8fd68a", bad: "#ff9a85",
    marginRule: "rgb(240 138 108 / 0.35)", glow: "transparent", shadow: "rgb(0 0 0 / 0.4)",
    baseA: "#7fd47f", baseC: "#8bb8ff", baseG: "#d8d2c2", baseT: "#ff8a7a",
    chromSurface: "#181e14", chromQual: "#6e7a62", chromHandle: "#b48cf0", chromSite: "rgb(226 184 74 / 0.2)",
    chromTrim: "rgb(0 0 0 / 0.38)", chromMuted: "#a8a08a",
    ffSans: FONT.geist, ffDisplay: FONT.alegreya, ffMono: FONT.jetbrains, radius: "0.875rem",
  },
};

export const TOKENS: Record<ThemeId, Record<Mode, ThemeTokens>> = { notebook, forensic, contrast, field };

export const cssVar = (key: keyof ThemeTokens): string => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

function declarations(t: ThemeTokens, mode: Mode, indent: string): string {
  const lines = (Object.keys(t) as (keyof ThemeTokens)[]).map((k) => `${indent}${cssVar(k)}: ${t[k]};`);
  return [...lines, `${indent}color-scheme: ${mode};`].join("\n");
}

/** The CSS for src/theme.generated.css. */
export function themeCss(): string {
  const out: string[] = [
    "/* GENERATED from src/core/theme.ts by scripts/gen-theme-css.ts (`pixi run gen-theme`). Do not edit by hand. */",
    "",
    "/* No script: Lab Notebook, following the computer's light/dark setting. */",
    `:root {\n${declarations(notebook.light, "light", "  ")}\n}`,
    `@media (prefers-color-scheme: dark) {\n  :root:not([data-mode]) {\n${declarations(notebook.dark, "dark", "    ")}\n  }\n}`,
  ];
  for (const t of THEMES) {
    for (const m of ["light", "dark"] as const) {
      out.push(`:root[data-theme="${t.id}"][data-mode="${m}"] {\n${declarations(TOKENS[t.id][m], m, "  ")}\n}`);
    }
  }
  const print = THEMES.map((t) => `  :root[data-theme="${t.id}"][data-mode] {\n${declarations(TOKENS[t.id].light, "light", "    ")}\n  }`);
  out.push(
    "/* Print: always the current theme's light palette (ink-friendly paper). */",
    `@media print {\n  :root:not([data-theme]) {\n${declarations(notebook.light, "light", "    ")}\n  }\n${print.join("\n")}\n}`,
  );
  return out.join("\n") + "\n";
}
