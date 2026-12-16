import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import { execSync } from "node:child_process";
import type { Plugin } from "vite";
import { themeBootScript } from "./src/core/theme.ts";

/** Git short SHA of the build, shown in reports; "dev" when git is unavailable (e.g. a source tarball). */
function appVersion(): string {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || "dev";
  } catch {
    return "dev";
  }
}

const THEME_BOOT_SLOT = "<!-- theme-boot -->";
/** Applies the saved theme and light/dark mode in <head>, before the first paint (no flash of the wrong theme). */
const themeBoot = (): Plugin => ({
  name: "theme-boot",
  transformIndexHtml: (html) => {
    if (!html.includes(THEME_BOOT_SLOT)) throw new Error(`index.html is missing ${THEME_BOOT_SLOT}`);
    return html.replace(THEME_BOOT_SLOT, `<script>${themeBootScript()}</script>`);
  },
});

export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  plugins: [themeBoot(), react(), tailwindcss()],
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  worker: { format: "es" },
  test: { include: ["tests/unit/**/*.test.ts", "tests/private/**/*.test.ts"] },
});
