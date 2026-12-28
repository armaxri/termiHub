/**
 * Rendered visual checks (#4712): the real Vite frontend, booted in headless
 * Chromium against the in-browser IPC mock (tests/visual/harness/), audited at
 * several window and sidebar sizes. See docs/testing/visual.md → "Rendered visual
 * checks".
 */

import { defineConfig, devices } from "@playwright/test";

import { resolveDevPort } from "../../scripts/internal/dev-local.mjs";

// Per-checkout port (docs/testing/parallel-isolation.md → "Parallel test isolation"): this
// checkout's dev port + 5, so parallel checkouts never share a server and the
// visual server never collides with `scripts/dev.sh` (dev port, HMR on +1).
const port = Number(process.env.TERMIHUB_VISUAL_PORT ?? resolveDevPort() + 5);

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts$/,
  outputDir: "test-results",
  globalTeardown: "./globalTeardown.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: process.env.CI ? 2 : undefined,
  timeout: 120_000,
  // Each CI shard's bound (#7475, #8250, #9702). A green shard of eight takes
  // 14-19 min; on a degraded runner every test ran ~5x slower and the job held
  // develop's Code Quality group for hours. Past this, Playwright stops,
  // reports the tests that did not run and fails. The workflow step (50 min)
  // and job (60 min) bounds in code-quality.yml sit just above it. Local runs
  // are unbounded.
  globalTimeout: process.env.CI ? 45 * 60_000 : 0,
  // CI runs the suite as eight shards (#9702); each also writes a blob report to
  // VISUAL_BLOB_REPORT, which the merge job combines with merge.config.ts.
  reporter: process.env.CI
    ? [
        ["list"],
        ["github"],
        ...(process.env.VISUAL_BLOB_REPORT
          ? [["blob", { outputDir: process.env.VISUAL_BLOB_REPORT }] as const]
          : []),
      ]
    : "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${port}`,
    // Skip enter/exit animations so a dialog is measured at its final size.
    contextOptions: { reducedMotion: "reduce" },
  },
  webServer: {
    command: `pnpm exec vite --config tests/visual/vite.config.ts --port ${port} --strictPort`,
    cwd: "../..",
    url: `http://localhost:${port}/tests/visual/harness/index.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
