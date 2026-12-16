import { MODE_PREFS, THEMES, isModePref, isThemeId } from "@/core/theme";
import { setThemeChoice, useTheme } from "./themeStore";

/** Theme and light/dark choice for the page header. A native select and native radios: keyboard-operable as is. */
export function ThemePicker() {
  const s = useTheme();
  return (
    <div className="theme-picker print:hidden" data-testid="theme-picker">
      <label className="theme-field">
        <span className="theme-field-label">Theme</span>
        <span className="theme-select">
          <span className="theme-swatch" aria-hidden>
            <i style={{ background: "var(--primary)" }} />
            <i style={{ background: "var(--tsd)" }} />
            <i style={{ background: "var(--base-c)" }} />
          </span>
          <select
            value={s.theme}
            onChange={(e) => isThemeId(e.target.value) && setThemeChoice({ theme: e.target.value })}
          >
            {THEMES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </span>
      </label>
      <div className="theme-field">
        <span id="theme-mode-label" className="theme-field-label">
          Mode
        </span>
        <span role="radiogroup" aria-labelledby="theme-mode-label" className="theme-modes">
          {MODE_PREFS.map((m) => (
            <label key={m.id} className="theme-mode">
              <input
                type="radio"
                name="theme-mode"
                value={m.id}
                checked={s.pref === m.id}
                onChange={(e) => isModePref(e.target.value) && setThemeChoice({ pref: e.target.value })}
              />
              <span>{m.label}</span>
            </label>
          ))}
        </span>
      </div>
    </div>
  );
}
