// Tests for the nightly rerun budget's repeat-offender rule (#7322, audit T-11).
import { describe, it, expect } from "vitest";
import {
  ARTIFACT_RE,
  readNights,
  renderReport,
  repeatOffenders,
} from "./rerun-repeat-offenders.mjs";

const RESTORE = "tests/test_multi_window.py::T::test_windowed_layout_is_restored_after_restart";
const CLOSE = "tests/test_transfer_view_live.py::T::test_closing_the_ssh_tab";

let nextId = 1;
/** A night whose `lanes` map lane -> [[nodeid, absorbed]]. */
const night = (day, lanes) => {
  const id = nextId++;
  return {
    id,
    url: `https://github.com/o/r/actions/runs/${id}`,
    date: `2026-12-${String(day).padStart(2, "0")}`,
    reports: Object.entries(lanes).map(([lane, tests]) => ({
      lane,
      tests: tests.map(([nodeid, absorbed]) => ({
        nodeid,
        absorbed,
        first_failure: `${nodeid} failed first`,
      })),
    })),
  };
};

describe("repeatOffenders", () => {
  it("names a test absorbed tonight and on an earlier night", () => {
    const nights = [
      night(10, {
        "bulk-windows": [
          [RESTORE, true],
          [CLOSE, true],
        ],
      }),
      night(9, { "bulk-windows": [] }),
      night(8, { "bulk-windows": [[RESTORE, true]] }),
    ];
    const offenders = repeatOffenders(nights);
    expect(offenders).toHaveLength(1);
    expect(offenders[0]).toMatchObject({ lane: "bulk-windows", nodeid: RESTORE });
    expect(offenders[0].nights.map((n) => n.date)).toEqual(["2026-12-10", "2026-12-08"]);
    expect(offenders[0].firstFailure).toContain("failed first");
  });

  it("lets a first-time rerun through", () => {
    const nights = [night(10, { "bulk-linux": [[CLOSE, true]] }), night(9, { "bulk-linux": [] })];
    expect(repeatOffenders(nights)).toEqual([]);
  });

  it("goes quiet once the newest night no longer absorbs the test", () => {
    const nights = [
      night(10, { "bulk-linux": [] }),
      night(9, { "bulk-linux": [[RESTORE, true]] }),
      night(8, { "bulk-linux": [[RESTORE, true]] }),
    ];
    expect(repeatOffenders(nights)).toEqual([]);
  });

  it("does not count a retry of a test that still failed", () => {
    const nights = [
      night(10, { "bulk-linux": [[RESTORE, false]] }),
      night(9, { "bulk-linux": [[RESTORE, true]] }),
    ];
    expect(repeatOffenders(nights)).toEqual([]);
  });

  it("keeps the lanes apart: the same test on another OS is another race", () => {
    const nights = [
      night(10, { "bulk-macos": [[RESTORE, true]] }),
      night(9, { "bulk-windows": [[RESTORE, true]] }),
    ];
    expect(repeatOffenders(nights)).toEqual([]);
  });

  it("needs two nights", () => {
    expect(repeatOffenders([night(10, { "bulk-linux": [[RESTORE, true]] })])).toEqual([]);
    expect(repeatOffenders([])).toEqual([]);
  });
});

describe("renderReport", () => {
  it("says when there is too little history", () => {
    expect(renderReport([night(10, {})], [])).toMatch(/the rule needs two/);
  });

  it("lists the nights and the offenders", () => {
    const nights = [
      night(10, { "bulk-linux": [[RESTORE, true]] }),
      night(9, { "bulk-linux": [[RESTORE, true]] }),
    ];
    const text = renderReport(nights, repeatOffenders(nights));
    expect(text).toContain("Read 2 develop nightlies");
    expect(text).toContain(`| bulk-linux | \`${RESTORE}\` |`);
    expect(renderReport(nights, [])).toContain("No test that passed only on a retry");
  });
});

describe("readNights", () => {
  it("reads the newest nightlies that carry a develop rerun report", () => {
    const runs = [1, 2, 3, 4].map((id) => ({
      id,
      html_url: `u${id}`,
      created_at: `2026-12-0${5 - id}T05:05:00Z`,
    }));
    const artifacts = {
      1: [{ id: 11, name: "rerun-report-ubuntu-latest-develop", expired: false }],
      2: [{ id: 21, name: "system-integration-artifacts-ubuntu-latest-develop" }],
      3: [
        { id: 31, name: "rerun-report-windows-latest-develop", expired: false },
        { id: 32, name: "rerun-report-windows-latest-main", expired: false },
        { id: 33, name: "rerun-report-macos-latest-develop", expired: true },
      ],
      4: [{ id: 41, name: "rerun-report-macos-latest-develop", expired: false }],
    };
    const asked = [];
    const io = {
      api: (apiPath) => {
        asked.push(apiPath);
        const m = /\/runs\/(\d+)\/artifacts/.exec(apiPath);
        return m ? { artifacts: artifacts[m[1]] } : { workflow_runs: runs };
      },
      reportsOf: (artifact) => [{ lane: `lane-${artifact.id}`, tests: [] }],
    };
    const nights = readNights("o/r", "system-integration.yml", 2, io);
    expect(asked[0]).toContain("branch=develop&event=workflow_dispatch&status=completed");
    expect(nights.map((n) => n.id)).toEqual([1, 3]);
    expect(nights[1].reports.map((r) => r.lane)).toEqual(["lane-31"]);
    expect(nights[0].date).toBe("2026-12-04");
  });

  it("matches only develop rerun-report artifacts", () => {
    expect(ARTIFACT_RE.test("rerun-report-ubuntu-24.04-arm-develop")).toBe(true);
    expect(ARTIFACT_RE.test("rerun-report-ubuntu-latest-main")).toBe(false);
    expect(ARTIFACT_RE.test("system-integration-artifacts-ubuntu-latest-develop")).toBe(false);
  });
});
