// @vitest-environment node
import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createCoverageMerger,
  lineCoverage,
  listDumps,
  mergeCoverageMaps,
  mergeDumpDir,
  parseArgs,
  readDumps,
  toLcov,
  writeLcov,
} from "./istanbul-to-lcov.mjs";
import { mergeCoverage, parseLcov } from "./lcov-merge.mjs";

const ROOT = "/home/runner/work/termiHub/termiHub";
const SCRIPT = fileURLToPath(new URL("./istanbul-to-lcov.mjs", import.meta.url));

const loc = (line, col = 0) => ({ start: { line, column: col }, end: { line, column: col + 5 } });

function fileCov(counts = {}, { hash = "h1", file = "src/a.ts" } = {}) {
  return {
    [`${ROOT}/${file}`]: {
      path: `${ROOT}/${file}`,
      hash,
      statementMap: { 0: loc(1), 1: loc(2), 2: loc(2, 10), 3: loc(5) },
      fnMap: { 0: { name: "go", decl: loc(1), loc: loc(1), line: 1 } },
      branchMap: { 0: { loc: loc(2), type: "if", locations: [loc(2), loc(2)], line: 2 } },
      s: { 0: 1, 1: 0, 2: 3, 3: 0, ...counts.s },
      f: { 0: 1, ...counts.f },
      b: { 0: [0, 1], ...counts.b },
    },
  };
}

describe("lineCoverage", () => {
  it("takes the highest statement count per start line", () => {
    const { files } = mergeCoverageMaps([fileCov()], ROOT);
    expect([...lineCoverage(files.get("src/a.ts"))]).toEqual([
      [1, 1],
      [2, 3],
      [5, 0],
    ]);
  });
});

describe("mergeCoverageMaps", () => {
  it("sums hits across dumps of the same build, keyed repo-relative", () => {
    const { files, skipped } = mergeCoverageMaps(
      [fileCov(), fileCov({ s: { 3: 2 }, f: { 0: 4 }, b: { 0: [2, 0] } })],
      ROOT
    );
    expect(skipped).toBe(0);
    const fc = files.get("src/a.ts");
    expect(fc.s).toEqual({ 0: 2, 1: 0, 2: 6, 3: 2 });
    expect(fc.f).toEqual({ 0: 5 });
    expect(fc.b).toEqual({ 0: [2, 1] });
  });

  it("does not mutate its inputs", () => {
    const a = fileCov();
    mergeCoverageMaps([a, fileCov()], ROOT);
    expect(a[`${ROOT}/src/a.ts`].s[0]).toBe(1);
    expect(a[`${ROOT}/src/a.ts`].b[0]).toEqual([0, 1]);
  });

  it("skips a dump of the same file from a different build", () => {
    const { files, skipped } = mergeCoverageMaps(
      [fileCov(), fileCov({ s: { 3: 9 } }, { hash: "h2" })],
      ROOT
    );
    expect(skipped).toBe(1);
    expect(files.get("src/a.ts").s[3]).toBe(0);
  });

  it("normalizes Windows paths", () => {
    const win = {
      "C:\\r\\src\\w.ts": { ...fileCov()[`${ROOT}/src/a.ts`], path: "C:\\r\\src\\w.ts" },
    };
    const { files } = mergeCoverageMaps([win], "C:\\r");
    expect([...files.keys()]).toEqual(["src/w.ts"]);
  });
});

describe("createCoverageMerger", () => {
  it("folds maps in one at a time to the same result as mergeCoverageMaps", () => {
    const inputs = [fileCov(), fileCov({ s: { 3: 2 } }), fileCov({}, { file: "src/b.ts" })];
    const merger = createCoverageMerger(ROOT);
    for (const m of inputs) merger.add(m);
    const { files, skipped } = merger.result();
    const batch = mergeCoverageMaps(inputs, ROOT);
    expect(skipped).toBe(batch.skipped);
    expect(toLcov(files)).toBe(toLcov(batch.files));
  });

  it("keeps no reference to a later map's counters", () => {
    const merger = createCoverageMerger(ROOT);
    merger.add(fileCov());
    const later = fileCov({ b: { 0: [5, 5] } });
    merger.add(later);
    later[`${ROOT}/src/a.ts`].s[0] = 999;
    later[`${ROOT}/src/a.ts`].b[0][0] = 999;
    const fc = merger.result().files.get("src/a.ts");
    expect(fc.s[0]).toBe(2);
    expect(fc.b[0]).toEqual([5, 6]);
  });
});

describe("mergeDumpDir", () => {
  it("merges a directory dump by dump and counts unreadable ones", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "i2l-"));
    writeFileSync(path.join(dir, "a.json"), JSON.stringify(fileCov()));
    writeFileSync(path.join(dir, "b.json"), JSON.stringify(fileCov({ s: { 3: 1 } })));
    writeFileSync(path.join(dir, "c.json"), "{");
    writeFileSync(path.join(dir, "notes.txt"), "ignored");
    const logs = [];
    const res = mergeDumpDir(dir, ROOT, (m) => logs.push(m));
    expect(res.dumps).toBe(2);
    expect(res.unreadable).toBe(1);
    expect(logs).toHaveLength(1);
    expect(res.files.get("src/a.ts").s).toEqual({ 0: 2, 1: 0, 2: 6, 3: 1 });
    expect(listDumps(dir)).toEqual(["a.json", "b.json", "c.json"]);
  });

  it("is empty for a missing directory", () => {
    const res = mergeDumpDir(path.join(tmpdir(), "i2l-does-not-exist-6712"), ROOT);
    expect(res).toMatchObject({ dumps: 0, unreadable: 0, skipped: 0 });
    expect(res.files.size).toBe(0);
  });
});

describe("toLcov", () => {
  it("writes lcovonly-shaped records that lcov-merge reads back", () => {
    const { files } = mergeCoverageMaps([fileCov()], ROOT);
    const text = toLcov(files);
    expect(text).toBe(
      [
        "TN:",
        "SF:src/a.ts",
        "FN:1,go",
        "FNF:1",
        "FNH:1",
        "FNDA:1,go",
        "DA:1,1",
        "DA:2,3",
        "DA:5,0",
        "LF:3",
        "LH:2",
        "BRDA:2,0,0,0",
        "BRDA:2,0,1,1",
        "BRF:2",
        "BRH:1",
        "end_of_record",
        "",
      ].join("\n")
    );
    const parsed = parseLcov(text);
    expect(parsed.get("src/a.ts").totals).toMatchObject({ LF: 3, LH: 2 });
  });

  it("only raises lines the unit report already counts when overlaid", () => {
    const base = parseLcov("TN:\nSF:src/a.ts\nDA:1,0\nDA:5,0\nLF:2\nLH:0\nend_of_record\n");
    const { files } = mergeCoverageMaps([fileCov({ s: { 3: 1 } })], ROOT);
    const { stats } = mergeCoverage(base, parseLcov(toLcov(files)));
    expect(stats.newlyCoveredLines).toBe(2); // lines 1 and 5; line 2 is not in the base
  });

  it("is empty for no files", () => {
    expect(toLcov(new Map())).toBe("");
  });

  it("matches what writeLcov streams to disk", () => {
    const { files } = mergeCoverageMaps([fileCov(), fileCov({}, { file: "src/b.ts" })], ROOT);
    const out = path.join(mkdtempSync(path.join(tmpdir(), "i2l-")), "w.lcov");
    writeLcov(files, out);
    expect(readFileSync(out, "utf8")).toBe(toLcov(files));
  });
});

describe("CLI", () => {
  it("converts a directory of dumps and skips a corrupt one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "i2l-"));
    const dumps = path.join(dir, "frontend");
    mkdirSync(dumps);
    writeFileSync(path.join(dumps, "a.json"), JSON.stringify(fileCov()));
    writeFileSync(path.join(dumps, "b.json"), JSON.stringify(fileCov({ s: { 3: 1 } })));
    writeFileSync(path.join(dumps, "broken.json"), "{");
    const out = path.join(dir, "frontend.lcov");
    const stdout = execFileSync("node", [SCRIPT, "--in-dir", dumps, "--out", out, "--root", ROOT], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(stdout).toContain("2 dump(s), 1 file(s)");
    expect(stdout).toContain("1 unreadable dump(s) skipped");
    expect(readFileSync(out, "utf8")).toContain("DA:5,1");
  });

  it("writes nothing and exits 0 when there are no dumps", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "i2l-"));
    const out = path.join(dir, "x.lcov");
    execFileSync("node", [SCRIPT, "--in-dir", path.join(dir, "missing"), "--out", out]);
    expect(existsSync(out)).toBe(false);
    expect(readDumps(path.join(dir, "missing"))).toEqual([]);
  });

  it("exits 1 and writes nothing when dumps exist but none is usable (#6712)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "i2l-"));
    const dumps = path.join(dir, "frontend");
    mkdirSync(dumps);
    writeFileSync(path.join(dumps, "broken.json"), "{");
    writeFileSync(path.join(dumps, "empty.json"), "{}");
    const out = path.join(dir, "frontend.lcov");
    const res = spawnSync("node", [SCRIPT, "--in-dir", dumps, "--out", out], {
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("no file coverage");
    expect(existsSync(out)).toBe(false);
  });

  it("requires --in-dir and --out", () => {
    expect(() => parseArgs(["--in-dir", "x"])).toThrow(/required/);
    expect(() => parseArgs(["--bogus", "x"])).toThrow(/bad argument/);
  });
});

describe("parseArgs argv handling (#7563)", () => {
  it("accepts --flag=value and keeps the last repeated value", () => {
    expect(parseArgs(["--in-dir=i", "--out", "o", "--root", "r", "--out", "o2"])).toEqual({
      inDir: "i",
      out: "o2",
      root: "r",
    });
  });

  it("keeps its wording for unknown flags, positionals and missing values", () => {
    expect(() => parseArgs(["--bogus", "x"])).toThrow("bad argument: --bogus");
    expect(() => parseArgs(["stray"])).toThrow("bad argument: stray");
    expect(() => parseArgs(["--in-dir", "i", "--out"])).toThrow("bad argument: --out");
  });
});
