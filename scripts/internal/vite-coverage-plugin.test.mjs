// @vitest-environment node
import { describe, it, expect } from "vitest";
import path from "node:path";
import * as instrumentLib from "istanbul-lib-instrument";
import { transformWithEsbuild } from "vite";
import {
  COVERAGE_ENV,
  coverageEnabled,
  compactCoverageData,
  coveragePlugins,
  hasMeasurableCode,
  instrumenterOptions,
  istanbulPlugin,
  parserPluginsFor,
  shouldInstrument,
} from "./vite-coverage-plugin.mjs";
import { mergeCoverageMaps, toLcov } from "./istanbul-to-lcov.mjs";

const ROOT = path.resolve("/repo");
const at = (rel) => path.join(ROOT, ...rel.split("/"));

describe("coverageEnabled / coveragePlugins", () => {
  it("is off unless the flag is explicitly set", async () => {
    expect(coverageEnabled({})).toBe(false);
    expect(coverageEnabled({ [COVERAGE_ENV]: "" })).toBe(false);
    expect(coverageEnabled({ [COVERAGE_ENV]: "0" })).toBe(false);
    expect(coverageEnabled({ [COVERAGE_ENV]: "1" })).toBe(true);
    expect(await coveragePlugins(ROOT, {})).toEqual([]);
  });

  it("returns the instrumenting plugin when on", async () => {
    const plugins = await coveragePlugins(ROOT, { [COVERAGE_ENV]: "1" });
    expect(plugins.map((p) => [p.name, p.enforce])).toEqual([
      ["termihub:istanbul-coverage", "pre"],
    ]);
  });
});

describe("shouldInstrument", () => {
  it("takes exactly the files vitest measures", () => {
    expect(shouldInstrument(at("app/src/App.tsx"), ROOT)).toBe(true);
    expect(shouldInstrument(at("app/src/utils/x.ts"), ROOT)).toBe(true);
    expect(shouldInstrument(at("app/src/utils/x.test.ts"), ROOT)).toBe(false);
    expect(shouldInstrument(at("app/src/App.test.tsx"), ROOT)).toBe(false);
    expect(shouldInstrument(at("app/src/test/setup.ts"), ROOT)).toBe(false);
    expect(shouldInstrument(at("app/src/types/x.d.ts"), ROOT)).toBe(false);
    expect(shouldInstrument(at("app/src/main.tsx"), ROOT)).toBe(false);
    expect(shouldInstrument(at("app/src/styles/a.css"), ROOT)).toBe(false);
    expect(shouldInstrument(at("node_modules/x/src/a.ts"), ROOT)).toBe(false);
    expect(shouldInstrument(path.resolve("/elsewhere/src/a.ts"), ROOT)).toBe(false);
    expect(shouldInstrument(`${at("app/src/a.ts")}?worker`, ROOT)).toBe(false);
    expect(shouldInstrument("\0virtual:src/a.ts", ROOT)).toBe(false);
  });

  it("parses JSX only in .tsx files", () => {
    expect(parserPluginsFor("a.ts", ["x"])).toEqual(["x", "typescript"]);
    expect(parserPluginsFor("a.tsx", ["x"])).toEqual(["x", "typescript", "jsx"]);
  });
});

describe("istanbulPlugin", () => {
  const plugin = istanbulPlugin(instrumentLib, ROOT);

  it("leaves files outside the measured set untouched", () => {
    expect(plugin.transform("export const a = 1;", at("app/src/a.test.ts"))).toBeNull();
  });

  it("leaves modules with nothing to measure uninstrumented", () => {
    const typesOnly = "export type A = { n: number };\nexport interface B { a: A }\n";
    expect(plugin.transform(typesOnly, at("app/src/types/a.ts"))).toBeNull();
    expect(plugin.transform("export const a = 1;\n", at("app/src/a.ts"))).not.toBeNull();
  });

  it("embeds the coverage map as JSON.parse, not an object literal (#7223)", () => {
    const out = plugin.transform(
      "export const f = (a: number) => (a ? 1 : 2);\n",
      at("app/src/f.ts")
    );
    expect(out.code).toMatch(/var coverageData = JSON\.parse\("/);
    expect(out.code).not.toContain("statementMap: {");
  });

  it("instruments TSX without needing eval (CSP)", () => {
    const src = "export function A(p: { n: number }) {\n  return <b>{p.n}</b>;\n}\n";
    const out = plugin.transform(src, at("app/src/A.tsx"));
    expect(out.code).toContain("__coverage__");
    expect(out.code).not.toContain("new Function");
    expect(out.map).toBeTruthy();
  });

  it("records original-source lines through the esbuild type strip", async () => {
    const id = at("app/src/math.ts");
    const src = [
      "type N = number;", // 1
      "export function pick(a: N, b: N): N {", // 2
      "  if (a > b) {", // 3
      "    return a;", // 4
      "  }", // 5
      "  return b;", // 6
      "}", // 7
      "pick(1, 2);", // 8
      "",
    ].join("\n");
    const instrumented = plugin.transform(src, id);
    const js = await transformWithEsbuild(instrumented.code, id, { format: "cjs", loader: "ts" });
    const scope = {};
    new Function("globalThis", "exports", "module", js.code)(scope, {}, {});

    const { files } = mergeCoverageMaps([scope.__coverage__], ROOT);
    const lcov = toLcov(files);
    expect(lcov).toContain("SF:app/src/math.ts");
    expect(lcov).toContain("DA:3,1");
    expect(lcov).toContain("DA:4,0");
    expect(lcov).toContain("DA:6,1");
    expect(lcov).toContain("DA:8,1");
    expect(lcov).toContain("FNDA:1,pick");
    expect(lcov).toMatch(/BRDA:3,0,0,0\nBRDA:3,0,1,1/);
  });
});

/** Instrument `src` the way the plugin does, but return the raw Istanbul output too. */
function instrumentRaw(src, id) {
  const instrumenter = instrumentLib.createInstrumenter(
    instrumenterOptions(parserPluginsFor(id, instrumentLib.defaultOpts?.parserPlugins ?? []))
  );
  const code = instrumenter.instrumentSync(src, id);
  return { code, fileCoverage: instrumenter.lastFileCoverage() };
}

/** Run instrumented TypeScript and return its JSON-serialized `__coverage__`. */
async function runCoverage(code, id) {
  const js = await transformWithEsbuild(code, id, { format: "cjs", loader: "ts" });
  const scope = {};
  new Function("globalThis", "exports", "module", js.code)(scope, {}, {});
  return JSON.parse(JSON.stringify(scope.__coverage__));
}

describe("hasMeasurableCode", () => {
  it("is true when the file has a statement, function or branch", () => {
    const one = { 0: {} };
    expect(hasMeasurableCode({ statementMap: one, fnMap: {}, branchMap: {} })).toBe(true);
    expect(hasMeasurableCode({ statementMap: {}, fnMap: one, branchMap: {} })).toBe(true);
    expect(hasMeasurableCode({ statementMap: {}, fnMap: {}, branchMap: one })).toBe(true);
  });

  it("is false for an empty or missing coverage map", () => {
    expect(hasMeasurableCode({ statementMap: {}, fnMap: {}, branchMap: {} })).toBe(false);
    expect(hasMeasurableCode({})).toBe(false);
    expect(hasMeasurableCode(null)).toBe(false);
    expect(hasMeasurableCode(undefined)).toBe(false);
  });

  it("is false for a type-only module and a re-export-only module", () => {
    const types = instrumentRaw("export type A = number;\n", at("app/src/t.ts"));
    expect(hasMeasurableCode(types.fileCoverage)).toBe(false);
    const barrel = instrumentRaw('export { a } from "./a";\n', at("app/src/index.ts"));
    expect(hasMeasurableCode(barrel.fileCoverage)).toBe(false);
  });
});

describe("compactCoverageData", () => {
  const id = at("app/src/branchy.tsx");
  const src = [
    "export function pick(a: number, b?: string) {",
    "  const s = b ?? 'x';",
    "  if (a > 1) return <i>{s}</i>;",
    "  return a && s ? s.length : 0;",
    "}",
    "pick(2); pick(0, 'q');",
    "",
  ].join("\n");
  const raw = instrumentRaw(src, id);
  const compact = compactCoverageData(raw.code, raw.fileCoverage);

  it("replaces the coverage-map literal with JSON.parse", () => {
    expect(compact).not.toBe(raw.code);
    expect(compact).toMatch(/var coverageData = JSON\.parse\("/);
    expect(compact).not.toContain("statementMap: {");
    expect(compact.length).toBeLessThan(raw.code.length);
  });

  it("keeps the line count and every line after the literal", () => {
    const rawLines = raw.code.split("\n");
    const compactLines = compact.split("\n");
    expect(compactLines).toHaveLength(rawLines.length);
    const tail = rawLines.findIndex((l) => l.includes("var coverage = global[gcv]"));
    expect(compactLines.slice(tail)).toEqual(rawLines.slice(tail));
  });

  it("produces exactly the same runtime coverage as the literal", async () => {
    const run = async (code) => {
      const js = await transformWithEsbuild(code, id, {
        format: "cjs",
        loader: "tsx",
        jsx: "transform",
        jsxFactory: "h",
      });
      const scope = {};
      new Function("globalThis", "exports", "module", "h", js.code)(scope, {}, {}, () => null);
      return JSON.parse(JSON.stringify(scope.__coverage__));
    };
    const before = await run(raw.code);
    const after = await run(compact);
    expect(after).toEqual(before);
    expect(Object.values(after[id].s).some((n) => n > 0)).toBe(true);
    expect(after[id].hash).toMatch(/^[0-9a-f]{40}$/);
    expect(after[id]._coverageSchema).toBeTruthy();
  });

  it("returns the code unchanged when the data does not match Istanbul's hash", () => {
    const tampered = { ...raw.fileCoverage, path: "/somewhere/else.ts" };
    expect(compactCoverageData(raw.code, tampered)).toBe(raw.code);
  });

  it("returns the code unchanged without coverage data or a literal", () => {
    expect(compactCoverageData(raw.code, null)).toBe(raw.code);
    expect(compactCoverageData("export const a = 1;\n", raw.fileCoverage)).toBe(
      "export const a = 1;\n"
    );
  });

  it("still yields the same lcov through the harness converter", async () => {
    const tsId = at("app/src/plain.ts");
    const plain = instrumentRaw("export const f = (n: number) => (n > 0 ? n : -n);\nf(1);\n", tsId);
    const lcov = async (code) =>
      toLcov(mergeCoverageMaps([await runCoverage(code, tsId)], ROOT).files);
    expect(await lcov(compactCoverageData(plain.code, plain.fileCoverage))).toBe(
      await lcov(plain.code)
    );
  });
});
