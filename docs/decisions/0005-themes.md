# 0005 Themes and light/dark mode

- **Date:** 2026-12-15
- **Status:** accepted
- Code: `src/core/theme.ts` (token table, ids, prefs, boot script), `src/theme.generated.css`, `src/ui/themeStore.ts`,
  `src/ui/ThemePicker.tsx`, theme character rules at the end of `src/index.css`.

## Themes
Four themes × light and dark: **Lab Notebook** (default), **Forensic Lab**, **High Contrast**, **Field Station**.
Mode choice: Light / Dark / Match my computer (default). Themes change visuals only; every word on the page is the
same in all themes.

## Token architecture
- Single source of truth: `TOKENS[theme][mode]` in `src/core/theme.ts`. Every theme × mode defines the same keys
  (surfaces, text, muted, accent, border, ring, TSD, alignment colours, base A/C/G/T, chromatogram surface/quality/
  handle/site/trim, glow, shadow, fonts, radius). A unit test checks the key sets match.
- `themeCss()` generates `src/theme.generated.css` (`pixi run gen-theme`); a unit test fails when the committed file
  is stale. Selectors: `:root[data-theme=…][data-mode=…]`, plus a no-script fallback (`:root`, Lab Notebook, follows
  `prefers-color-scheme`).
- `<html>` carries `data-theme`, `data-mode` (shown: light|dark) and `data-mode-pref` (light|dark|system). An inline
  script (from `themeBootScript()`, injected by the `theme-boot` Vite plugin at `<!-- theme-boot -->` in
  `index.html`) sets them before first paint. Storage access is in try/catch; junk values fall back to defaults.
- Tailwind `dark:` variant = `[data-mode=dark]`, screen only (print is always light).
- Components consume tokens only (`text-warn`, `text-ok`, `text-bad`, `text-base-a`, `border-tsd-edge`, …). The
  chromatogram canvas reads the same table (`useThemeTokens()`) and redraws when theme or mode changes.
- Per-theme character (textures, HUD corners, focus rings, glow) is unlayered CSS keyed on `[data-theme=…]`, so it
  wins over Tailwind utilities; it uses tokens only.

## Base-colour rules
- A green, C blue, T red, G black on light / light grey on dark, in every theme except High Contrast
  (unit test checks the hues).
- High Contrast uses Okabe–Ito: dark mode uses the canonical colours (A `#009e73`, C `#56b4e9`, T `#d55e00`,
  G light grey). Light mode deepens the same hues (A `#00785a`, C `#004a99`, T `#b34700`, G black) so glyphs reach
  4.5:1 on white and bluish green vs blue stays apart for tritanopes.
- Wording fixes some colours in every theme: the site is yellow/amber ("yellow band", "amber line"), trim handles are
  purple, quality bars are grey.

## Print rule
Reports print on white paper with the current theme's light palette (`@media print` re-declares each theme's light
tokens). No glow, text-shadow, animation or transitions in print; the picker is hidden. The report's chromatogram PNG
is drawn with the current theme's light palette when it is captured (a later theme change does not redraw an
already-captured picture).

## Motion
Only Forensic Lab animates (scan sweep while the read is being lined up, blinking eyebrow marker). Everything is
off under `prefers-reduced-motion: reduce` and in print.

## Accessibility test
`tests/unit/contrast.test.ts`, every theme × mode: text on page/card/muted/popover, muted text, button text, accent
and secondary panels, error/warning/ok text, TSD flag text and bases on the TSD/mismatch/insertion/deletion fills,
element bases, step numbers, base glyphs and legend on the chromatogram surface/card (≥ 4.5:1); site line, focus
ring, quality bars, trim handles (≥ 3:1). High Contrast also: body and muted text and buttons ≥ 7:1, borders ≥ 3:1,
and A/C/G/T at least 0.1 apart in OKLab under simulated protanopia, deuteranopia and tritanopia (Machado 2009).
