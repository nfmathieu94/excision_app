// The live theme and mode: starts from what the index.html boot script put on <html>, follows the computer's
// light/dark setting while the choice is "Match my computer", saves changes (best effort) and syncs other tabs.
import { useSyncExternalStore } from "react";
import {
  HTML_ATTRS,
  MODE_KEY,
  THEME_KEY,
  TOKENS,
  isModePref,
  isThemeId,
  readThemePrefs,
  resolveMode,
  writeThemePrefs,
  type Mode,
  type ModePref,
  type ThemeId,
  type ThemeTokens,
} from "@/core/theme";
import { browserStorage } from "@/core/persistence";

export interface ThemeState {
  theme: ThemeId;
  pref: ModePref;
  /** The mode shown. */
  mode: Mode;
}

const DARK_QUERY = "(prefers-color-scheme: dark)";
const media = (): MediaQueryList | null => {
  try {
    return typeof window !== "undefined" && window.matchMedia ? window.matchMedia(DARK_QUERY) : null;
  } catch {
    return null;
  }
};
const systemDark = () => media()?.matches ?? false;

function initial(): ThemeState {
  const saved = readThemePrefs(browserStorage());
  const el = typeof document !== "undefined" ? document.documentElement : null;
  const t = el?.getAttribute(HTML_ATTRS.theme);
  const p = el?.getAttribute(HTML_ATTRS.modePref);
  const theme = isThemeId(t) ? t : saved.theme;
  const pref = isModePref(p) ? p : saved.mode;
  return { theme, pref, mode: resolveMode(pref, systemDark()) };
}

let state: ThemeState = initial();
const listeners = new Set<() => void>();

function apply(next: ThemeState) {
  state = next;
  if (typeof document !== "undefined") {
    const el = document.documentElement;
    el.setAttribute(HTML_ATTRS.theme, next.theme);
    el.setAttribute(HTML_ATTRS.mode, next.mode);
    el.setAttribute(HTML_ATTRS.modePref, next.pref);
    el.style.colorScheme = next.mode;
  }
  for (const l of listeners) l();
}
apply(state);

media()?.addEventListener?.("change", () => {
  if (state.pref === "system") apply({ ...state, mode: resolveMode("system", systemDark()) });
});
if (typeof window !== "undefined") {
  // Another tab changed the choice.
  window.addEventListener("storage", (e) => {
    if (e.key !== THEME_KEY && e.key !== MODE_KEY) return;
    const p = readThemePrefs(browserStorage());
    apply({ theme: p.theme, pref: p.mode, mode: resolveMode(p.mode, systemDark()) });
  });
}

export const getThemeState = (): ThemeState => state;

export function setThemeChoice(choice: { theme?: ThemeId; pref?: ModePref }) {
  const theme = choice.theme ?? state.theme;
  const pref = choice.pref ?? state.pref;
  writeThemePrefs(browserStorage(), { theme, mode: pref });
  apply({ theme, pref, mode: resolveMode(pref, systemDark()) });
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useTheme = (): ThemeState => useSyncExternalStore(subscribe, getThemeState, getThemeState);

/** The colours of the theme and mode on screen (the chromatogram canvas draws with these). */
export function useThemeTokens(): ThemeTokens {
  const s = useTheme();
  return TOKENS[s.theme][s.mode];
}
