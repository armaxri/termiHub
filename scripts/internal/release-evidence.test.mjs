// Unit tests for the release evidence pack (#7638): the pure gate verdicts of
// release-evidence.mjs, its wiring against a fake `gh` and `git`, the
// Markdown/HTML renderers and the argv parser.

import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  GATES,
  MIN_UI_GRADE,
  REHEARSAL_JOBS,
  RELEASE_SMOKES,
  badJob,
  collectEvidence,
  countingRuns,
  evaluateFragments,
  evaluateGrades,
  evaluateIssue,
  evaluateLabelled,
  evaluateNightlies,
  evaluateReleasePr,
  evaluateRunItem,
  parseArgs,
  readGrades,
  worst,
} from "./release-evidence.mjs";
import { renderHtml, renderMarkdown } from "./release-evidence-render.mjs";

const SHA = "a".repeat(40);
const EARLIER = "b".repeat(40);
const LATER = "c".repeat(40);
const OTHER = "d".repeat(40);
const NOW = new Date("2026-12-15T12:00:00Z");

const relate = (runSha) =>
  runSha === SHA
    ? { kind: "same" }
    : runSha === EARLIER
      ? { kind: "earlier", behind: 3 }
      : runSha === LATER
        ? { kind: "later" }
        : { kind: "other" };

const run = (overrides = {}) => ({
  databaseId: 1,
  status: "completed",
  conclusion: "success",
  headSha: SHA,
  event: "push",
  createdAt: "2026-12-15T06:00:00Z",
  url: "https://github.com/x/actions/runs/1",
  attempt: 1,
  ...overrides,
});

const item = (overrides = {}) => ({
  kind: "run",
  label: "Code Quality",
  workflow: "code-quality.yml",
  events: ["push"],
  match: "exact",
  ...overrides,
});

const noJobs = () => [];

describe("GATES", () => {
  it("lists G1 to G12 in order", () => {
    expect(GATES.map((g) => g.id)).toEqual(Array.from({ length: 12 }, (_, i) => `G${i + 1}`));
  });

  it("marks the three hands-on sessions and the go as maintainer gates", () => {
    const maintainer = GATES.filter((g) => g.who === "maintainer").map((g) => g.id);
    expect(maintainer).toEqual(["G8", "G9", "G10", "G11"]);
  });

  it("checks the tag-run smokes, not the dry-run ones, in G12", () => {
    const g12 = GATES.find((g) => g.id === "G12").items[0];
    expect(g12.jobs).toEqual(expect.arrayContaining(RELEASE_SMOKES));
    expect(RELEASE_SMOKES.every((n) => !n.includes("dry run"))).toBe(true);
    expect(RELEASE_SMOKES).toHaveLength(5);
  });
});

describe("worst", () => {
  it("orders fail before pending, missing, waiting and pass", () => {
    expect(worst(["pass", "waiting", "fail"])).toBe("fail");
    expect(worst(["pass", "missing", "waiting"])).toBe("missing");
    expect(worst(["pass", "waiting"])).toBe("waiting");
    expect(worst([])).toBe("pass");
  });
});

describe("countingRuns", () => {
  const runs = [
    run({ databaseId: 1, headSha: SHA }),
    run({ databaseId: 2, headSha: EARLIER }),
    run({ databaseId: 3, headSha: LATER }),
    run({ databaseId: 4, headSha: OTHER }),
    run({ databaseId: 5, headSha: SHA, event: "pull_request" }),
  ];
  const ids = (match) => countingRuns(runs, item({ match }), relate).map((r) => r.databaseId);

  it("exact counts only runs on the commit, of the listed events", () => {
    expect(ids("exact")).toEqual([1]);
  });

  it("ancestor also counts runs on earlier commits", () => {
    expect(ids("ancestor").sort()).toEqual([1, 2]);
  });

  it("descendant also counts runs on commits that contain it", () => {
    expect(ids("descendant").sort()).toEqual([1, 3]);
  });
});

describe("badJob", () => {
  it("accepts reusable-workflow legs under the job name", () => {
    expect(badJob([{ name: "Smoke / a", conclusion: "success" }], ["Smoke"])).toBeNull();
  });

  it("names a missing job and a red leg", () => {
    expect(badJob([], ["Smoke"])).toBe("no 'Smoke' job");
    expect(badJob([{ name: "Smoke / a", conclusion: "skipped" }], ["Smoke"])).toBe(
      "'Smoke / a' concluded 'skipped'"
    );
  });

  it("does not take 'X (dry run)' for 'X'", () => {
    expect(badJob([{ name: "Smoke (dry run)", conclusion: "success" }], ["Smoke"])).toBe(
      "no 'Smoke' job"
    );
  });
});

describe("evaluateRunItem", () => {
  it("passes a green run on the commit", () => {
    const r = evaluateRunItem([run()], item(), relate, noJobs);
    expect(r.state).toBe("pass");
    expect(r.links[0].url).toBe("https://github.com/x/actions/runs/1");
  });

  it("lets the newest run decide: a later red run outranks an older green one", () => {
    const runs = [
      run({ databaseId: 1 }),
      run({ databaseId: 2, conclusion: "failure", createdAt: "2026-12-15T07:00:00Z" }),
    ];
    expect(evaluateRunItem(runs, item(), relate, noJobs)).toMatchObject({
      state: "fail",
      detail: "concluded 'failure'",
    });
  });

  it("reports a running run as pending and no run as missing", () => {
    expect(evaluateRunItem([run({ status: "in_progress" })], item(), relate, noJobs).state).toBe(
      "pending"
    );
    expect(evaluateRunItem([run({ headSha: OTHER })], item(), relate, noJobs)).toMatchObject({
      state: "missing",
      detail: "no run on this commit",
    });
  });

  it("says how far back an ancestor run ran", () => {
    const r = evaluateRunItem([run({ headSha: EARLIER })], item({ match: "ancestor" }), relate);
    expect(r).toMatchObject({
      state: "pass",
      detail: expect.stringContaining("3 commit(s) earlier"),
    });
  });

  it("fails a green run whose required job is red", () => {
    const jobs = () => [{ name: REHEARSAL_JOBS[0], conclusion: "failure" }];
    const r = evaluateRunItem([run()], item({ jobs: REHEARSAL_JOBS }), relate, jobs);
    expect(r.state).toBe("fail");
    expect(r.detail).toContain(REHEARSAL_JOBS[0]);
  });

  it("waits for the tag run instead of calling it missing", () => {
    expect(
      evaluateRunItem([], item({ afterTag: true, match: "descendant" }), relate)
    ).toMatchObject({ state: "waiting" });
  });
});

describe("evaluateNightlies", () => {
  const nightly = { workflow: "system-integration.yml", events: ["schedule"], count: 2 };
  const night = (id, overrides = {}) =>
    run({
      databaseId: id,
      event: "schedule",
      createdAt: `2026-12-1${id}T04:00:00Z`,
      headSha: EARLIER,
      ...overrides,
    });

  it("passes two green first-attempt nights", () => {
    expect(evaluateNightlies([night(3), night(4)], nightly, relate).state).toBe("pass");
  });

  it("fails an absorbed rerun", () => {
    const r = evaluateNightlies([night(3, { attempt: 2 }), night(4)], nightly, relate);
    expect(r).toMatchObject({ state: "fail", detail: expect.stringContaining("absorbed rerun") });
  });

  it("fails a red night and ignores unfinished and later runs", () => {
    const runs = [
      night(5, { status: "in_progress" }),
      night(6, { headSha: LATER }),
      night(4, { conclusion: "failure" }),
      night(3),
    ];
    expect(evaluateNightlies(runs, nightly, relate)).toMatchObject({
      state: "fail",
      detail: "4 concluded 'failure'",
    });
  });

  it("is missing with fewer than two finished nights", () => {
    expect(evaluateNightlies([night(3)], nightly, relate).state).toBe("missing");
  });
});

describe("issue and PR items", () => {
  it("passes with no labelled issue open and lists the open ones", () => {
    expect(evaluateLabelled([], {}).state).toBe("pass");
    expect(evaluateLabelled([{ number: 9, url: "https://x/9" }], {})).toMatchObject({
      state: "fail",
      detail: "1 open: #9",
    });
  });

  it("an open hands-on issue waits; an open auto issue fails", () => {
    const open = { state: "OPEN", url: "https://x/471" };
    expect(evaluateIssue(open, { number: 471 }, "maintainer").state).toBe("waiting");
    expect(evaluateIssue(open, { number: 7627 }, "auto").state).toBe("fail");
    expect(evaluateIssue({ state: "CLOSED" }, { number: 471 }, "maintainer").state).toBe("pass");
  });

  it("counts fragments but not the README", () => {
    expect(evaluateFragments(["docs/changes/README.md"]).state).toBe("pass");
    expect(evaluateFragments(["docs/changes/README.md", "docs/changes/1-x.md"])).toMatchObject({
      state: "fail",
      detail: "1 fragment(s) left in docs/changes",
    });
  });

  it("finds the ticked X11 box in the newest release PR", () => {
    const body = (mark) => `- [${mark}] X11 licensing: maintainer sign-off (arm's-length ...`;
    const prs = [
      { number: 10, title: "chore: release v0.1.0", body: body(" "), url: "https://x/10" },
      { number: 11, title: "chore: release v0.1.0", body: body("x"), url: "https://x/11" },
      { number: 12, title: "docs: chore: release notes", body: body("x") },
    ];
    expect(evaluateReleasePr(prs)).toMatchObject({
      state: "pass",
      detail: expect.stringContaining("#11"),
    });
    expect(evaluateReleasePr(prs.slice(0, 1)).state).toBe("waiting");
    expect(evaluateReleasePr([]).state).toBe("waiting");
  });
});

describe("evaluateGrades", () => {
  const doc = (surfaces) => ({ schema: 1, run_id: "R1", round: 0, surfaces });
  const g = (grade, reasons = []) => ({ grade, previous_grade: null, reasons });

  it("is missing without a grades file", () => {
    expect(evaluateGrades(null, { relate }).state).toBe("missing");
  });

  it("passes when every graded surface is at the bar and skips unreviewed ones", () => {
    const r = evaluateGrades(doc({ a: g(5), b: g(MIN_UI_GRADE), c: g(null) }), {
      commit: SHA,
      relate,
    });
    expect(r.state).toBe("pass");
    expect(r.detail).toContain("2 graded, 1 not reviewed, lowest grade 4");
    expect(r.table.map((t) => t.surface)).toEqual(["b", "a"]);
  });

  it("fails a surface below the bar", () => {
    const r = evaluateGrades(doc({ a: g(3, ["cramped"]), b: g(5) }), { commit: SHA, relate });
    expect(r).toMatchObject({ state: "fail", detail: expect.stringContaining("a 3 below 4") });
    expect(r.table[0]).toMatchObject({ surface: "a", grade: 3, reason: "cramped" });
  });

  it("does not count a review from another line of history", () => {
    const r = evaluateGrades(doc({ a: g(5) }), { commit: OTHER, relate });
    expect(r.state).toBe("missing");
  });
});

describe("readGrades", () => {
  it("reads a run dir's grades and the commit from run-info.json", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "release-evidence-"));
    mkdirSync(path.join(dir, "review"));
    writeFileSync(path.join(dir, "review", "grades.json"), JSON.stringify({ surfaces: {} }));
    writeFileSync(path.join(dir, "run-info.json"), JSON.stringify({ commit: SHA }));
    expect(readGrades(dir)).toMatchObject({ commit: SHA, source: path.basename(dir) });
    expect(readGrades(path.join(dir, "review", "grades.json")).commit).toBe(SHA);
  });
});

describe("parseArgs", () => {
  it("takes one commit and the options", () => {
    expect(parseArgs(["HEAD", "--format", "html", "--out", "x.html"])).toMatchObject({
      ref: "HEAD",
      format: "html",
      out: "x.html",
    });
    expect(parseArgs(["HEAD"]).format).toBe("md");
  });

  it("rejects a missing commit, a bad format and unknown flags", () => {
    expect(parseArgs([]).error).toMatch(/exactly one commit/);
    expect(parseArgs(["HEAD", "--format", "pdf"]).error).toMatch(/--format/);
    expect(parseArgs(["HEAD", "--bogus"]).error).toMatch(/unknown argument/);
  });
});

/** A fake `gh`/`git` pair: every run green on SHA, every issue closed. */
function fakeIo({ failWorkflow } = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "run" && args[1] === "list") {
      const workflow = args[args.indexOf("--workflow") + 1];
      if (workflow === failWorkflow) {
        throw Object.assign(new Error("Command failed"), { stderr: "HTTP 404: not found\n" });
      }
      const event = {
        "release-candidate.yml": "workflow_dispatch",
        "update-rehearsal.yml": "workflow_dispatch",
        "system-integration.yml": "schedule",
      }[workflow];
      const isRelease = workflow === "release.yml";
      if (isRelease && args.includes("--event")) return "[]"; // no tag run yet
      return JSON.stringify(
        [1, 2].map((n) =>
          run({
            databaseId: n,
            createdAt: `2026-12-1${n}T00:00:00Z`,
            event: isRelease ? "workflow_dispatch" : (event ?? "push"),
          })
        )
      );
    }
    if (args[0] === "run" && args[1] === "view") {
      const names = [
        ...GATES.flatMap((g) => g.items.flatMap((i) => i.jobs ?? [])),
        ...REHEARSAL_JOBS,
      ];
      return JSON.stringify(names.map((name) => ({ name, conclusion: "success" })));
    }
    if (args[0] === "issue" && args[1] === "list") return "[]";
    if (args[0] === "issue" && args[1] === "view") {
      return JSON.stringify({ state: "CLOSED", url: "https://x/i", closedAt: "2026-12-15" });
    }
    if (args[0] === "pr") return "[]";
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  const git = (args) => {
    if (args[0] === "show") return "feat: candidate\n2026-12-15T10:00:00Z\n";
    if (args[0] === "ls-tree") return "docs/changes/README.md\n";
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
  return { gh, git, calls };
}

describe("collectEvidence", () => {
  it("collects every gate and asks gh for exact runs by commit", () => {
    const { gh, git, calls } = fakeIo();
    const ev = collectEvidence({ sha: SHA, gh, git, now: NOW });
    expect(ev.gates).toHaveLength(12);
    const state = Object.fromEntries(ev.gates.map((g) => [g.id, g.state]));
    expect(state).toMatchObject({ G1: "pass", G2: "pass", G3: "pass", G4: "pass", G7: "pass" });
    expect(state.G5).toBe("missing"); // no --grades given
    expect(state.G11).toBe("waiting"); // no release PR
    expect(state.G12).toBe("waiting"); // no tag run
    expect(calls).toContain(
      "run list --workflow code-quality.yml --commit " +
        `${SHA} --limit 50 --json databaseId,status,conclusion,headSha,event,createdAt,url,attempt`
    );
    expect(ev.counts.fail).toBe(0);
  });

  it("shows an unreadable workflow as missing and keeps the rest", () => {
    const { gh, git } = fakeIo({ failWorkflow: "release-candidate.yml" });
    const ev = collectEvidence({ sha: SHA, gh, git, now: NOW });
    const rc = ev.gates.find((g) => g.id === "G2").items[0];
    expect(rc).toMatchObject({
      state: "missing",
      detail: "could not read it: HTTP 404: not found",
    });
    expect(ev.gates.find((g) => g.id === "G1").state).toBe("pass");
  });
});

describe("renderers", () => {
  const ev = () => {
    const { gh, git } = fakeIo();
    const e = collectEvidence({
      sha: SHA,
      gh,
      git,
      now: NOW,
      grades: {
        doc: { run_id: "R1", surfaces: { "a|b": { grade: 5, reasons: ["<ok>"] } } },
        commit: SHA,
        source: "R1",
      },
    });
    return e;
  };

  it("writes one Markdown row per evidence item plus the grade table", () => {
    const md = renderMarkdown(ev());
    expect(md).toContain(`# Release evidence for ${SHA.slice(0, 9)}`);
    for (const id of GATES.map((g) => g.id)) expect(md).toContain(`**${id}**`);
    expect(md).toContain("| a\\|b | 5 | - | <ok> |");
  });

  it("escapes the HTML page and only links https URLs", () => {
    const e = ev();
    e.gates[0].items[0].links = [{ text: "x", url: "javascript:alert(1)" }];
    const html = renderHtml(e);
    expect(html).toContain("&lt;ok&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).toContain('rowspan="3"');
  });
});
