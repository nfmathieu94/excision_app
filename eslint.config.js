import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default defineConfig(
  { ignores: ["dist", "dist-subpath", "playwright-report", "test-results", "public/wasm", ".pixi", "input"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    // Science code must stay framework-free and testable in Node.
    files: ["src/core/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["react", "react-dom", "react/*"], message: "src/core must not import React." },
          { group: ["@/ui/*", "**/ui/*", "@/workers/*", "**/workers/*"], message: "src/core must not import UI or worker code." },
        ],
      }],
    },
  },
);
