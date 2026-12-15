import { defineConfig } from "vitest/config";
import { fileURLToPath } from "url";

// The config lives in app/ (#7645), but vitest runs from the repo root and also
// collects the script tests under scripts/ and the example plugins: the root is
// the repo root, so every path below is repo-root-relative.
const config = defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      // Vite `?worker` imports (Monaco's bundled workers, #3632) only exist in a
      // Vite app build; jsdom has no Worker, so tests get a stub constructor.
      // The query keeps each worker a distinct module id, so a test can mock one.
      {
        find: /^monaco-editor\/.*\/(\w+)\.worker\?worker$/,
        replacement: `${fileURLToPath(new URL("./src/test/workerStub.ts", import.meta.url))}?stub=$1`,
      },
    ],
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./app/src/test/setup.ts"],
    // tests/visual is the Playwright rendered visual check (#4712), not vitest.
    exclude: ["tests/visual/**", "node_modules/**"],
    // The default 5000ms testTimeout is too tight for the React-DOM `createRoot`
    // component tests when the runner is starved: the Windows CI job has been seen
    // spending 240s+ just on environment setup, leaving otherwise-instant tests
    // (immediately-resolving mocks, no real timers) to trip the timeout under load.
    // Bumping to 15s absorbs that jitter without hiding genuine hangs. See #1025.
    testTimeout: 15000,
    coverage: {
      provider: "v8",
      // Include BOTH .ts and .tsx: the old `app/src/**/*.ts` glob silently excluded
      // every React component (.tsx) from the denominator, so untested components
      // could not lower the percentage and the gate under-counted the whole UI.
      // `app/src/main.tsx` stays excluded as the entry point — that
      // exclude was previously inert because .tsx was never included at all.
      include: ["app/src/**/*.{ts,tsx}"],
      exclude: ["app/src/test/**", "app/src/**/*.d.ts", "app/src/main.tsx"],
      // Emit lcov (for the unified whole-app merge in scripts/coverage.sh)
      // alongside the human-readable text + html reports.
      reporter: ["text", "html", "lcov"],
      // Modest coverage floors so a real regression fails CI without blocking
      // the current tree (#2066, follow-up to the #2050 audit). RE-MEASURED
      // after the .tsx glob fix: folding every React component into
      // the denominator moved the honest numbers to statements 77.5%, branches
      // 69.4%, functions 73.9%, lines 78.8% — the components turned out to be
      // well-covered, so the numbers barely moved and STILL clear these floors.
      // The thresholds are therefore left unchanged (each still sits a few
      // points below its measured value). Raise these (never lower) as coverage
      // improves — they are a ratchet, not a target. Ratcheted 2026-09-30 (#2979)
      // to ~1 point under the measured statements 86.56%, branches 80.58%,
      // functions 83.98%, lines 87.89%. Ratcheted 2026-11-11 (#5348) to ~1 point under
      // the lower of the macOS and ubuntu-CI values that vitest reports: statements
      // 91.54%, branches 86.37% (CI), functions 89.98%, lines 93.09% (CI).
      //
      // Per-directory floors: the global thresholds are a loose ratchet
      // on the whole-app average, so a single new untested file can hide under it.
      // The glob-keyed entries below add local floors for directories that are
      // already uniformly well-covered, so a regression *within* one of those
      // areas fails CI even while the global average stays green. Vitest still
      // counts every file toward the global thresholds — the globs do NOT carve
      // files out of the global denominator (they only ADD a second, stricter
      // gate for the matched files). Each floor is set several points BELOW that
      // directory's current measured coverage so it passes today and only catches
      // future regressions. These are the directories that are uniformly
      // well-covered *recursively* (subdirectories included — the glob `**` matches
      // the whole subtree, unlike the non-recursive per-directory rows in the text
      // report). Measured 2026-09-17, recursive (glob: stmts/branch/func/lines):
      //   src/themes/**        99.42 / 93.39 / 100   / 100
      //   src/components/ui/** 94.85 / 92.66 / 92.65 / 96.57
      //   src/utils/**         93.72 / 91.01 / 96.17 / 94.67
      //   src/store/slices/**  85.19 / 68.63 / 86.80 / 86.22
      //     (re-measured 2026-09-30 after #2979: 98.54 / 94.13 / 98.42 / 99.32,
      //     floored ~1 point below)
      //   src/store/**         97.23 / 92.29 / 97.44 / 98.13 (2026-09-30, #3992)
      //   src/store/*Bridge.ts 94.96 / 91.00 / 93.58 / 95.81 (2026-09-30, #3992)
      //     (both floored ~1.5 points below: measured on macOS, CI runs Ubuntu)
      //   src/components/SplitView/** 95.31 / 91.26 / 91.42 / 95.31 (2026-11-10, #5171;
      //     SplitView.tsx 33.6 -> 92.6 % branches; floored ~3-4 points below)
      //     (re-measured 2026-11-11, #5348: 96.14 / 92.18 / 92.00 / 96.10; floored ~3 below)
      //   src/components/OpenConnections/** 92.01 / 81.86 / 91.84 / 93.24 (2026-11-11,
      //     #5275; OpenConnectionsModal.tsx 71.6 -> 94.3 % lines; floored ~3 points below)
      //   src/components/Settings/** 86.93 / 84.35 / 84.12 / 88.53 (2026-11-11, #5304;
      //     FileTypeSettings 60 -> 100 %, PortableModeSettings 61.4 -> 98.6 % lines;
      //     floored ~3 points below)
      //   (#5348 values: vitest's own per-glob figures, i.e. the CI text-report
      //   directory row — these directories are flat — and agree with the CI lcov.)
      //   src/components/Sidebar/** 86.93 / 79.98 / 86.43 / 88.27 (2026-11-11, #5348;
      //     floored ~3 points below)
      //   src/components/FileEditor/** 80.27 / 78.33 / 80.64 / 85.22 (2026-11-11, #5358;
      //     same on macOS and Linux; floored ~3 points below). #5348 measured 65.20 %
      //     branches on ubuntu: a test left SplitView's lazy FileEditor import in flight,
      //     and the unrecorded script shifted the merged coverage map. Fixed by stubbing
      //     the lazy surface in that test.
      //   src/components/WorkflowSidebar/** 81.71 / 71.74 / 81.20 / 83.41 (2026-11-11,
      //     #5348; floored ~3 points below)
      // (app/src/plugins is intentionally NOT floored: its direct files are 100% but
      // recursively the subtree is only ~85%, so it is not uniformly covered.)
      // Raise a floor (never lower) as its directory's coverage climbs.
      thresholds: {
        lines: 92,
        statements: 90.5,
        functions: 89,
        branches: 85.3,
        "app/src/themes/**": {
          statements: 95,
          branches: 88,
          functions: 97,
          lines: 97,
        },
        "app/src/components/ui/**": {
          statements: 90,
          branches: 86,
          functions: 86,
          lines: 92,
        },
        "app/src/utils/**": {
          statements: 88,
          branches: 85,
          functions: 90,
          lines: 90,
        },
        "app/src/store/slices/**": {
          statements: 97,
          branches: 93,
          functions: 97,
          lines: 98,
        },
        "app/src/store/**": {
          statements: 95.5,
          branches: 90.5,
          functions: 95.5,
          lines: 96.5,
        },
        "app/src/components/SplitView/**": {
          statements: 93,
          branches: 89,
          functions: 89,
          lines: 93,
        },
        "app/src/components/Sidebar/**": {
          statements: 84,
          branches: 77,
          functions: 83.5,
          lines: 85,
        },
        "app/src/components/FileEditor/**": {
          statements: 77,
          branches: 75,
          functions: 77.5,
          lines: 82,
        },
        "app/src/components/WorkflowSidebar/**": {
          statements: 78.5,
          branches: 68.5,
          functions: 78,
          lines: 80,
        },
        "app/src/components/OpenConnections/**": {
          statements: 89,
          branches: 78.5,
          functions: 88.5,
          lines: 90,
        },
        "app/src/components/Settings/**": {
          statements: 84,
          branches: 81,
          functions: 81,
          lines: 85.5,
        },
        "app/src/store/*Bridge.ts": {
          statements: 93.5,
          branches: 89.5,
          functions: 92,
          lines: 94.5,
        },
      },
    },
  },
});

// A sharded CI run (#5465): each Frontend Tests shard runs a slice of the files
// with `--shard=k/N --reporter=blob` and covers only that slice, so the floors
// above would fail on its partial coverage. A shard therefore checks none; the
// merge job (`vitest --merge-reports --coverage`) combines every shard's
// coverage and checks all the floors once, against the whole suite.
if (process.env.TERMIHUB_VITEST_COVERAGE_SHARD === "1" && config.test?.coverage) {
  config.test.coverage.thresholds = {};
}

export default config;
