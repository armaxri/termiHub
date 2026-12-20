#!/usr/bin/env node
// Coverage ratchet — fail-on-decrease gate against a committed baseline
// (#3740).
//
// Reads the UNIT-test lcov tracefiles that scripts/coverage.sh produces (the
// vitest frontend report and the cargo-llvm-cov Rust report), computes the line
// coverage of each gated component, and compares it with
// scripts/internal/coverage-baseline.json:
//
//   frontend       app/src/**            (vitest/v8)
//   core           crates/core/**           (cargo-llvm-cov)
//   agent          crates/agent/**
//   src-tauri      app/src-tauri/**
//   plugin-runner  crates/plugin-runner/**  (the plugin sandbox, IPC and loader; #4341;
//                                     not its test-only fake-runner/)
//   plugin-api     crates/plugin-api/**     (the frozen plugin ABI; #4341)
//   rdp-sidecar    crates/rdp-sidecar/**    (outside the workspace: its own llvm-cov
//                                     pass in coverage.sh; #4341)
//   unified        every record in the unit lcovs (incl. vendor, examples, ...)
//
// A component without a baseline value for the platform is reported but not
// gated, so a new component starts gating once its baseline is recorded.
//
// A component fails when its line % drops more than `tolerance` percentage
// points below its baseline. The nightly integration overlay is
// deliberately NOT gated: whether a fresh integration lcov exists, and which of
// its files are stale, varies run to run, so it would make the gate flaky.
//
// Baselines are per platform (process.platform: linux / darwin / win32),
// because cfg-gated Rust code makes the numbers OS-dependent. CI grades
// `linux`; release-check grades whatever machine it runs on.
//
// Usage:
//   node scripts/internal/coverage-ratchet.mjs [--check]        (default)
//   node scripts/internal/coverage-ratchet.mjs --update [--allow-decrease]
// Options:
//   --lcov <file>        lcov to read (repeatable). Default: coverage/lcov.info,
//                        coverage-unified/rust.lcov and
//                        coverage-unified/rdp-sidecar.lcov.
//   --baseline <file>    Default: scripts/internal/coverage-baseline.json
//   --root <dir>         Repo root used to relativize SF: paths. Default: cwd.
//   --platform <name>    Baseline key. Default: process.platform.
//   --report <file>      Also write the result table (markdown) here.
//
// --update raises each component's baseline to the current value (rounded
// DOWN to 2 decimals). It never lowers one unless --allow-decrease is given,
// so an accidental bump on a worse tree cannot loosen the gate.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { isMainModule } from "./is-main-module.mjs";
import { parseCliArgs } from "./cli-args.mjs";

export const COMPONENTS = [
  "frontend",
  "core",
  "agent",
  "src-tauri",
  "plugin-runner",
  "plugin-api",
  "rdp-sidecar",
  "unified",
];
/** Repo-relative folder -> gated component (#7645: app/ and crates/ layout). */
const DIR_TO_COMPONENT = {
  "app/src": "frontend",
  "crates/core": "core",
  "crates/agent": "agent",
  "app/src-tauri": "src-tauri",
  "crates/plugin-runner": "plugin-runner",
  "crates/plugin-api": "plugin-api",
  "crates/rdp-sidecar": "rdp-sidecar",
};
/**
 * Test-only code inside a gated folder, counted in `unified` only. The fake
 * plugin runner is a scripted stand-in the core plugin tests build into their
 * own scratch target and spawn, so llvm-cov never sees it run: gating it made
 * every line a test fixture gained read as lost plugin-runner coverage.
 */
const TEST_ONLY_PREFIXES = ["crates/plugin-runner/fake-runner/"];
export const DEFAULT_TOLERANCE = 0.25;
/** What scripts/coverage.sh / coverage.cmd write: frontend, workspace Rust, RDP sidecar. */
export const DEFAULT_LCOVS = [
  "coverage/lcov.info",
  "coverage-unified/rust.lcov",
  "coverage-unified/rdp-sidecar.lcov",
];

/** Map an lcov SF: path to its gated component (or null: unified only). */
export function componentFor(sfPath, root) {
  const norm = (p) => p.replace(/\\/g, "/");
  let p = norm(sfPath);
  const r = norm(root).replace(/\/+$/, "");
  if (r && (p.startsWith(r + "/") || p.toLowerCase().startsWith(r.toLowerCase() + "/"))) {
    p = p.slice(r.length + 1);
  }
  if (p.startsWith("/") || /^[A-Za-z]:\//.test(p)) return null; // outside the repo
  if (TEST_ONLY_PREFIXES.some((prefix) => p.startsWith(prefix))) return null;
  const [top, second] = p.split("/");
  return DIR_TO_COMPONENT[`${top}/${second}`] ?? null;
}

/** Sum LF/LH per component across lcov texts. Returns { comp: {found, hit} }. */
export function tallyLcov(texts, root) {
  const totals = Object.fromEntries(COMPONENTS.map((c) => [c, { found: 0, hit: 0 }]));
  for (const text of texts) {
    let comp = null;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("SF:")) {
        comp = componentFor(line.slice(3), root);
      } else if (line.startsWith("LF:") || line.startsWith("LH:")) {
        const n = Number.parseInt(line.slice(3), 10);
        if (!Number.isFinite(n)) continue;
        const key = line.startsWith("LF:") ? "found" : "hit";
        totals.unified[key] += n;
        if (comp) totals[comp][key] += n;
      } else if (line === "end_of_record") {
        comp = null;
      }
    }
  }
  return totals;
}

/** Percentages per component; null when a component has no lines at all. */
export function percentages(totals) {
  return Object.fromEntries(
    Object.entries(totals).map(([c, { found, hit }]) => [c, found > 0 ? (hit * 100) / found : null])
  );
}

const floor2 = (x) => Math.floor(x * 100 + 1e-9) / 100;

/**
 * Compare current percentages with a platform baseline.
 * Returns { ok, rows: [{component, baseline, current, delta, status}] }.
 */
export function check(current, platformBaseline, tolerance) {
  const rows = [];
  let ok = true;
  for (const component of COMPONENTS) {
    const baseline = platformBaseline[component];
    if (baseline === undefined) continue;
    const cur = current[component];
    let status;
    if (cur === null || cur === undefined) {
      status = "MISSING";
      ok = false;
    } else if (cur < baseline - tolerance) {
      status = "FAIL";
      ok = false;
    } else if (cur >= baseline + 0.5) {
      status = "ok (raise baseline)";
    } else {
      status = "ok";
    }
    rows.push({
      component,
      baseline,
      current: cur,
      delta: cur === null || cur === undefined ? null : cur - baseline,
      status,
    });
  }
  return { ok, rows };
}

/** New platform baseline: raise-only unless allowDecrease. */
export function updatedBaseline(current, platformBaseline = {}, allowDecrease = false) {
  const next = { ...platformBaseline };
  for (const component of COMPONENTS) {
    const cur = current[component];
    if (cur === null || cur === undefined) continue;
    const measured = floor2(cur);
    const old = platformBaseline[component];
    next[component] = old === undefined || allowDecrease ? measured : Math.max(old, measured);
  }
  return next;
}

export function formatTable(rows, platform, tolerance) {
  const f = (x) => (x === null || x === undefined ? "-" : x.toFixed(2));
  const sign = (x) => (x === null ? "-" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}`);
  const lines = [
    `Coverage ratchet (platform: ${platform}, tolerance: ${tolerance} pp, line coverage)`,
    "",
    "| component | baseline % | current % | delta | status |",
    "| --- | ---: | ---: | ---: | --- |",
    ...rows.map(
      (r) =>
        `| ${r.component} | ${f(r.baseline)} | ${f(r.current)} | ${sign(r.delta)} | ${r.status} |`
    ),
  ];
  return lines.join("\n");
}

/**
 * One line naming every failing component, e.g.
 * `rdp-sidecar 78.57 → 78.00 (-0.57 pp)`. Empty when nothing failed.
 *
 * @param {{component: string, baseline: number, current: number|null, delta: number|null,
 *   status: string}[]} rows
 */
export function failureSummary(rows) {
  return rows
    .filter((r) => r.status === "FAIL" || r.status === "MISSING")
    .map((r) =>
      r.status === "MISSING"
        ? `${r.component} ${r.baseline.toFixed(2)} → no data`
        : `${r.component} ${r.baseline.toFixed(2)} → ${r.current.toFixed(2)} ` +
          `(${r.delta.toFixed(2)} pp)`
    )
    .join(", ");
}

export function parseArgs(argv) {
  const { values, tokens } = parseCliArgs(argv, {
    options: {
      check: { type: "boolean" },
      update: { type: "boolean" },
      "allow-decrease": { type: "boolean" },
      lcov: { type: "string", multiple: true },
      baseline: { type: "string" },
      root: { type: "string" },
      platform: { type: "string" },
      report: { type: "string" },
    },
    unknown: (arg) => `unknown argument: ${arg}`,
    missingValue: (flag) => `${flag} needs a value`,
  });
  // --check and --update set one mode: the last one given wins.
  const modeFlag = tokens.findLast((t) => t.name === "check" || t.name === "update");
  const lcovs = values.lcov ?? [];
  return {
    mode: modeFlag?.name ?? "check",
    lcovs: lcovs.length === 0 ? DEFAULT_LCOVS : lcovs,
    baseline: values.baseline ?? "scripts/internal/coverage-baseline.json",
    root: values.root ?? process.cwd(),
    platform: values.platform ?? process.platform,
    report: values.report ?? null,
    allowDecrease: values["allow-decrease"] ?? false,
  };
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`coverage-ratchet: ${e.message}`);
    return 2;
  }

  const missing = opts.lcovs.filter((f) => !existsSync(f));
  if (missing.length > 0) {
    console.error(`coverage-ratchet: missing lcov input(s): ${missing.join(", ")}`);
    console.error("  Run ./scripts/coverage.sh (frontend + Rust + RDP sidecar) first; the gate");
    console.error("  needs all of them.");
    return 1;
  }
  const current = percentages(
    tallyLcov(
      opts.lcovs.map((f) => readFileSync(f, "utf8")),
      opts.root
    )
  );

  const doc = existsSync(opts.baseline)
    ? JSON.parse(readFileSync(opts.baseline, "utf8"))
    : { tolerance: DEFAULT_TOLERANCE, platforms: {} };
  doc.platforms ??= {};
  const tolerance = doc.tolerance ?? DEFAULT_TOLERANCE;
  const platformBaseline = doc.platforms[opts.platform];

  if (opts.mode === "update") {
    const next = updatedBaseline(current, platformBaseline, opts.allowDecrease);
    doc.platforms[opts.platform] = next;
    writeFileSync(opts.baseline, JSON.stringify(doc, null, 2) + "\n");
    const { rows } = check(current, next, tolerance);
    console.log(formatTable(rows, opts.platform, tolerance));
    console.log(`\nBaseline for '${opts.platform}' written to ${opts.baseline} — commit it.`);
    return 0;
  }

  if (!platformBaseline) {
    console.error(
      `coverage-ratchet: FAIL — no baseline for platform '${opts.platform}' in ${opts.baseline}.`
    );
    console.error("  Record one with: ./scripts/coverage.sh --update-baseline  (then commit it)");
    return 1;
  }
  const { ok, rows } = check(current, platformBaseline, tolerance);
  const table = formatTable(rows, opts.platform, tolerance);
  console.log(table);
  if (opts.report) writeFileSync(opts.report, table + "\n");
  if (!ok) {
    const which = failureSummary(rows);
    console.error(`\ncoverage-ratchet: FAIL — ${which}`);
    console.error(
      `  Coverage dropped more than ${tolerance} pp below the '${opts.platform}' baseline.`
    );
    if (process.env.GITHUB_ACTIONS) {
      // A distinct annotation, so a ratchet drop reads differently from a broken lane.
      console.log(`::error title=Coverage ratchet drop::${which}`);
    }
    console.error("  Add tests for the new/changed code, or — if the drop is intended and");
    console.error("  justified — lower the value in the baseline file in a reviewed commit");
    console.error("  (./scripts/coverage.sh --update-baseline never lowers it on its own).");
    return 1;
  }
  const raise = rows.some((r) => r.status.startsWith("ok (raise"));
  console.log(
    raise
      ? "\ncoverage-ratchet: PASS — coverage improved; lock it in: ./scripts/coverage.sh --update-baseline"
      : "\ncoverage-ratchet: PASS"
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
