import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import {
  DEFAULT_FILE,
  buildPutPayload,
  collectJobNames,
  diffProtection,
  fetchProtection,
  findDeadChecks,
  normalizeLive,
  parseArgs,
  parseExpected,
  readJobNames,
  resolveToken,
  run,
  selectProtection,
} from "./check-branch-protection.mjs";

const CONTEXTS = ["Lint Commit Messages", "Rust Code Quality"];

/** An expectation in the committed file's shape. */
function expected(overrides = {}) {
  return {
    required_status_checks: { strict: false, app_id: 15368, contexts: [...CONTEXTS] },
    enforce_admins: true,
    required_pull_request_reviews: {
      dismiss_stale_reviews: false,
      require_code_owner_reviews: false,
      require_last_push_approval: false,
      required_approving_review_count: 0,
    },
    restrictions: null,
    required_signatures: false,
    required_linear_history: false,
    allow_force_pushes: false,
    allow_deletions: false,
    block_creations: false,
    required_conversation_resolution: false,
    lock_branch: false,
    allow_fork_syncing: false,
    ...overrides,
  };
}

/** A GET .../protection response matching expected(). */
function apiResponse(overrides = {}) {
  const on = (enabled) => ({ enabled });
  return {
    url: "https://api.github.com/repos/o/r/branches/main/protection",
    required_status_checks: {
      strict: false,
      contexts: [...CONTEXTS],
      checks: CONTEXTS.map((context) => ({ context, app_id: 15368 })),
    },
    required_pull_request_reviews: {
      dismiss_stale_reviews: false,
      require_code_owner_reviews: false,
      require_last_push_approval: false,
      required_approving_review_count: 0,
    },
    required_signatures: on(false),
    enforce_admins: on(true),
    required_linear_history: on(false),
    allow_force_pushes: on(false),
    allow_deletions: on(false),
    block_creations: on(false),
    required_conversation_resolution: on(false),
    lock_branch: on(false),
    allow_fork_syncing: on(false),
    ...overrides,
  };
}

/** A fetch mock answering per branch name. */
function mockFetch(byBranch) {
  return vi.fn(async (url) => {
    const branch = decodeURIComponent(url.split("/branches/")[1].split("/")[0]);
    const [status, body] = byBranch[branch];
    return { status, json: async () => body };
  });
}

describe("parseExpected", () => {
  it("accepts the committed .github/branch-protection.json", () => {
    const branches = parseExpected(readFileSync(DEFAULT_FILE, "utf8"));
    expect(Object.keys(branches)).toEqual(["main", "develop"]);
    expect(branches.main.status).toBe("enforced");
    expect(branches.develop.status).toBe("proposed");
  });

  it("never requires a matrix-leg check name on develop (it would block skipped PRs)", () => {
    const { develop } = parseExpected(readFileSync(DEFAULT_FILE, "utf8"));
    const legs = develop.protection.required_status_checks.contexts.filter((c) =>
      /^(Run Tests|Build on) /.test(c)
    );
    expect(legs).toEqual([]);
  });

  it("keeps main's pending set reportable on every PR once the slim lane lands", () => {
    const { main, develop } = parseExpected(readFileSync(DEFAULT_FILE, "utf8"));
    expect(main.pending.when).toMatch(/release PR/);
    const pending = main.pending.protection.required_status_checks.contexts;
    expect(pending).toContain("PR Gate");
    // No matrix leg (skipped matrix reports under its bare name) and no
    // path-filtered workflow (reports nothing outside its paths).
    expect(pending.filter((c) => /^(Run Tests|Build on) /.test(c))).toEqual([]);
    expect(pending).not.toContain("Security Audit");
    expect(pending).toEqual(develop.protection.required_status_checks.contexts);
    // Only the required checks change; every other main rule stays as it is live.
    const { required_status_checks: _a, ...restPending } = main.pending.protection;
    const { required_status_checks: _b, ...restCurrent } = main.protection;
    expect(restPending).toEqual(restCurrent);
  });

  // Audit 2026-12 R-04 (#7312): the file said it mirrored live while live had
  // moved on, and live required a check name no job reports any more.
  it("requires only check names a workflow job really reports, in every set it would apply", () => {
    const { main, develop } = parseExpected(readFileSync(DEFAULT_FILE, "utf8"));
    const jobs = readJobNames();
    const dead = (protection) => findDeadChecks(protection.required_status_checks.contexts, jobs);
    expect(dead(develop.protection)).toEqual([]);
    expect(dead(main.pending?.protection ?? main.protection)).toEqual([]);
  });

  it("drops every dead or post-merge-only check of main's live mirror in its pending set", () => {
    const { main } = parseExpected(readFileSync(DEFAULT_FILE, "utf8"));
    if (!main.pending) return; // promoted: the test above covers main.protection
    const current = main.protection.required_status_checks.contexts;
    const pending = main.pending.protection.required_status_checks.contexts;
    for (const name of findDeadChecks(current, readJobNames())) {
      expect(pending).not.toContain(name);
    }
    // Post-merge only since the lean PR lane: a PR never reports it.
    expect(pending).not.toContain("Windows cmd Script Smoke");
    // The pending set only removes names; it adds none the live set lacks.
    expect(pending.filter((c) => !current.includes(c))).toEqual([]);
  });

  it("rejects a pending block without a when or with an invalid protection", () => {
    const noWhen = {
      branches: {
        main: { status: "enforced", protection: expected(), pending: { protection: expected() } },
      },
    };
    expect(() => parseExpected(JSON.stringify(noWhen))).toThrow(/pending\.when/);
    const p = expected();
    delete p.lock_branch;
    const bad = {
      branches: {
        main: {
          status: "enforced",
          protection: expected(),
          pending: { when: "later", protection: p },
        },
      },
    };
    expect(() => parseExpected(JSON.stringify(bad))).toThrow(
      /main\.pending\.protection\.lock_branch/
    );
  });

  it("rejects an unknown status", () => {
    const doc = { branches: { main: { status: "maybe", protection: expected() } } };
    expect(() => parseExpected(JSON.stringify(doc))).toThrow(/status/);
  });

  it("rejects a missing toggle", () => {
    const p = expected();
    delete p.allow_force_pushes;
    const doc = { branches: { main: { status: "enforced", protection: p } } };
    expect(() => parseExpected(JSON.stringify(doc))).toThrow(/allow_force_pushes/);
  });

  it("rejects an empty branch map", () => {
    expect(() => parseExpected('{"branches":{}}')).toThrow(/non-empty/);
  });
});

describe("collectJobNames / findDeadChecks", () => {
  const WORKFLOW = [
    "name: Code Quality",
    "jobs:",
    "  rust:",
    "    name: Rust Code Quality",
    "    steps:",
    "      - name: Test-ID Drift Guard",
    "        run: node check.mjs",
    "  tests:",
    "    name: Run Tests (${{ matrix.label }})",
    "  quoted:",
    "    name: 'PR Gate'",
  ].join("\n");

  it("collects job names, not the workflow name or step names", () => {
    const { exact, patterns } = collectJobNames([WORKFLOW]);
    expect([...exact].sort()).toEqual(["PR Gate", "Rust Code Quality"]);
    expect(patterns).toHaveLength(1);
  });

  it("matches a matrix leg through its pattern and names what no job reports", () => {
    const jobs = collectJobNames([WORKFLOW]);
    expect(
      findDeadChecks(
        ["Rust Code Quality", "PR Gate", "Run Tests (ubuntu-latest)", "Test-ID Drift Guard"],
        jobs
      )
    ).toEqual(["Test-ID Drift Guard"]);
    expect(findDeadChecks(["Run Tests ()", "Code Quality"], jobs)).toEqual([
      "Run Tests ()",
      "Code Quality",
    ]);
    expect(findDeadChecks(null, jobs)).toEqual([]);
  });

  it("reads the real workflows: Test-ID Drift Guard is a step now, PR Gate is a job", () => {
    const jobs = readJobNames();
    expect(findDeadChecks(["PR Gate", "Test-ID Drift Guard"], jobs)).toEqual([
      "Test-ID Drift Guard",
    ]);
  });
});

describe("normalizeLive", () => {
  it("maps the API shape onto the expectation shape", () => {
    expect(normalizeLive(apiResponse())).toEqual(expected());
  });

  it("keeps null for an unprotected branch", () => {
    expect(normalizeLive(null)).toBeNull();
  });

  it("reports missing optional sections as null", () => {
    const api = apiResponse();
    delete api.required_status_checks;
    delete api.required_pull_request_reviews;
    const live = normalizeLive(api);
    expect(live.required_status_checks).toBeNull();
    expect(live.required_pull_request_reviews).toBeNull();
  });
});

describe("diffProtection", () => {
  it("is empty when live matches", () => {
    expect(diffProtection(expected(), normalizeLive(apiResponse()))).toEqual([]);
  });

  it("ignores the order of required checks", () => {
    const api = apiResponse();
    api.required_status_checks.contexts.reverse();
    expect(diffProtection(expected(), normalizeLive(api))).toEqual([]);
  });

  it("names a removed and an added required check", () => {
    const api = apiResponse();
    api.required_status_checks.contexts = ["Lint Commit Messages", "Something Else"];
    expect(diffProtection(expected(), normalizeLive(api))).toEqual([
      'required check missing live: "Rust Code Quality"',
      'required check live but not expected: "Something Else"',
    ]);
  });

  it("lists every expected check when live requires none", () => {
    const api = apiResponse();
    delete api.required_status_checks;
    expect(diffProtection(expected(), normalizeLive(api))).toEqual([
      "required status checks: live requires none",
      'required check missing live: "Lint Commit Messages"',
      'required check missing live: "Rust Code Quality"',
    ]);
  });

  it("flags relaxed toggles (force pushes, admin enforcement)", () => {
    const api = apiResponse({
      allow_force_pushes: { enabled: true },
      enforce_admins: { enabled: false },
    });
    expect(diffProtection(expected(), normalizeLive(api))).toEqual([
      "enforce_admins: expected true, live false",
      "allow_force_pushes: expected false, live true",
    ]);
  });

  it("flags strict and app_id changes", () => {
    const api = apiResponse();
    api.required_status_checks.strict = true;
    api.required_status_checks.checks = CONTEXTS.map((context) => ({ context, app_id: null }));
    expect(diffProtection(expected(), normalizeLive(api))).toEqual([
      "required status checks strict (up to date): expected false, live true",
      "required checks app_id: expected 15368, live null",
    ]);
  });

  it("flags a dropped pull-request requirement and a review-count change", () => {
    const dropped = apiResponse();
    delete dropped.required_pull_request_reviews;
    expect(diffProtection(expected(), normalizeLive(dropped))).toEqual([
      "pull request required: expected true, live false",
    ]);
    const counted = apiResponse();
    counted.required_pull_request_reviews.required_approving_review_count = 2;
    expect(diffProtection(expected(), normalizeLive(counted))).toEqual([
      "pull request reviews required_approving_review_count: expected 0, live 2",
    ]);
  });

  it("flags push restrictions that appear live", () => {
    const api = apiResponse({ restrictions: { users: [{ login: "x" }], teams: [], apps: [] } });
    expect(diffProtection(expected(), normalizeLive(api))).toEqual([
      'push restrictions: expected none, live {"users":["x"],"teams":[],"apps":[]}',
    ]);
  });

  it("reports an unprotected branch", () => {
    expect(diffProtection(expected(), null)).toEqual([
      "branch is NOT protected at all (expected protection rules)",
    ]);
  });
});

describe("buildPutPayload", () => {
  it("pins every required check to the app id and drops required_signatures", () => {
    const payload = buildPutPayload(expected());
    expect(payload.required_status_checks).toEqual({
      strict: false,
      checks: CONTEXTS.map((context) => ({ context, app_id: 15368 })),
    });
    expect(payload).not.toHaveProperty("required_signatures");
    expect(payload.enforce_admins).toBe(true);
    expect(payload.restrictions).toBeNull();
  });

  it("omits app_id when the expectation does not pin one", () => {
    const p = expected({ required_status_checks: { strict: true, contexts: ["A"] } });
    expect(buildPutPayload(p).required_status_checks).toEqual({
      strict: true,
      checks: [{ context: "A" }],
    });
  });

  it("round-trips: applying the payload yields no drift", () => {
    const committed = parseExpected(readFileSync(DEFAULT_FILE, "utf8"));
    for (const { protection } of Object.values(committed)) {
      const put = buildPutPayload(protection);
      const on = (enabled) => ({ enabled });
      const api = {
        required_status_checks: put.required_status_checks && {
          strict: put.required_status_checks.strict,
          contexts: put.required_status_checks.checks.map((c) => c.context),
          checks: put.required_status_checks.checks,
        },
        required_pull_request_reviews: put.required_pull_request_reviews,
        restrictions: put.restrictions,
        required_signatures: on(protection.required_signatures),
      };
      for (const k of Object.keys(put)) {
        if (typeof put[k] === "boolean") api[k] = on(put[k]);
      }
      expect(diffProtection(protection, normalizeLive(api))).toEqual([]);
    }
  });
});

describe("selectProtection", () => {
  const entry = {
    status: "enforced",
    protection: expected(),
    pending: { when: "later", protection: expected({ enforce_admins: false }) },
  };

  it("returns the current protection by default and the pending one on request", () => {
    expect(selectProtection("main", entry)).toBe(entry.protection);
    expect(selectProtection("main", entry, "pending")).toBe(entry.pending.protection);
  });

  it("rejects a pending target the branch does not have, and unknown targets", () => {
    const plain = { status: "enforced", protection: expected() };
    expect(() => selectProtection("develop", plain, "pending")).toThrow(/no pending/);
    expect(() => selectProtection("main", entry, "future")).toThrow(/unknown target/);
  });
});

describe("fetchProtection", () => {
  it("sends the token and returns the body", async () => {
    const fetchImpl = mockFetch({ main: [200, apiResponse()] });
    const got = await fetchProtection("o/r", "main", { token: "t0k", fetchImpl });
    expect(got.state).toBe("ok");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/o/r/branches/main/protection");
    expect(init.headers.Authorization).toBe("Bearer t0k");
  });

  it("treats 'Branch not protected' as unprotected", async () => {
    const fetchImpl = mockFetch({ main: [404, { message: "Branch not protected" }] });
    expect(await fetchProtection("o/r", "main", { fetchImpl })).toEqual({ state: "unprotected" });
  });

  it.each([
    [403, "Resource not accessible by integration"],
    [401, "Bad credentials"],
    [404, "Not Found"],
  ])("treats HTTP %i (%s) as unreadable", async (status, message) => {
    const fetchImpl = mockFetch({ main: [status, { message }] });
    const got = await fetchProtection("o/r", "main", { fetchImpl });
    expect(got).toEqual({ state: "unreadable", message: `HTTP ${status}: ${message}` });
  });

  it("throws on a missing branch and on server errors", async () => {
    await expect(
      fetchProtection("o/r", "main", {
        fetchImpl: mockFetch({ main: [404, { message: "Branch not found" }] }),
      })
    ).rejects.toThrow(/does not exist/);
    await expect(
      fetchProtection("o/r", "main", { fetchImpl: mockFetch({ main: [500, { message: "boom" }] }) })
    ).rejects.toThrow(/HTTP 500/);
  });
});

describe("run", () => {
  const branches = {
    main: { status: "enforced", protection: expected() },
    develop: { status: "proposed", protection: expected({ enforce_admins: false }) },
  };

  it("exits 0 when nothing drifts", async () => {
    const develop = apiResponse({ enforce_admins: { enabled: false } });
    const fetchImpl = mockFetch({ main: [200, apiResponse()], develop: [200, develop] });
    const { exitCode, results } = await run({ repo: "o/r", branches, fetchImpl });
    expect(exitCode).toBe(0);
    expect(results.map((r) => r.outcome)).toEqual(["match", "match"]);
  });

  it("exits 1 when an enforced branch drifts", async () => {
    const fetchImpl = mockFetch({
      main: [200, apiResponse({ allow_deletions: { enabled: true } })],
      develop: [200, apiResponse({ enforce_admins: { enabled: false } })],
    });
    const { exitCode, report } = await run({ repo: "o/r", branches, fetchImpl });
    expect(exitCode).toBe(1);
    expect(report).toContain("DRIFT main (enforced): 1 difference(s)");
    expect(report).toContain("  - allow_deletions: expected false, live true");
  });

  it("reports but does not fail on a proposed branch that is not applied", async () => {
    const fetchImpl = mockFetch({ main: [200, apiResponse()], develop: [200, apiResponse()] });
    const { exitCode, results, report } = await run({ repo: "o/r", branches, fetchImpl });
    expect(exitCode).toBe(0);
    expect(results[1]).toEqual({ branch: "develop", status: "proposed", outcome: "pending" });
    expect(report.join("\n")).toContain("apply-branch-protection.sh --branch develop --apply");
  });

  it("skips with a notice when the token cannot read protection", async () => {
    const denied = [403, { message: "Resource not accessible by integration" }];
    const fetchImpl = mockFetch({ main: denied, develop: denied });
    const { exitCode, results, report } = await run({ repo: "o/r", branches, fetchImpl });
    expect(exitCode).toBe(0);
    expect(results.map((r) => r.outcome)).toEqual(["skipped", "skipped"]);
    expect(report.join("\n")).toMatch(/BRANCH_PROTECTION_TOKEN/);
    // #7312: an unread branch must not read as "no drift".
    expect(report.join("\n")).toContain("NOT CHECKED main: cannot read branch protection");
    expect(report.join("\n")).toContain("This is not a pass");
    expect(report.join("\n")).not.toMatch(/^OK /m);
  });

  it("names a required check no job reports, live and in the file, without failing (#7312)", async () => {
    const jobNames = collectJobNames(["jobs:\n  a:\n    name: Lint Commit Messages\n"]);
    const fetchImpl = mockFetch({ main: [200, apiResponse()] });
    const { exitCode, results, report } = await run({
      repo: "o/r",
      branches,
      only: ["main"],
      fetchImpl,
      jobNames,
    });
    expect(exitCode).toBe(0);
    expect(results[0].outcome).toBe("match");
    expect(results[0].deadChecks).toEqual({
      live: ["Rust Code Quality"],
      file: ["Rust Code Quality"],
    });
    expect(report).toContain('DEAD CHECK main (live): "Rust Code Quality"');
    expect(report).toContain('DEAD CHECK main (file): "Rust Code Quality"');
  });

  it("still names the file's dead checks when the live settings cannot be read", async () => {
    const jobNames = collectJobNames(["jobs:\n  a:\n    name: Lint Commit Messages\n"]);
    const fetchImpl = mockFetch({ main: [403, { message: "no" }] });
    const { results } = await run({ repo: "o/r", branches, only: ["main"], fetchImpl, jobNames });
    expect(results[0]).toEqual({
      branch: "main",
      status: "enforced",
      outcome: "skipped",
      deadChecks: { file: ["Rust Code Quality"] },
    });
  });

  it("reports no dead check when every required name is a job", async () => {
    const jobNames = collectJobNames([
      "jobs:\n  a:\n    name: Lint Commit Messages\n  b:\n    name: Rust Code Quality\n",
    ]);
    const fetchImpl = mockFetch({ main: [200, apiResponse()] });
    const { results, report } = await run({
      repo: "o/r",
      branches,
      only: ["main"],
      fetchImpl,
      jobNames,
    });
    expect(results[0].deadChecks).toBeUndefined();
    expect(report.join("\n")).not.toContain("DEAD CHECK");
  });

  it("fails when a configured token cannot read protection", async () => {
    const fetchImpl = mockFetch({ main: [401, { message: "Bad credentials" }] });
    await expect(
      run({ repo: "o/r", branches, only: ["main"], fetchImpl, requireReadable: true })
    ).rejects.toThrow(/configured token/);
  });

  it("checks only the requested branches and rejects unknown ones", async () => {
    const fetchImpl = mockFetch({ main: [200, apiResponse()] });
    const { results } = await run({ repo: "o/r", branches, only: ["main"], fetchImpl });
    expect(results).toHaveLength(1);
    await expect(run({ repo: "o/r", branches, only: ["nope"], fetchImpl })).rejects.toThrow(
      /not in/
    );
  });
});

describe("run with a pending protection", () => {
  const PENDING = ["Lint Commit Messages", "PR Gate"];
  const branches = {
    main: {
      status: "enforced",
      protection: expected(),
      pending: {
        when: "right after the release PR is opened",
        protection: expected({
          required_status_checks: { strict: false, app_id: 15368, contexts: [...PENDING] },
        }),
      },
    },
  };
  const liveWith = (contexts) => {
    const api = apiResponse();
    api.required_status_checks.contexts = [...contexts];
    api.required_status_checks.checks = contexts.map((context) => ({ context, app_id: 15368 }));
    return api;
  };

  it("reports the pending change without failing while live is the current set", async () => {
    const fetchImpl = mockFetch({ main: [200, apiResponse()] });
    const { exitCode, results, report } = await run({ repo: "o/r", branches, fetchImpl });
    expect(exitCode).toBe(0);
    expect(results).toEqual([{ branch: "main", status: "enforced", outcome: "pending-change" }]);
    expect(report[0]).toBe("OK main: live protection matches.");
    expect(report).toContain("PENDING CHANGE main (not applied yet, by design): 2 difference(s)");
    expect(report).toContain("  When: right after the release PR is opened");
    expect(report.join("\n")).toContain(
      "apply-branch-protection.sh --branch main --target pending --apply"
    );
    expect(report).toContain('  - required check missing live: "PR Gate"');
    expect(report).toContain('  - required check live but not expected: "Rust Code Quality"');
  });

  it("asks for promotion without failing once the pending set is live", async () => {
    const fetchImpl = mockFetch({ main: [200, liveWith(PENDING)] });
    const { exitCode, results, report } = await run({ repo: "o/r", branches, fetchImpl });
    expect(exitCode).toBe(0);
    expect(results[0].outcome).toBe("pending-live");
    expect(report[0]).toBe("PENDING LIVE main: the pending protection is applied.");
    expect(report.join("\n")).toMatch(/move branches\.main\.pending\.protection/);
  });

  it("still fails an enforced branch that matches neither set", async () => {
    const fetchImpl = mockFetch({ main: [200, liveWith(["Something Else"])] });
    const { exitCode, results, report } = await run({ repo: "o/r", branches, fetchImpl });
    expect(exitCode).toBe(1);
    expect(results[0].outcome).toBe("drift");
    // The drift is reported against the current protection, not the pending one.
    expect(report).toContain('  - required check missing live: "Rust Code Quality"');
  });

  it("reports a plain match when the pending set equals the current one", async () => {
    const same = { main: { ...branches.main, pending: { when: "x", protection: expected() } } };
    const fetchImpl = mockFetch({ main: [200, apiResponse()] });
    const { results, report } = await run({ repo: "o/r", branches: same, fetchImpl });
    expect(results[0].outcome).toBe("match");
    expect(report).toEqual(["OK main: live protection matches."]);
  });

  it("reports the committed file's main as a pending change against today's live set", async () => {
    const committed = parseExpected(readFileSync(DEFAULT_FILE, "utf8"));
    const liveNow = liveWith(committed.main.protection.required_status_checks.contexts);
    const fetchImpl = mockFetch({ main: [200, liveNow] });
    const { exitCode, results } = await run({
      repo: "o/r",
      branches: committed,
      only: ["main"],
      fetchImpl,
    });
    expect(exitCode).toBe(0);
    expect(results[0].outcome).toBe("pending-change");
  });
});

describe("resolveToken", () => {
  it("prefers BRANCH_PROTECTION_TOKEN over GH_TOKEN and GITHUB_TOKEN", () => {
    const exec = vi.fn();
    expect(
      resolveToken({ BRANCH_PROTECTION_TOKEN: "a", GH_TOKEN: "b", GITHUB_TOKEN: "c" }, exec)
    ).toBe("a");
    expect(resolveToken({ GITHUB_TOKEN: "c" }, exec)).toBe("c");
    expect(exec).not.toHaveBeenCalled();
  });

  it("falls back to gh auth token, and to empty when gh is unavailable", () => {
    expect(resolveToken({}, () => "gho_x\n")).toBe("gho_x");
    expect(
      resolveToken({}, () => {
        throw new Error("gh not found");
      })
    ).toBe("");
  });
});

describe("parseArgs", () => {
  it("collects repeated --branch and the other options", () => {
    const opts = parseArgs([
      "--repo",
      "o/r",
      "--branch",
      "main",
      "--branch",
      "develop",
      "--summary",
      "s.md",
    ]);
    expect(opts).toMatchObject({ repo: "o/r", only: ["main", "develop"], summary: "s.md" });
  });

  it("accepts --target pending only together with --payload", () => {
    expect(parseArgs(["--payload", "main", "--target", "pending"])).toMatchObject({
      payload: "main",
      target: "pending",
    });
    expect(parseArgs(["--payload", "main"]).target).toBe("protection");
    expect(() => parseArgs(["--target", "pending"])).toThrow(/only applies together/);
    expect(() => parseArgs(["--payload", "main", "--target", "later"])).toThrow(/--target must/);
  });

  it("rejects unknown flags and missing values", () => {
    expect(() => parseArgs(["--nope"])).toThrow(/unknown/);
    expect(() => parseArgs(["--branch"])).toThrow(/needs a value/);
  });

  it("keeps its argv wording and handles =value, repeats and positionals (#7563)", () => {
    expect(() => parseArgs(["--nope"])).toThrow("unknown argument: --nope");
    expect(() => parseArgs(["stray"])).toThrow("unknown argument: stray");
    expect(() => parseArgs(["--repo"])).toThrow("--repo needs a value");
    expect(() => parseArgs(["--repo", "--file", "x"])).toThrow("--repo needs a value");
    expect(parseArgs(["--repo=o/r", "--branch=main", "--branch", "dev"])).toMatchObject({
      repo: "o/r",
      only: ["main", "dev"],
    });
    expect(parseArgs(["--repo", "a/b", "--repo", "c/d"]).repo).toBe("c/d");
  });
});
