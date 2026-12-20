import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMPONENTS,
  componentFor,
  tallyLcov,
  percentages,
  check,
  updatedBaseline,
  parseArgs,
  failureSummary,
} from "./coverage-ratchet.mjs";
import { corruptProfraws, parseReportArgs, reportCommand } from "./llvm-cov-report.mjs";

const ROOT = "/home/runner/work/termiHub/termiHub";
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "coverage-ratchet.mjs");

const record = (sf, lf, lh) => ["TN:", `SF:${sf}`, `LF:${lf}`, `LH:${lh}`, "end_of_record"];
const lcov = (...records) => records.flat().join("\n") + "\n";

describe("componentFor", () => {
  it("maps repo-relative and absolute paths to their component", () => {
    expect(componentFor("app/src/App.tsx", ROOT)).toBe("frontend");
    expect(componentFor(`${ROOT}/crates/core/src/lib.rs`, ROOT)).toBe("core");
    expect(componentFor(`${ROOT}/crates/agent/src/main.rs`, ROOT)).toBe("agent");
    expect(componentFor(`${ROOT}/app/src-tauri/src/lib.rs`, ROOT)).toBe("src-tauri");
  });

  it("does not misfile nested dirs that share a component name", () => {
    expect(componentFor(`${ROOT}/crates/core/src/agent/mod.rs`, ROOT)).toBe("core");
    expect(componentFor(`${ROOT}/app/src-tauri/src/core/x.rs`, ROOT)).toBe("src-tauri");
  });

  it("gates the plugin crates and the RDP sidecar as their own components (#4341)", () => {
    expect(componentFor(`${ROOT}/crates/plugin-runner/src/runner/mod.rs`, ROOT)).toBe(
      "plugin-runner"
    );
    expect(componentFor(`${ROOT}/crates/plugin-api/src/lib.rs`, ROOT)).toBe("plugin-api");
    expect(componentFor(`${ROOT}/crates/rdp-sidecar/src/main.rs`, ROOT)).toBe("rdp-sidecar");
    expect(COMPONENTS).toEqual(
      expect.arrayContaining(["plugin-runner", "plugin-api", "rdp-sidecar", "unified"])
    );
  });

  it("returns null for ungated workspace members and paths outside the root", () => {
    expect(componentFor(`${ROOT}/crates/vendor/vnc-rs/src/lib.rs`, ROOT)).toBeNull();
    expect(componentFor(`${ROOT}/examples/echo-backend/src/lib.rs`, ROOT)).toBeNull();
    expect(componentFor("/elsewhere/core/src/lib.rs", ROOT)).toBeNull();
  });

  it("counts the test-only fake plugin runner in unified only", () => {
    expect(componentFor(`${ROOT}/crates/plugin-runner/fake-runner/src/main.rs`, ROOT)).toBeNull();
    expect(componentFor("crates/plugin-runner/fake-runner/src/main.rs", ROOT)).toBeNull();
    expect(componentFor(`${ROOT}/crates/plugin-runner/src/main.rs`, ROOT)).toBe("plugin-runner");
  });

  it("handles Windows paths", () => {
    expect(componentFor("C:\\w\\termiHub\\crates\\core\\src\\lib.rs", "C:\\w\\termiHub")).toBe(
      "core"
    );
  });
});

describe("tallyLcov / percentages", () => {
  it("sums per component and counts ungated files in unified only", () => {
    const fe = lcov(record("app/src/a.ts", 10, 5));
    const rust = lcov(
      record(`${ROOT}/crates/core/src/a.rs`, 100, 90),
      record(`${ROOT}/crates/vendor/vnc-rs/src/lib.rs`, 10, 10),
      record(`${ROOT}/crates/plugin-runner/src/loader/mod.rs`, 40, 30)
    );
    const pct = percentages(tallyLcov([fe, rust], ROOT));
    expect(pct.frontend).toBe(50);
    expect(pct.core).toBe(90);
    expect(pct["plugin-runner"]).toBe(75);
    expect(pct.agent).toBeNull();
    expect(pct["rdp-sidecar"]).toBeNull();
    expect(pct.unified).toBeCloseTo((135 * 100) / 160);
  });
});

describe("check", () => {
  const base = { frontend: 80, core: 90 };

  it("passes within the tolerance and fails beyond it", () => {
    expect(check({ frontend: 79.8, core: 90 }, base, 0.25).ok).toBe(true);
    const res = check({ frontend: 79.7, core: 90 }, base, 0.25);
    expect(res.ok).toBe(false);
    expect(res.rows.find((r) => r.component === "frontend").status).toBe("FAIL");
  });

  it("fails when a baselined component has no data", () => {
    const res = check({ frontend: 85, core: null }, base, 0.25);
    expect(res.ok).toBe(false);
    expect(res.rows.find((r) => r.component === "core").status).toBe("MISSING");
  });

  it("does not gate a component that has no baseline yet", () => {
    const res = check({ frontend: 85, core: 90, "rdp-sidecar": 10 }, base, 0.25);
    expect(res.ok).toBe(true);
    expect(res.rows.map((r) => r.component)).not.toContain("rdp-sidecar");
  });

  it("hints to raise the baseline on a clear improvement", () => {
    const res = check({ frontend: 81, core: 90 }, base, 0.25);
    expect(res.ok).toBe(true);
    expect(res.rows[0].status).toMatch(/raise baseline/);
  });
});

describe("updatedBaseline", () => {
  it("rounds down, raises, and never lowers without allowDecrease", () => {
    const cur = { frontend: 81.239, core: 89, agent: null };
    expect(updatedBaseline(cur, { frontend: 80, core: 90 })).toEqual({ frontend: 81.23, core: 90 });
    expect(updatedBaseline(cur, { core: 90 }, true)).toEqual({ frontend: 81.23, core: 89 });
  });
});

describe("parseArgs", () => {
  it("defaults to check mode on the unit lcovs coverage.sh writes", () => {
    const o = parseArgs([]);
    expect(o.mode).toBe("check");
    expect(o.lcovs).toEqual([
      "coverage/lcov.info",
      "coverage-unified/rust.lcov",
      "coverage-unified/rdp-sidecar.lcov",
    ]);
  });
  it("rejects unknown flags", () => {
    expect(() => parseArgs(["--bogus"])).toThrow(/unknown argument/);
  });
});

describe("CLI", () => {
  function setup() {
    const dir = mkdtempSync(path.join(tmpdir(), "ratchet-"));
    writeFileSync(path.join(dir, "fe.lcov"), lcov(record("app/src/a.ts", 100, 80)));
    writeFileSync(path.join(dir, "rs.lcov"), lcov(record(`${dir}/crates/core/src/a.rs`, 100, 90)));
    const run = (...args) =>
      execFileSync(
        "node",
        [
          SCRIPT,
          "--root",
          dir,
          "--platform",
          "linux",
          "--baseline",
          path.join(dir, "b.json"),
          "--lcov",
          path.join(dir, "fe.lcov"),
          "--lcov",
          path.join(dir, "rs.lcov"),
          ...args,
        ],
        { encoding: "utf8", stdio: "pipe" }
      );
    return { dir, run };
  }

  it("fails without a baseline, records one with --update, then passes", () => {
    const { dir, run } = setup();
    expect(() => run("--check")).toThrow();
    run("--update");
    const doc = JSON.parse(readFileSync(path.join(dir, "b.json"), "utf8"));
    expect(doc.platforms.linux).toMatchObject({ frontend: 80, core: 90, unified: 85 });
    expect(run("--check")).toMatch(/PASS/);
  });

  it("fails on a plugin-runner drop that the unified total would hide (#4341)", () => {
    const { dir, run } = setup();
    // A big core keeps `unified` within the tolerance when plugin-runner collapses.
    const rust = (runnerHit) =>
      lcov(
        record(`${dir}/crates/core/src/a.rs`, 10000, 9000),
        record(`${dir}/crates/plugin-runner/src/runner/mod.rs`, 100, runnerHit)
      );
    writeFileSync(path.join(dir, "rs.lcov"), rust(80));
    run("--update");
    writeFileSync(path.join(dir, "rs.lcov"), rust(60));
    let out = "";
    try {
      run("--check");
    } catch (e) {
      out = e.stdout + e.stderr;
    }
    expect(out).toMatch(/\| plugin-runner \| 80\.00 \| 60\.00 \| -20\.00 \| FAIL \|/);
    expect(out).toMatch(/\| unified \| [\d.]+ \| [\d.]+ \| -0\.\d+ \| ok \|/);
  });

  it("exits non-zero on a drop beyond the tolerance", () => {
    const { dir, run } = setup();
    run("--update");
    writeFileSync(path.join(dir, "fe.lcov"), lcov(record("app/src/a.ts", 100, 79)));
    expect(() => run("--check")).toThrow(/FAIL/);
  });
});

describe("a deliberate 1 pp drop (#5159)", () => {
  const DIRS = {
    frontend: "app/src",
    core: "crates/core",
    agent: "crates/agent",
    "src-tauri": "app/src-tauri",
    "plugin-runner": "crates/plugin-runner",
    "plugin-api": "crates/plugin-api",
    "rdp-sidecar": "crates/rdp-sidecar",
  };
  const gated = COMPONENTS.filter((c) => c !== "unified");

  it("covers every gated component", () => {
    expect(Object.keys(DIRS).sort()).toEqual([...gated].sort());
  });

  it.each(gated)("fails the gate and names %s", (component) => {
    const dir = mkdtempSync(path.join(tmpdir(), "ratchet-drop-"));
    const write = (dropped) =>
      writeFileSync(
        path.join(dir, "all.lcov"),
        lcov(...gated.map((c) => record(`${dir}/${DIRS[c]}/x.rs`, 100, c === dropped ? 79 : 80)))
      );
    const run = (...args) =>
      execFileSync(
        "node",
        [
          SCRIPT,
          "--root",
          dir,
          "--platform",
          "linux",
          "--baseline",
          path.join(dir, "b.json"),
          "--lcov",
          path.join(dir, "all.lcov"),
          ...args,
        ],
        { encoding: "utf8", stdio: "pipe", env: { ...process.env, GITHUB_ACTIONS: "true" } }
      );
    write(null);
    run("--update");
    expect(run("--check")).toMatch(/PASS/);
    write(component);
    let err;
    try {
      run("--check");
    } catch (e) {
      err = e;
    }
    expect(err?.status).toBe(1);
    expect(err.stderr).toContain(`coverage-ratchet: FAIL — ${component} 80.00 → 79.00 (-1.00 pp)`);
    expect(err.stdout).toContain(`::error title=Coverage ratchet drop::${component} 80.00`);
  });
});

describe("failureSummary", () => {
  it("lists only failing and missing rows", () => {
    const { rows } = check(
      { frontend: 80, core: null, agent: 50 },
      { frontend: 90, core: 90, agent: 50 },
      0.25
    );
    expect(failureSummary(rows)).toBe("frontend 90.00 → 80.00 (-10.00 pp), core 90.00 → no data");
  });
});

describe("llvm-cov-report corruptProfraws", () => {
  it("extracts the corrupt profile named by llvm-profdata", () => {
    const stderr = [
      "warning: /t/llvm-cov-target/termiHub-34415-1843_0.profraw: invalid instrumentation profile data (file header is corrupt)",
      "error: no profile can be merged",
    ].join("\n");
    expect(corruptProfraws(stderr)).toEqual(["/t/llvm-cov-target/termiHub-34415-1843_0.profraw"]);
  });
  it("returns nothing for unrelated failures", () => {
    expect(corruptProfraws("error: failed to find llvm-tools")).toEqual([]);
  });
});

describe("llvm-cov-report arguments", () => {
  it("passes everything after -- to cargo llvm-cov report (the RDP sidecar pass)", () => {
    const parsed = parseReportArgs([
      "out.lcov",
      "4",
      "--",
      "--manifest-path",
      "crates/rdp-sidecar/Cargo.toml",
    ]);
    expect(parsed).toEqual({
      output: "out.lcov",
      attempts: "4",
      extra: ["--manifest-path", "crates/rdp-sidecar/Cargo.toml"],
    });
    expect(reportCommand(parsed.output, parsed.extra)).toEqual([
      "llvm-cov",
      "report",
      "--manifest-path",
      "crates/rdp-sidecar/Cargo.toml",
      "--lcov",
      "--output-path",
      "out.lcov",
    ]);
  });
  it("keeps the workspace call unchanged without --", () => {
    expect(parseReportArgs(["rust.lcov"])).toEqual({
      output: "rust.lcov",
      attempts: undefined,
      extra: [],
    });
    expect(reportCommand("rust.lcov")).toEqual([
      "llvm-cov",
      "report",
      "--lcov",
      "--output-path",
      "rust.lcov",
    ]);
  });
});

describe("parseArgs argv handling (#7563)", () => {
  it("keeps the last of --check / --update and collects repeated --lcov", () => {
    expect(parseArgs(["--update", "--check"]).mode).toBe("check");
    expect(parseArgs(["--check", "--update"]).mode).toBe("update");
    const o = parseArgs(["--lcov", "a.info", "--lcov=b.info", "--allow-decrease"]);
    expect(o.lcovs).toEqual(["a.info", "b.info"]);
    expect(o.allowDecrease).toBe(true);
    expect(parseArgs(["--report", "r1", "--report=r2"]).report).toBe("r2");
  });

  it("keeps its wording for unknown flags, positionals and missing values", () => {
    expect(() => parseArgs(["--bogus"])).toThrow("unknown argument: --bogus");
    expect(() => parseArgs(["stray"])).toThrow("unknown argument: stray");
    expect(() => parseArgs(["--baseline"])).toThrow("--baseline needs a value");
  });
});
