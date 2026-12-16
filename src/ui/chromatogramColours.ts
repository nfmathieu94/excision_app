import type { Base } from "@/core/abif";
import type { ThemeTokens } from "@/core/theme";

/** The four trace colours of a theme palette, keyed by base. */
export const baseColours = (t: ThemeTokens): Record<Base, string> => ({ A: t.baseA, C: t.baseC, G: t.baseG, T: t.baseT });
