/**
 * Merges the Rendered Visual Checks shards' blob reports (#8250):
 * `playwright merge-reports -c tests/visual/merge.config.ts <blob dir>`.
 * The list reporter prints every failure like an unsharded run; mergeSummary.ts
 * writes the whole suite's summary and runs the stale-allowlist check. The
 * shards already annotate their failures, so the github reporter is not
 * repeated here.
 */

import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  reporter: [["list"], ["./mergeSummary.ts"]],
});
