#!/usr/bin/env node
// Convert the system-test harness's frontend coverage dumps to one lcov file
// (TOOL-005 follow-up, #3657).
//
// Each harness app launch writes one Istanbul coverage JSON per window
// (`window.__coverage__`, see tests/system/termihub_harness/coverage.py) into
// --in-dir. This script sums them per source file and writes lcov in the same
// shape istanbul-reports' lcovonly reporter (and so vitest) produces:
//
//   * DA   — one line per statement start line, the line's hit count being the
//            highest of its statements (istanbul-lib-coverage getLineCoverage);
//   * FN / FNDA — per function, keyed by name at its declaration line;
//   * BRDA — `<line>,<block>,<index>,<taken>` per branch arm.
//
// The frontend is instrumented before esbuild strips its types
// (scripts/internal/vite-coverage-plugin.mjs), so the locations are already
// original-source locations and no source-map remapping is needed. Source paths
// are made repo-relative (`--root` stripped, `\` → `/`) so they key the same way
// as vitest's `src/**` paths in lcov-merge.mjs.
//
// Dumps of one file from a DIFFERENT build (another `hash`) cannot be summed;
// the first build seen wins and the rest are counted as skipped.
//
// Memory (#6712): every dump carries the WHOLE instrumented frontend's maps
// (statementMap/fnMap/branchMap for every source file), and a nightly writes
// one per window per app launch, so the dumps together are many GB. Parsing
// them all up front ran the nightly out of JS heap. The dumps are therefore
// folded in one at a time: read, parse, add the counters to the single merged
// map, drop. Only the first dump's location maps are kept, so peak memory is
// about one parsed dump plus the merged map, whatever the number of dumps.
// The lcov is written one record at a time for the same reason.
//
// Usage: node istanbul-to-lcov.mjs --in-dir <dir> --out <lcov> [--root <repo>]
// Exits 0 with no output file when --in-dir holds no dumps. Exits 1 when it
// holds dumps but none could be read or none held any file coverage, so a
// broken frontend half can never pass as "nothing to do".
import { closeSync, existsSync, openSync, readdirSync, readFileSync, writeSync } from "node:fs";
import path from "node:path";
import { normalizePath } from "./lcov-merge.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { parseCliArgs } from "./cli-args.mjs";

/** Sum `counts` into `into` (both `{id: n}` or `{id: [n...]}` maps). */
function addCounts(into, counts) {
  for (const [id, n] of Object.entries(counts ?? {})) {
    if (Array.isArray(n)) {
      const prev = into[id] ?? n.map(() => 0);
      into[id] = n.map((v, i) => (prev[i] ?? 0) + (Number(v) || 0));
    } else {
      into[id] = (into[id] ?? 0) + (Number(n) || 0);
    }
  }
}

/**
 * An incremental merger of Istanbul coverage maps (`{ [path]: FileCoverage }`)
 * keyed by repo-relative path. `add(map)` folds one map in and keeps no
 * reference to its counters, so the caller can drop the map right after.
 */
export function createCoverageMerger(root) {
  const files = new Map();
  let skipped = 0;
  return {
    add(map) {
      for (const [key, fc] of Object.entries(map ?? {})) {
        if (!fc || typeof fc !== "object" || !fc.statementMap) continue;
        const rel = normalizePath(fc.path ?? key, root);
        const prev = files.get(rel);
        if (!prev) {
          files.set(rel, {
            statementMap: fc.statementMap,
            fnMap: fc.fnMap ?? {},
            branchMap: fc.branchMap ?? {},
            hash: fc.hash,
            s: { ...fc.s },
            f: { ...fc.f },
            b: Object.fromEntries(Object.entries(fc.b ?? {}).map(([k, v]) => [k, [...v]])),
          });
          continue;
        }
        if (prev.hash !== undefined && fc.hash !== undefined && prev.hash !== fc.hash) {
          skipped += 1;
          continue;
        }
        addCounts(prev.s, fc.s);
        addCounts(prev.f, fc.f);
        addCounts(prev.b, fc.b);
      }
    },
    result() {
      return { files, skipped };
    },
  };
}

/**
 * Merge a list of Istanbul coverage maps into one, keyed by repo-relative
 * path. Returns `{ files, skipped }`.
 */
export function mergeCoverageMaps(maps, root) {
  const merger = createCoverageMerger(root);
  for (const map of maps) merger.add(map);
  return merger.result();
}

/** Per-line hit counts: the max over the statements starting on each line. */
export function lineCoverage(fc) {
  const lines = new Map();
  for (const [id, count] of Object.entries(fc.s)) {
    const loc = fc.statementMap[id];
    if (!loc) continue;
    const line = loc.start.line;
    const prev = lines.get(line);
    if (prev === undefined || prev < count) lines.set(line, count);
  }
  return new Map([...lines].sort((a, b) => a[0] - b[0]));
}

/** The lcov lines of one file's record (`TN:` … `end_of_record`). */
export function lcovRecord(rel, fc) {
  const out = ["TN:", `SF:${rel}`];
  const fns = Object.entries(fc.fnMap);
  for (const [, meta] of fns) {
    const decl = meta.decl ?? meta.loc;
    out.push(`FN:${decl.start.line},${meta.name}`);
  }
  out.push(`FNF:${fns.length}`, `FNH:${fns.filter(([id]) => (fc.f[id] ?? 0) > 0).length}`);
  for (const [id, meta] of fns) out.push(`FNDA:${fc.f[id] ?? 0},${meta.name}`);
  const lines = lineCoverage(fc);
  for (const [line, n] of lines) out.push(`DA:${line},${n}`);
  out.push(`LF:${lines.size}`, `LH:${[...lines.values()].filter((n) => n > 0).length}`);
  let brf = 0;
  let brh = 0;
  for (const [id, arms] of Object.entries(fc.b)) {
    const meta = fc.branchMap[id];
    if (!meta) continue;
    arms.forEach((taken, i) => {
      out.push(`BRDA:${meta.loc.start.line},${id},${i},${taken}`);
      brf += 1;
      if (taken > 0) brh += 1;
    });
  }
  out.push(`BRF:${brf}`, `BRH:${brh}`, "end_of_record");
  return out;
}

/** Merged files in output order (sorted by repo-relative path). */
function sortedFiles(files) {
  return [...files].sort((a, b) => a[0].localeCompare(b[0]));
}

/** Serialize merged file coverage to lcov text. */
export function toLcov(files) {
  const out = [];
  for (const [rel, fc] of sortedFiles(files)) out.push(...lcovRecord(rel, fc));
  return out.length > 0 ? out.join("\n") + "\n" : "";
}

/** Write merged file coverage as lcov to `outPath`, one record at a time. */
export function writeLcov(files, outPath) {
  const fd = openSync(outPath, "w");
  try {
    for (const [rel, fc] of sortedFiles(files)) {
      writeSync(fd, lcovRecord(rel, fc).join("\n") + "\n");
    }
  } finally {
    closeSync(fd);
  }
}

/** The `*.json` dump names in `dir`, sorted; `[]` when it does not exist. */
export function listDumps(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort();
}

/**
 * Fold every `*.json` dump in `dir` into one merged map, ONE DUMP AT A TIME
 * (see the header: holding them all ran the nightly out of heap, #6712). A
 * malformed dump is reported and skipped. Returns
 * `{ files, skipped, dumps, unreadable }`: `dumps` = dumps merged.
 */
export function mergeDumpDir(dir, root, log = console.warn) {
  const merger = createCoverageMerger(root);
  let dumps = 0;
  let unreadable = 0;
  for (const name of listDumps(dir)) {
    let map;
    try {
      map = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
    } catch (e) {
      unreadable += 1;
      log(`istanbul-to-lcov: skipping unreadable dump ${name}: ${e.message}`);
      continue;
    }
    merger.add(map);
    dumps += 1;
  }
  return { ...merger.result(), dumps, unreadable };
}

/**
 * Read every `*.json` dump in `dir` (a malformed one is reported and skipped).
 * Holds them all in memory: for small inputs and tests only; the CLI uses
 * `mergeDumpDir`.
 */
export function readDumps(dir, log = console.warn) {
  const maps = [];
  for (const name of listDumps(dir)) {
    try {
      maps.push(JSON.parse(readFileSync(path.join(dir, name), "utf8")));
    } catch (e) {
      log(`istanbul-to-lcov: skipping unreadable dump ${name}: ${e.message}`);
    }
  }
  return maps;
}

export function parseArgs(argv) {
  const { values } = parseCliArgs(argv, {
    options: {
      "in-dir": { type: "string" },
      out: { type: "string" },
      root: { type: "string" },
    },
    unknown: (arg) => `bad argument: ${arg}`,
  });
  const opts = {};
  if (values["in-dir"] !== undefined) opts.inDir = values["in-dir"];
  if (values.out !== undefined) opts.out = values.out;
  if (values.root !== undefined) opts.root = values.root;
  if (!opts.inDir || !opts.out) throw new Error("--in-dir and --out are required");
  return opts;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`istanbul-to-lcov: ${e.message}`);
    console.error("usage: istanbul-to-lcov.mjs --in-dir <dir> --out <lcov> [--root <repo>]");
    return 2;
  }
  if (listDumps(opts.inDir).length === 0) {
    console.log(`istanbul-to-lcov: no coverage dumps in ${opts.inDir}; nothing written.`);
    return 0;
  }
  const root = opts.root ?? process.cwd();
  const { files, skipped, dumps, unreadable } = mergeDumpDir(opts.inDir, root);
  if (files.size === 0) {
    console.error(
      `istanbul-to-lcov: ${dumps} dump(s) read, ${unreadable} unreadable, but no file ` +
        `coverage in ${opts.inDir}; nothing written.`
    );
    return 1;
  }
  writeLcov(files, opts.out);
  console.log(
    `istanbul-to-lcov: ${dumps} dump(s), ${files.size} file(s) -> ${opts.out}` +
      (unreadable > 0 ? ` (${unreadable} unreadable dump(s) skipped)` : "") +
      (skipped > 0 ? ` (${skipped} record(s) from a different build skipped)` : "")
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
