// Opt-in Istanbul instrumentation of the frontend for the Python bridge harness
// (#3657). app/vite.config.ts calls `coveragePlugins()`.
//
// OFF BY DEFAULT, and off means absent: unless TERMIHUB_FRONTEND_COVERAGE=1 is
// set, `coveragePlugins()` returns an empty list and istanbul-lib-instrument is
// never even imported, so dev and release builds are byte-for-byte what they
// were. Only `scripts/internal/harness-coverage.sh env` sets it, for a
// system-test app build; in CI only the nightly system-integration Linux leg.
//
// When on, every frontend source file vitest measures (app/src/**/*.{ts,tsx} minus
// tests, app/src/test/**, *.d.ts and app/src/main.tsx, mirroring app/vitest.config.ts) is
// instrumented BEFORE esbuild strips its types (`enforce: "pre"`). Babel parses
// the TypeScript directly, so every statement, function and branch location in
// `window.__coverage__` is already an original-source location: no source-map
// remapping step is needed when the harness's dump is converted to lcov
// (scripts/internal/istanbul-to-lcov.mjs).
//
// `coverageGlobalScope: "globalThis"` with `coverageGlobalScopeFunc: false`
// keeps the instrumented code free of `new Function(...)`, which the app's CSP
// (no 'unsafe-eval') would block.
//
// BUILD MEMORY (#7223). Istanbul embeds each file's whole coverage map
// (statementMap, fnMap, branchMap: a start/end line+column object for every
// statement, function and branch) as a pretty-printed object literal. Over
// the ~1,300 bundled app/src/ modules that literal is ~32 MB of the ~45 MB of
// instrumented code (the plain source is ~9 MB), and Rollup keeps an AST of
// every module for the whole build, so the literal alone cost millions of AST
// nodes: the build peaked at 4.2-4.3 GiB of heap and needed a 6 GB limit.
// `compactCoverageData` rewrites the literal to `JSON.parse("...")`, a single
// string node per module. The runtime `window.__coverage__` is the same data (the harness
// reads it as JSON anyway), and every instrumented module is still
// instrumented, so the harness measures exactly what it measured before.
// Modules with nothing to measure (type-only or re-export-only files) are left
// untouched (`hasMeasurableCode`): they carry no lines, so they add nothing to
// the unified report, whose denominator comes from the unit lcov. With both,
// the build fits the normal 4 GB heap (~3.2 GiB peak; vite-build.mjs).
import { createHash } from "node:crypto";
import path from "node:path";

/** The env flag that turns instrumentation on. */
export const COVERAGE_ENV = "TERMIHUB_FRONTEND_COVERAGE";

/** True only for an explicit opt-in value. */
export function coverageEnabled(env = process.env) {
  return ["1", "true", "TRUE", "yes"].includes(env[COVERAGE_ENV] ?? "");
}

/**
 * Whether module `id` is a frontend source file the unit coverage also
 * measures. Virtual modules, query-suffixed ids and node_modules are skipped.
 */
export function shouldInstrument(id, root) {
  if (!id || id.startsWith("\0") || id.includes("?")) return false;
  const rel = path.relative(root, id).split(path.sep).join("/");
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  if (!rel.startsWith("app/src/")) return false;
  if (!/\.(ts|tsx)$/.test(rel)) return false;
  if (rel.endsWith(".d.ts")) return false;
  if (/\.test\.(ts|tsx)$/.test(rel)) return false;
  if (rel.startsWith("app/src/test/")) return false;
  if (rel === "app/src/main.tsx") return false;
  return true;
}

/** Babel parser plugins for a file: TypeScript always, JSX only for .tsx. */
export function parserPluginsFor(id, defaults) {
  const extra = id.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"];
  return [...defaults, ...extra];
}

/** Instrumenter options shared by both parser flavours. */
export function instrumenterOptions(parserPlugins) {
  return {
    coverageVariable: "__coverage__",
    coverageGlobalScope: "globalThis",
    coverageGlobalScopeFunc: false,
    esModules: true,
    compact: false,
    preserveComments: true,
    produceSourceMap: true,
    autoWrap: true,
    parserPlugins,
  };
}

/**
 * Whether an instrumented file has anything to measure: at least one
 * statement, function or branch. A type-only or re-export-only module has
 * none, and its instrumented form would only add an empty coverage function.
 */
export function hasMeasurableCode(fileCoverage) {
  if (!fileCoverage) return false;
  return ["statementMap", "fnMap", "branchMap"].some(
    (key) => Object.keys(fileCoverage[key] ?? {}).length > 0
  );
}

const COVERAGE_DATA_DECL = "var coverageData = ";
const COVERAGE_DATA_END = /\}(?=;\s*var coverage = global\[gcv\])/g;

/**
 * Replace the coverage-map object literal Istanbul put at the top of `code`
 * with `JSON.parse("...")` of the same data.
 *
 * `fileCoverage` is `instrumenter.lastFileCoverage()`. Istanbul strips
 * `_coverageSchema` and `hash` from it after printing the literal, so both are
 * read back from the literal and the data is accepted only if its SHA-1
 * reproduces Istanbul's own hash: anything else (a different Istanbul output
 * layout, a file Istanbul skipped) returns `code` unchanged, which still
 * works, only with the larger literal.
 *
 * The replacement keeps the literal's line count (it is padded with
 * newlines), and everything after the literal starts on a fresh line, so the
 * instrumenter's source map stays valid for all of the module's own code.
 */
export function compactCoverageData(code, fileCoverage) {
  if (!fileCoverage) return code;
  const decl = code.indexOf(COVERAGE_DATA_DECL);
  if (decl === -1) return code;
  const start = decl + COVERAGE_DATA_DECL.length;
  if (code[start] !== "{") return code;
  COVERAGE_DATA_END.lastIndex = start;
  const close = COVERAGE_DATA_END.exec(code);
  if (!close) return code;
  const end = close.index + 1;
  const literal = code.slice(start, end);

  const hash = /\bhash: "([0-9a-f]{40})"\s*\}$/.exec(literal)?.[1];
  const schema = /\b_coverageSchema: "([0-9a-f]+)"/.exec(literal)?.[1];
  if (!hash || !schema) return code;
  const withSchema = { ...fileCoverage, _coverageSchema: schema };
  const digest = createHash("sha1").update(JSON.stringify(withSchema)).digest("hex");
  if (digest !== hash) return code;

  const json = JSON.stringify({ ...withSchema, hash });
  const newlines = "\n".repeat(literal.split("\n").length - 1);
  return `${code.slice(0, start)}JSON.parse(${JSON.stringify(json)})${newlines}${code.slice(end)}`;
}

/** The Vite plugin, given the loaded istanbul-lib-instrument module. */
export function istanbulPlugin(instrumentLib, root) {
  const { createInstrumenter, defaultOpts } = instrumentLib;
  const defaults = defaultOpts?.parserPlugins ?? [];
  const instrumenters = {
    ts: createInstrumenter(instrumenterOptions(parserPluginsFor("x.ts", defaults))),
    tsx: createInstrumenter(instrumenterOptions(parserPluginsFor("x.tsx", defaults))),
  };
  return {
    name: "termihub:istanbul-coverage",
    enforce: "pre",
    transform(code, id) {
      if (!shouldInstrument(id, root)) return null;
      const instrumenter = id.endsWith(".tsx") ? instrumenters.tsx : instrumenters.ts;
      const out = instrumenter.instrumentSync(code, id);
      const fileCoverage = instrumenter.lastFileCoverage();
      if (!hasMeasurableCode(fileCoverage)) return null;
      return {
        code: compactCoverageData(out, fileCoverage),
        map: instrumenter.lastSourceMap() ?? null,
      };
    },
  };
}

/**
 * The plugins to add to the Vite config: none unless the flag is set. The
 * instrumenter is loaded lazily so a normal build never imports it.
 */
export async function coveragePlugins(root, env = process.env) {
  if (!coverageEnabled(env)) return [];
  const mod = await import("istanbul-lib-instrument");
  const lib = mod.default ?? mod;
  console.warn(
    `[coverage] ${COVERAGE_ENV} is set: instrumenting app/src/** with Istanbul (test builds only)`
  );
  return [istanbulPlugin(lib, root)];
}
