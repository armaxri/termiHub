// Tests for the closed-tracker check of skip reasons (#7322, audit T-09).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SETTLED_FILE,
  allowlistCitations,
  callArguments,
  collectCitations,
  findProblems,
  loadFiles,
  parseSettled,
  pythonCitations,
  rustCitations,
} from "./check-skip-trackers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// The fragment and the two test snippets this check was written for.
const FRAGMENT_4110 = JSON.stringify({
  reason: "^the bridge's pointer drag never lands on Windows yet \\(#4110\\)$",
  lanes: ["bulk-windows"],
  why: "known Windows bridge gap, tracked in #4110",
});
const SKIPIF_4110 = `
    @pytest.mark.skipif(
        sys.platform == "win32",
        reason="the bridge's pointer drag never lands on Windows yet (#4110)",
    )
    def test_dragging(self):
        pass
`;
const XFAIL_3780 = `
            if PANIC in self._log():  # see #9999 (a comment is not a reason)
                pytest.xfail("#3780: PERF-006 debug panic dropped a session frame")
            raise
`;

describe("allowlistCitations", () => {
  it("reads the reason pattern and tracker phrases of the why", () => {
    expect(allowlistCitations(FRAGMENT_4110)).toEqual([4110]);
  });

  it("does not read the history numbers of a why", () => {
    const fragment = JSON.stringify({
      reason: "^no container runtime$",
      why: "counted from nightly 43006910579 (#4842); #6483 added two suites; until #7000 lands",
    });
    expect(allowlistCitations(fragment)).toEqual([7000]);
  });

  it("reads an explicit _tracker, one number or a list", () => {
    expect(allowlistCitations(JSON.stringify({ reason: "x", _tracker: 12 }))).toEqual([12]);
    expect(allowlistCitations(JSON.stringify({ reason: "x", _tracker: [12, 13] }))).toEqual([
      12, 13,
    ]);
    expect(() => allowlistCitations(JSON.stringify({ _tracker: "12" }))).toThrow(/issue number/);
  });
});

describe("pythonCitations", () => {
  it("finds the issue in a skipif reason and in an xfail message", () => {
    expect(pythonCitations(SKIPIF_4110).map((c) => c.issue)).toEqual([4110]);
    expect(pythonCitations(XFAIL_3780)).toEqual([{ issue: 3780, line: 3 }]);
  });

  it("reads pytest.skip and bare mark decorators, across lines and nested calls", () => {
    const text = [
      'pytest.skip(f"no fish here ({shutil.which("fish")}) (#11)")',
      "@mark.xfail(",
      "    condition(a, (b)),",
      '    reason="waits for "',
      '    "the fix (#12)",',
      ")",
      "def test_x(): ...",
    ].join("\n");
    expect(pythonCitations(text)).toEqual([
      { issue: 11, line: 1 },
      { issue: 12, line: 2 },
    ]);
  });

  it("ignores issue numbers outside a skip call", () => {
    const text = '# fixed by #5\ndef test_x():\n    """#6"""\n    wait(what="the row (#7)")\n';
    expect(pythonCitations(text)).toEqual([]);
  });
});

describe("callArguments", () => {
  it("stops at the matching parenthesis, not at one inside a string", () => {
    const text = "f(\"a)b\", g(1), 'c)') + tail()";
    expect(callArguments(text, 2)).toBe("\"a)b\", g(1), 'c)'");
  });
});

describe("rustCitations", () => {
  it("reads #[ignore = ...] and cfg_attr(..., ignore = ...)", () => {
    const text = [
      '#[ignore = "needs a public HTTPS host (#4818); lane: nightly"]',
      "fn a() {}",
      '#[cfg_attr(windows, ignore = "flaky on Windows, see #2495")]',
      "fn b() {} // #1",
    ].join("\n");
    expect(rustCitations(text)).toEqual([
      { issue: 4818, line: 1 },
      { issue: 2495, line: 3 },
    ]);
  });
});

describe("findProblems", () => {
  const files = {
    "tests/system/skip-allowlist.d/4110-windows-bridge-pointer-drag.json": FRAGMENT_4110,
    "tests/system/tests/test_transfer_view_live.py": SKIPIF_4110,
    "tests/system/tests/test_workspace_restore_ui.py": XFAIL_3780,
    "core/tests/tls.rs": '#[ignore = "needs a public host (#4818)"]\nfn t() {}\n',
    "src/App.tsx": 'skip("#1")',
    "docs/notes.py": 'pytest.skip("#2")',
  };
  const cited = collectCitations(files);
  const settled = new Map([[4818, "the lane #4818 added runs it nightly"]]);

  it("collects citations from the allowlist, the harness and Rust only", () => {
    expect([...cited.keys()]).toEqual([3780, 4110, 4818]);
    expect(cited.get(4110)).toEqual([
      "tests/system/skip-allowlist.d/4110-windows-bridge-pointer-drag.json",
      "tests/system/tests/test_transfer_view_live.py:2",
    ]);
  });

  it("fails on a closed tracker that is not settled (the #4110 and #3780 skips)", () => {
    const states = new Map([
      [3780, "closed"],
      [4110, "closed"],
      [4818, "closed"],
    ]);
    const problems = findProblems(cited, settled, states);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^#3780 is closed, but a skip still cites it/);
    expect(problems[1]).toMatch(/^#4110 is closed/);
    expect(problems[1]).toContain("test_transfer_view_live.py:2");
  });

  it("passes while the trackers are open", () => {
    const states = new Map([
      [3780, "open"],
      [4110, "open"],
      [4818, "closed"],
    ]);
    expect(findProblems(cited, settled, states)).toEqual([]);
  });

  it("fails on an issue that does not exist", () => {
    const states = new Map([
      [3780, "missing"],
      [4110, "open"],
      [4818, "closed"],
    ]);
    expect(findProblems(cited, settled, states)[0]).toMatch(/#3780 does not exist/);
  });

  it("keeps the settled file honest: still cited, and closed", () => {
    const stale = new Map([
      [4818, "x".repeat(30)],
      [5000, "y".repeat(30)],
    ]);
    const states = new Map([
      [3780, "open"],
      [4110, "open"],
      [4818, "open"],
      [5000, "closed"],
    ]);
    const problems = findProblems(cited, stale, states);
    expect(problems).toHaveLength(2);
    expect(problems.join("\n")).toMatch(/#4818 is open, so it is a live tracker/);
    expect(problems.join("\n")).toMatch(/#5000 is no longer cited/);
  });
});

describe("parseSettled", () => {
  it("skips comment keys and requires a reason per issue", () => {
    const ok = parseSettled(JSON.stringify({ $comment: "c", 12: "the skip is permanent because" }));
    expect([...ok.keys()]).toEqual([12]);
    expect(() => parseSettled(JSON.stringify({ 12: "short" }))).toThrow(/why the skip stays/);
    expect(() => parseSettled(JSON.stringify({ abc: "x".repeat(30) }))).toThrow(/issue number/);
  });
});

// Offline consistency of the real tree: every settled entry is still cited.
// Whether a cited issue is open is the weekly lane's question (it asks GitHub).
describe("the real repository", () => {
  const cited = collectCitations(loadFiles(ROOT));
  const settled = parseSettled(readFileSync(path.join(ROOT, SETTLED_FILE), "utf8"));

  it("cites no settled issue that nothing cites any more", () => {
    for (const issue of settled.keys()) expect(cited.has(issue), `#${issue}`).toBe(true);
  });

  it("no longer cites the closed trackers #4110 and #3780", () => {
    expect(cited.has(4110)).toBe(false);
    expect(cited.has(3780)).toBe(false);
  });
});
