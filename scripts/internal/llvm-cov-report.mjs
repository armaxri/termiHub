#!/usr/bin/env node
// Resilient `cargo llvm-cov report` for scripts/coverage.sh / coverage.cmd (#3740).
//
// Why: once the coverage job became a blocking ratchet, an intermittent
// llvm-profdata failure would red it for reasons unrelated to coverage. On CI
// roughly one in three runs of `cargo llvm-cov --workspace` died at the merge
// step with:
//
//   warning: .../termiHub-<pid>-<hash>_0.profraw: invalid instrumentation
//            profile data (file header is corrupt)
//   error: no profile can be merged
//
// i.e. every test PASSED, but one process's .profraw was truncated (a child
// process killed or still exiting while the profile was written). The coverage
// scripts therefore run the tests with `--no-report` and generate the report
// through this helper, which on that failure deletes the named corrupt .profraw
// file(s) and retries. Dropping one short-lived process's profile loses a
// negligible amount of coverage; failing the whole gate loses all of it.
//
// Root cause (#3742): agent-test harness guards SIGKILLed session daemons that
// were already exiting (the test had just closed the session), which cut off
// the daemon's atexit profile write. Those guards now wait for an exiting
// daemon (crates/agent/tests/common/daemon_reaper.rs). This retry stays as defense in
// depth: any other process killed mid-exit would still truncate its profile.
//
// Usage: node scripts/internal/llvm-cov-report.mjs <output.lcov> [max-attempts] [-- <report args>]
//   Anything after `--` is passed to `cargo llvm-cov report` (e.g.
//   `--manifest-path crates/rdp-sidecar/Cargo.toml` for the workspace-excluded RDP
//   sidecar, #4341).
import { spawnSync } from "node:child_process";
import { rmSync, existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { isMainModule } from "./is-main-module.mjs";

/** Extract the .profraw paths llvm-profdata reported as corrupt/invalid. */
export function corruptProfraws(stderr) {
  const out = new Set();
  const re = /^warning:\s+(.+?\.profraw):\s+(?:invalid|malformed|truncated|.*corrupt)/gim;
  for (const m of stderr.matchAll(re)) out.add(m[1].trim());
  return [...out];
}

/**
 * Split argv into `{ output, attempts, extra }` (extra = args after `--`).
 * Flags before `--` are tolerated and ignored, as are positionals past the second.
 */
export function parseReportArgs(argv) {
  const { tokens } = parseArgs({ args: argv, strict: false, allowPositionals: true, tokens: true });
  const dash = tokens.find((t) => t.kind === "option-terminator");
  const [output, attempts] = tokens
    .filter((t) => t.kind === "positional" && (!dash || t.index < dash.index))
    .map((t) => t.value);
  const extra = dash ? argv.slice(dash.index + 1) : [];
  return { output, attempts, extra };
}

/** The `cargo` arguments of one report attempt. */
export function reportCommand(output, extra = []) {
  return ["llvm-cov", "report", ...extra, "--lcov", "--output-path", output];
}

function main(argv) {
  const { output, attempts: attemptsArg, extra } = parseReportArgs(argv);
  if (!output) {
    console.error("usage: llvm-cov-report.mjs <output.lcov> [max-attempts] [-- <report args>]");
    return 2;
  }
  const maxAttempts = Number.parseInt(attemptsArg ?? "4", 10);
  const cargo = process.env.CARGO || "cargo";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = spawnSync(cargo, reportCommand(output, extra), {
      encoding: "utf8",
      stdio: ["ignore", "inherit", "pipe"],
      shell: process.platform === "win32",
    });
    process.stderr.write(res.stderr ?? "");
    if (res.status === 0) return 0;
    const corrupt = corruptProfraws(res.stderr ?? "").filter((f) => existsSync(f));
    if (corrupt.length === 0) {
      console.error(`llvm-cov-report: report failed (exit ${res.status}) with no corrupt profile`);
      console.error("  to drop — not retrying.");
      return res.status || 1;
    }
    for (const f of corrupt) {
      console.error(`llvm-cov-report: dropping corrupt profile ${f} (attempt ${attempt})`);
      rmSync(f, { force: true });
    }
  }
  console.error(`llvm-cov-report: still failing after ${maxAttempts} attempts.`);
  return 1;
}

if (isMainModule(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
