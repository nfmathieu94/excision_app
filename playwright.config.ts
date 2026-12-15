import { defineConfig, devices } from "@playwright/test";

// Shared cluster nodes: never reuse a server someone else left running; override the port with PW_PORT.
// Two servers: the normal build at / (PORT) and a GitHub Pages-style build under /excision_app/ (PORT + 1, in
// dist-subpath/). Vite refuses a second preview of the same project unless --bypass-lock is passed.
const PORT = Number(process.env.PW_PORT ?? 4173);
const SUB_PORT = PORT + 1;
const SUB_BASE = "/excision_app/";

export default defineConfig({
  testDir: "tests/e2e",
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  projects: [
    {
      name: "chromium",
      testIgnore: /subpath\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${PORT}` },
    },
    {
      name: "subpath",
      // msa.spec.ts runs in both projects (self-hosted WASM must load under the sub-path too).
      testMatch: /(subpath|msa)\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${SUB_PORT}${SUB_BASE}` },
    },
  ],
  webServer: [
    {
      command: `pnpm build && pnpm preview --port ${PORT} --strictPort`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `pnpm exec vite build --base ${SUB_BASE} --outDir dist-subpath && pnpm exec vite preview --outDir dist-subpath --base ${SUB_BASE} --port ${SUB_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${SUB_PORT}${SUB_BASE}`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
