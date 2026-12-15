// Runs `vite build` with an explicit JS heap, for `pnpm build`.
//
// Node's default heap depends on the machine's RAM: about 2 GB on the 7 GB
// macOS runners, about 4 GB on the 16 GB Linux runners. An implicit heap makes
// the same build pass on one runner and fail on another, so the heap is set
// here explicitly and every lane (Build, Dev Build, the system-integration
// nightly, a local build) runs under the same limit (#3667).
//
// Every build gets 4 GB, the coverage build included (#7223):
// - A normal build peaks at about 2.8 GB of heap (Monaco's bundled workers,
//   ts.worker alone is about 7 MB).
// - A coverage build (TERMIHUB_FRONTEND_COVERAGE=1, only the nightly
//   system-integration Linux leg) runs every app/src/ module the unit coverage
//   measures through Istanbul first, and Rollup holds all of it at once. It
//   peaked at 4.3 GB on 2026-12-09 with the coverage maps embedded as object
//   literals. Embedding them as JSON.parse (vite-coverage-plugin.mjs) cut the
//   instrumented JS from ~42 MB to ~24 MB; under this 4 GB limit the build
//   now peaks at ~3.2 GiB before a full GC and ~2.6 GiB live after one, only
//   ~0.4 GiB above a normal build (measured 2026-12-10). It used to get a
//   separate 6 GB limit; if it outgrows 4 GB again, shrink the instrumented
//   code before raising the limit.
//
// NODE_OPTIONS cannot raise this: a --max-old-space-size on the command line
// wins over the one in NODE_OPTIONS.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { isMainModule } from "./is-main-module.mjs";

/** Heap limit (MB) for every build, coverage-instrumented or not. */
export const BUILD_HEAP_MB = 4096;

/** The app's Vite config, relative to the repo root (#7645). */
export const VITE_CONFIG = "app/vite.config.ts";

/**
 * The `vite build` arguments: the caller's, with the app config added unless
 * the caller names one.
 */
export function viteBuildArgs(args) {
  const named = args.some((a) => a === "--config" || a === "-c" || a.startsWith("--config="));
  return named ? [...args] : ["--config", VITE_CONFIG, ...args];
}

/** The heap limit for this build, in MB. */
export function viteHeapMb() {
  return BUILD_HEAP_MB;
}

function main() {
  // vite's package exports hide bin/, so resolve the path directly.
  const viteBin = fileURLToPath(new URL("../../node_modules/vite/bin/vite.js", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [
      `--max-old-space-size=${viteHeapMb()}`,
      viteBin,
      "build",
      ...viteBuildArgs(process.argv.slice(2)),
    ],
    { stdio: "inherit" }
  );
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

if (isMainModule(import.meta.url)) {
  main();
}
