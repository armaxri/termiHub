// Runs `vite build` with an explicit JS heap, for `pnpm build`.
//
// Node's default heap depends on the machine's RAM: about 2 GB on the 7 GB
// macOS runners, about 4 GB on the 16 GB Linux runners. An implicit heap makes
// the same build pass on one runner and fail on another, so the heap is set
// here explicitly and every lane (Build, Dev Build, the system-integration
// nightly, a local build) runs under the same limit (#3667).
//
// - A normal build peaks at about 2.8 GB of heap (Monaco's bundled workers,
//   ts.worker alone is about 7 MB), so it gets 4 GB.
// - A coverage build (TERMIHUB_FRONTEND_COVERAGE=1, only the nightly
//   system-integration Linux leg) runs every src/ module through Istanbul
//   first, and Rollup holds all of it at once: it peaked at 4.3 GB on
//   2026-12-09 and ran out under the 4 GB limit. Embedding the coverage maps
//   as JSON.parse (#7223) cut the instrumented JS from ~42 MB to ~24 MB and
//   its AST from ~6.0M to ~1.9M nodes (plain src/: ~5.8 MB, ~0.75M nodes),
//   but the peak under this 6 GB limit only fell from 4.23 to 4.03 GiB, so
//   the build keeps 6 GB. The Linux runner has 16 GB.
//
// NODE_OPTIONS cannot raise this: a --max-old-space-size on the command line
// wins over the one in NODE_OPTIONS.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { isMainModule } from "./is-main-module.mjs";
import { coverageEnabled } from "./vite-coverage-plugin.mjs";

/** Heap limit (MB) for a normal production build. */
export const BUILD_HEAP_MB = 4096;
/** Heap limit (MB) for an Istanbul-instrumented coverage build. */
export const COVERAGE_BUILD_HEAP_MB = 6144;

/** The heap limit for this build, in MB. */
export function viteHeapMb(env = process.env) {
  return coverageEnabled(env) ? COVERAGE_BUILD_HEAP_MB : BUILD_HEAP_MB;
}

function main() {
  // vite's package exports hide bin/, so resolve the path directly.
  const viteBin = fileURLToPath(new URL("../../node_modules/vite/bin/vite.js", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [`--max-old-space-size=${viteHeapMb()}`, viteBin, "build", ...process.argv.slice(2)],
    { stdio: "inherit" }
  );
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

if (isMainModule(import.meta.url)) {
  main();
}
