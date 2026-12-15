#!/usr/bin/env node
// Release evidence pack for one commit (#7638).
//
// The release plan (#466) freezes develop on one candidate commit and proves
// twelve release gates on it (G1-G12, listed in GATES below). This collects
// that proof on one page: per gate, the newest run that counts, its conclusion,
// date and link, plus the product-run UI review grades, so the maintainer reads
// the freeze evidence in one place instead of a dozen Actions pages.
//
// Which run counts (the `match` of a run item):
//   exact       a run on the candidate commit itself (the push runs, the
//               dispatched Release Candidate, dry run and Update Rehearsal);
//   ancestor    the newest run on the candidate or an earlier develop commit
//               (lanes that are path-filtered, weekly or dispatched by hand); the
//               page says how many commits earlier it ran;
//   descendant  the newest run on a commit that contains the candidate (the
//               tag run: the tag sits on main's merge commit, not on develop).
// For every match the NEWEST counting run decides, so a later red run outranks
// an earlier green one.
//
// The coordinator runs it; it is read-only: it lists runs, jobs, issues and PRs
// with `gh`, reads git history and an optional local grades file. It never
// dispatches, pushes, tags or edits anything. Run it in a clone that has the
// candidate commit (git fetch first).
//
// Usage:
//   node scripts/internal/release-evidence.mjs <sha|ref>
//        [--grades <product-run dir | grades.json>] [--format md|html|json]
//        [--out <file>]
// --grades: the merged UI review of a product run on the candidate
//   (tests/system/artifacts/product-run/<run>/ after product-run-review.py merge).
// Exit codes: 0 page written and no gate is red, 1 page written and at least
// one gate is red, 2 usage / gh / git error.
// Test knob: RELEASE_EVIDENCE_NOW (ISO time printed as "generated").
// The pure helpers are exported for release-evidence.test.mjs.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseCliArgs } from "./cli-args.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { DRY_RUN_JOBS, DRY_RUN_SMOKES } from "./release-cut-readiness.mjs";

/** The tag-run install smokes (release.yml, the published release). */
export const RELEASE_SMOKES = DRY_RUN_SMOKES.map((name) => name.replace(/ \(dry run\)$/, ""));

/** The three Update Rehearsal legs (exact job names in update-rehearsal.yml). */
export const REHEARSAL_JOBS = [
  "AppImage update N -> N+1 (throw-away key, loopback feed)",
  "macOS .app update N -> N+1 (throw-away key, loopback feed)",
  "Windows MSI update N -> N+1 (throw-away key, loopback feed)",
];

/** The lowest UI review grade a surface may have (G5). */
export const MIN_UI_GRADE = 4;

/**
 * The release gates of the release plan (#466). `who: "maintainer"` gates are
 * hands-on: an open item there is shown as waiting, not as red.
 */
export const GATES = [
  {
    id: "G1",
    title: "Build, Code Quality, no ci-red",
    who: "auto",
    items: [
      {
        kind: "run",
        label: "Code Quality (post-merge push run)",
        workflow: "code-quality.yml",
        events: ["push"],
        match: "exact",
      },
      {
        kind: "run",
        label: "Build (post-merge push run)",
        workflow: "build.yml",
        events: ["push"],
        match: "exact",
      },
      { kind: "labelled", label: "Open ci-red issues", issueLabel: "ci-red" },
    ],
  },
  {
    id: "G2",
    title: "Integration on every OS",
    who: "auto",
    items: [
      {
        kind: "run",
        label: "Release Candidate: Full Integration",
        workflow: "release-candidate.yml",
        events: ["workflow_dispatch"],
        match: "exact",
      },
      {
        kind: "nightlies",
        label: "Nightly System Integration, two nights, no absorbed reruns",
        workflow: "system-integration.yml",
        events: ["workflow_dispatch", "schedule"],
        count: 2,
      },
    ],
  },
  {
    id: "G3",
    title: "Installers install, launch, uninstall",
    who: "auto",
    items: [
      {
        kind: "run",
        label: "Release dry run: assets, updater signing, 5 install smokes",
        workflow: "release.yml",
        events: ["workflow_dispatch"],
        match: "exact",
        jobs: [...DRY_RUN_JOBS, ...DRY_RUN_SMOKES],
      },
    ],
  },
  {
    id: "G4",
    title: "Updates work",
    who: "auto",
    items: [
      {
        kind: "run",
        label: "Update Rehearsal on Linux, macOS and Windows",
        workflow: "update-rehearsal.yml",
        events: ["workflow_dispatch", "push"],
        match: "exact",
        jobs: REHEARSAL_JOBS,
      },
    ],
  },
  {
    id: "G5",
    title: "Every feature end to end + UI quality",
    who: "auto",
    items: [
      {
        kind: "run",
        label: "Product Run (Linux, unattended)",
        workflow: "product-run.yml",
        events: ["workflow_dispatch", "push"],
        match: "ancestor",
      },
      { kind: "grades", label: `UI review: no surface below ${MIN_UI_GRADE}` },
    ],
  },
  {
    id: "G6",
    title: "Supply chain and quality bars",
    who: "auto",
    items: [
      {
        kind: "run",
        label: "Security Audit (post-merge push run)",
        workflow: "security-audit.yml",
        events: ["push"],
        match: "exact",
      },
      {
        kind: "run",
        label: "Vendored Forks",
        workflow: "vendored-forks.yml",
        events: ["push", "workflow_dispatch"],
        match: "ancestor",
      },
      {
        kind: "run",
        label: "Coverage (unified, ratchet)",
        workflow: "coverage.yml",
        events: ["push", "workflow_dispatch"],
        match: "ancestor",
      },
      { kind: "labelled", label: "Open supply-chain issues", issueLabel: "supply-chain" },
    ],
  },
  {
    id: "G7",
    title: "Changelog and docs",
    who: "auto",
    items: [
      { kind: "fragments", label: "docs/changes fragments curated into CHANGELOG.md" },
      { kind: "issue", label: "Repository tidy", number: 7627 },
    ],
  },
  {
    id: "G8",
    title: "Mac hands-on",
    who: "maintainer",
    items: [{ kind: "issue", label: "Mac session signed off", number: 471 }],
  },
  {
    id: "G9",
    title: "Windows hands-on",
    who: "maintainer",
    items: [{ kind: "issue", label: "Windows session signed off", number: 474 }],
  },
  {
    id: "G10",
    title: "Pi + serial hands-on",
    who: "maintainer",
    items: [{ kind: "issue", label: "Pi and serial session signed off", number: 470 }],
  },
  {
    id: "G11",
    title: "Licensing + go",
    who: "maintainer",
    items: [{ kind: "releasePr", label: "X11 licensing sign-off ticked in the release PR" }],
  },
  {
    id: "G12",
    title: "Published release is right",
    who: "auto",
    items: [
      {
        kind: "run",
        label: "Release run (tag): verify assets, 5 smokes, mark-latest",
        workflow: "release.yml",
        events: ["push"],
        match: "descendant",
        jobs: ["Verify Release Assets", ...RELEASE_SMOKES, "Mark Latest Release"],
        afterTag: true,
      },
    ],
  },
];

/** Result states, worst first. `waiting` = a maintainer step or the tag is still ahead. */
export const STATES = ["fail", "pending", "missing", "waiting", "pass"];

const SHA_RE = /^[0-9a-f]{40}$/;
const short = (sha) => String(sha ?? "").slice(0, 9);
const byNewest = (a, b) => {
  const t = String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""));
  return t !== 0 ? t : (b.databaseId ?? 0) - (a.databaseId ?? 0);
};
const runLink = (run) => ({
  text: `${run.databaseId}${run.attempt > 1 ? ` (attempt ${run.attempt})` : ""}`,
  url: run.url,
});

/** The worst state of a list (`pass` for an empty one). */
export function worst(states) {
  let index = STATES.length - 1;
  for (const s of states) index = Math.min(index, STATES.indexOf(s));
  return STATES[index];
}

/**
 * Which runs count for a match, newest first.
 *
 * @param {Array<object>} runs `gh run list --json databaseId,status,conclusion,headSha,event,createdAt,url,attempt`
 * @param {{ events: string[], match: string }} item
 * @param {(runSha: string) => { kind: "same" | "earlier" | "later" | "other", behind?: number }} relate
 */
export function countingRuns(runs, item, relate) {
  const allowed = {
    exact: ["same"],
    ancestor: ["same", "earlier"],
    descendant: ["same", "later"],
  }[item.match ?? "exact"];
  return (Array.isArray(runs) ? runs : [])
    .filter((r) => r && item.events.includes(r.event))
    .filter((r) => allowed.includes(relate(r.headSha).kind))
    .sort(byNewest);
}

/** The first job of `wanted` that is missing or not green, or null. */
export function badJob(jobs, wanted) {
  for (const name of wanted ?? []) {
    const legs = (jobs ?? []).filter((j) => j.name === name || j.name.startsWith(`${name} / `));
    if (legs.length === 0) return `no '${name}' job`;
    const bad = legs.find((j) => j.conclusion !== "success");
    if (bad) return `'${bad.name}' concluded '${bad.conclusion ?? bad.status}'`;
  }
  return null;
}

/**
 * Grade one run item.
 *
 * @returns {{ state: string, detail: string, links: Array<{text: string, url: string}>, date?: string }}
 */
export function evaluateRunItem(runs, item, relate, jobsOf) {
  const counting = countingRuns(runs, item, relate);
  if (counting.length === 0) {
    const where = {
      exact: "on this commit",
      ancestor: "on this commit or an earlier develop commit",
      descendant: "on a commit that contains this one",
    }[item.match ?? "exact"];
    return {
      state: item.afterTag ? "waiting" : "missing",
      detail: item.afterTag ? "runs after the tag is pushed" : `no run ${where}`,
      links: [],
    };
  }
  const run = counting[0];
  const base = { links: [runLink(run)], date: run.createdAt };
  const rel = relate(run.headSha);
  const on =
    rel.kind === "earlier"
      ? `on ${short(run.headSha)}, ${rel.behind ?? "?"} commit(s) earlier`
      : rel.kind === "later"
        ? `on ${short(run.headSha)}, which contains this commit`
        : "";
  const suffix = on ? ` (${on})` : "";
  if (run.status !== "completed") {
    return { ...base, state: "pending", detail: `still ${run.status}${suffix}` };
  }
  if (run.conclusion !== "success") {
    return { ...base, state: "fail", detail: `concluded '${run.conclusion}'${suffix}` };
  }
  if (item.jobs?.length) {
    const bad = badJob(jobsOf(run.databaseId), item.jobs);
    if (bad) return { ...base, state: "fail", detail: `${bad}${suffix}` };
  }
  const reran = run.attempt > 1 ? `, attempt ${run.attempt}` : "";
  return { ...base, state: "pass", detail: `success${reran}${suffix}` };
}

/**
 * Grade the nightly System Integration: the newest `count` finished runs on
 * this commit or before it must be green on their first attempt (#6353: a
 * rerun absorbs a flake instead of proving there is none).
 */
export function evaluateNightlies(runs, item, relate) {
  const finished = countingRuns(runs, { ...item, match: "ancestor" }, relate).filter(
    (r) => r.status === "completed"
  );
  const nights = finished.slice(0, item.count);
  const links = nights.map(runLink);
  const date = nights[0]?.createdAt;
  if (nights.length < item.count) {
    return {
      state: "missing",
      detail: `${nights.length} of ${item.count} finished nightly runs found`,
      links,
      date,
    };
  }
  const red = nights.find((r) => r.conclusion !== "success");
  if (red) {
    return { state: "fail", detail: `${red.databaseId} concluded '${red.conclusion}'`, links, date };
  }
  const rerun = nights.find((r) => r.attempt > 1);
  if (rerun) {
    return {
      state: "fail",
      detail: `${rerun.databaseId} went green only on attempt ${rerun.attempt} (absorbed rerun)`,
      links,
      date,
    };
  }
  return { state: "pass", detail: `${item.count} green nights, first attempt`, links, date };
}

/** Grade an "open issues with this label" item: none open is green. */
export function evaluateLabelled(issues, item) {
  const open = Array.isArray(issues) ? issues : [];
  if (open.length === 0) return { state: "pass", detail: "none open", links: [] };
  return {
    state: "fail",
    detail: `${open.length} open: ${open.map((i) => `#${i.number}`).join(", ")}`,
    links: open.map((i) => ({ text: `#${i.number}`, url: i.url })),
  };
}

/** Grade an issue that closes when its step is done. */
export function evaluateIssue(issue, item, who) {
  const links = issue?.url ? [{ text: `#${item.number}`, url: issue.url }] : [];
  if (issue?.state === "CLOSED") {
    return { state: "pass", detail: `#${item.number} closed`, links, date: issue.closedAt };
  }
  return {
    state: who === "maintainer" ? "waiting" : "fail",
    detail: `#${item.number} is still open`,
    links,
  };
}

/** Grade the docs/changes fragments still on the commit (README.md stays). */
export function evaluateFragments(paths) {
  const left = (paths ?? []).filter(
    (p) => p.startsWith("docs/changes/") && p.endsWith(".md") && p !== "docs/changes/README.md"
  );
  if (left.length === 0) return { state: "pass", detail: "no fragment left", links: [] };
  return { state: "fail", detail: `${left.length} fragment(s) left in docs/changes`, links: [] };
}

/** The X11 sign-off line release-cut.sh puts into the release PR body. */
const X11_TICKED = /^\s*-\s*\[[xX]\]\s*X11 licensing: maintainer sign-off/m;

/** Grade G11 from the newest "chore: release v..." PR into main. */
export function evaluateReleasePr(prs) {
  const pr = (Array.isArray(prs) ? prs : [])
    .filter((p) => /^chore: release v\d/.test(p.title ?? ""))
    .sort((a, b) => (b.number ?? 0) - (a.number ?? 0))[0];
  if (!pr) return { state: "waiting", detail: "the release PR is not open yet", links: [] };
  const links = [{ text: `#${pr.number}`, url: pr.url }];
  if (X11_TICKED.test(pr.body ?? "")) {
    return { state: "pass", detail: `ticked in #${pr.number} (${pr.state})`, links };
  }
  return { state: "waiting", detail: `not ticked yet in #${pr.number}`, links };
}

/**
 * Grade the product-run UI review (review/grades.json, schema 1).
 *
 * @param {object | null} doc the parsed grades.json
 * @param {{ commit?: string | null, relate: Function, source?: string }} ctx
 * @returns {{ state: string, detail: string, links: [], table: Array<object> }}
 */
export function evaluateGrades(doc, { commit, relate, source }) {
  if (!doc) {
    return {
      state: "missing",
      detail: "no grades given (--grades <product-run dir>)",
      links: [],
      table: [],
    };
  }
  const surfaces = doc.surfaces && typeof doc.surfaces === "object" ? doc.surfaces : {};
  const table = Object.entries(surfaces)
    .map(([surface, g]) => ({
      surface,
      grade: typeof g?.grade === "number" ? g.grade : null,
      previous: typeof g?.previous_grade === "number" ? g.previous_grade : null,
      reason: Array.isArray(g?.reasons) && g.reasons.length ? String(g.reasons[0]) : "",
    }))
    .sort((a, b) => a.surface.localeCompare(b.surface));
  const run = `run ${doc.run_id ?? "?"}${doc.round ? `, loop round ${doc.round}` : ""}`;
  let where = "";
  if (commit) {
    const rel = relate(commit);
    if (rel.kind === "earlier") where = `, on ${short(commit)}, ${rel.behind ?? "?"} commit(s) earlier`;
    else if (rel.kind !== "same") where = `, on ${short(commit)}, NOT an ancestor of this commit`;
  } else {
    where = ", commit unknown (no run-info.json)";
  }
  const label = `${run}${where}${source ? ` (${source})` : ""}`;
  if (table.length === 0) {
    return { state: "missing", detail: `${label}: no surface graded`, links: [], table };
  }
  const ungraded = table.filter((r) => r.grade === null);
  const low = table.filter((r) => r.grade !== null && r.grade < MIN_UI_GRADE);
  const minGrade = Math.min(...table.filter((r) => r.grade !== null).map((r) => r.grade));
  const unrelated = commit && !["same", "earlier"].includes(relate(commit).kind);
  if (low.length > 0) {
    return {
      state: "fail",
      detail: `${label}: ${low.map((r) => `${r.surface} ${r.grade}`).join(", ")} below ${MIN_UI_GRADE}`,
      links: [],
      table,
    };
  }
  if (ungraded.length > 0 || unrelated) {
    const why = ungraded.length
      ? `${ungraded.length} surface(s) not graded`
      : "graded on a commit that is not in this one";
    return { state: "missing", detail: `${label}: ${why}`, links: [], table };
  }
  return {
    state: "pass",
    detail: `${label}: ${table.length} surfaces, lowest grade ${minGrade}`,
    links: [],
    table,
  };
}

/**
 * Collect the evidence with injected IO.
 *
 * @param {object} io
 * @param {string} io.sha the candidate commit (40 hex)
 * @param {(args: string[]) => string} io.gh run `gh`, return stdout (throws on failure)
 * @param {(args: string[]) => string} io.git run `git`, return stdout (throws on failure)
 * @param {{ doc: object, commit: string | null, source: string } | null} [io.grades]
 * @param {Date} io.now
 */
export function collectEvidence({ sha, gh, git, grades = null, now }) {
  const json = (args) => JSON.parse(gh(args) || "[]");
  const [subject = "", date = ""] = git(["show", "-s", "--format=%s%n%cI", sha]).split("\n");

  const relations = new Map();
  const relate = (runSha) => {
    if (!runSha) return { kind: "other" };
    if (runSha === sha) return { kind: "same" };
    if (relations.has(runSha)) return relations.get(runSha);
    const isAncestor = (a, b) => {
      try {
        git(["merge-base", "--is-ancestor", a, b]);
        return true;
      } catch {
        // Not an ancestor, or a commit this clone does not have.
        return false;
      }
    };
    let rel = { kind: "other" };
    if (isAncestor(runSha, sha)) {
      const behind = Number.parseInt(git(["rev-list", "--count", `${runSha}..${sha}`]).trim(), 10);
      rel = { kind: "earlier", behind: Number.isFinite(behind) ? behind : undefined };
    } else if (isAncestor(sha, runSha)) {
      rel = { kind: "later" };
    }
    relations.set(runSha, rel);
    return rel;
  };

  const RUN_FIELDS = "databaseId,status,conclusion,headSha,event,createdAt,url,attempt";
  const runCache = new Map();
  const runsFor = (item) => {
    const scope = item.kind === "nightlies" ? "ancestor" : item.match;
    const key = `${item.workflow}:${scope}`;
    if (!runCache.has(key)) {
      const filter =
        scope === "exact"
          ? ["--commit", sha]
          : scope === "descendant"
            ? ["--event", "push"]
            : ["--branch", "develop"];
      runCache.set(
        key,
        json([
          "run",
          "list",
          "--workflow",
          item.workflow,
          ...filter,
          "--limit",
          "50",
          "--json",
          RUN_FIELDS,
        ])
      );
    }
    return runCache.get(key);
  };
  const jobsOf = (id) =>
    json(["run", "view", String(id), "--json", "jobs", "--jq", ".jobs"]) ?? [];

  let gradeTable = [];
  const gates = GATES.map((gate) => {
    const items = gate.items.map((item) => {
      let result;
      switch (item.kind) {
        case "run":
          result = evaluateRunItem(runsFor(item), item, relate, jobsOf);
          break;
        case "nightlies":
          result = evaluateNightlies(runsFor(item), item, relate);
          break;
        case "labelled":
          result = evaluateLabelled(
            json([
              "issue",
              "list",
              "--label",
              item.issueLabel,
              "--state",
              "open",
              "--limit",
              "100",
              "--json",
              "number,title,url",
            ]),
            item
          );
          break;
        case "issue":
          result = evaluateIssue(
            json(["issue", "view", String(item.number), "--json", "state,url,closedAt"]),
            item,
            gate.who
          );
          break;
        case "fragments":
          result = evaluateFragments(
            git(["ls-tree", "-r", "--name-only", sha, "--", "docs/changes"])
              .split("\n")
              .filter(Boolean)
          );
          break;
        case "releasePr":
          result = evaluateReleasePr(
            json([
              "pr",
              "list",
              "--base",
              "main",
              "--state",
              "all",
              "--search",
              "chore: release in:title",
              "--limit",
              "20",
              "--json",
              "number,title,body,url,state",
            ])
          );
          break;
        case "grades": {
          const g = evaluateGrades(grades?.doc ?? null, {
            commit: grades?.commit ?? null,
            relate,
            source: grades?.source,
          });
          gradeTable = g.table;
          result = { state: g.state, detail: g.detail, links: g.links };
          break;
        }
        default:
          throw new Error(`unknown evidence kind '${item.kind}'`);
      }
      return { label: item.label, ...result };
    });
    return {
      id: gate.id,
      title: gate.title,
      who: gate.who,
      state: worst(items.map((i) => i.state)),
      items,
    };
  });
  return {
    sha,
    subject,
    date: date.trim(),
    generated: now.toISOString(),
    gates,
    grades: gradeTable,
    counts: Object.fromEntries(
      STATES.map((s) => [s, gates.filter((g) => g.state === s).length])
    ),
  };
}

const LABEL = {
  pass: "PASS",
  fail: "FAIL",
  pending: "RUNNING",
  missing: "MISSING",
  waiting: "WAITING",
};

const mdCell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const day = (iso) => (iso ? String(iso).slice(0, 10) : "");

/** Render the evidence as one Markdown page. */
export function renderMarkdown(ev) {
  const lines = [
    `# Release evidence for ${short(ev.sha)}`,
    "",
    `- Commit: \`${ev.sha}\` (${day(ev.date)}) ${mdCell(ev.subject)}`,
    `- Generated: ${ev.generated}`,
    `- Gates: ${STATES.filter((s) => ev.counts[s])
      .map((s) => `${ev.counts[s]} ${LABEL[s].toLowerCase()}`)
      .join(", ")}`,
    "",
    "| Gate | Result | Evidence | Detail | Run | Date |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const gate of ev.gates) {
    gate.items.forEach((item, i) => {
      const head = i === 0 ? `**${gate.id}** ${mdCell(gate.title)}` : "";
      const links = item.links
        .map((l) => (l.url ? `[${mdCell(l.text)}](${l.url})` : mdCell(l.text)))
        .join(", ");
      lines.push(
        `| ${head} | ${LABEL[item.state]} | ${mdCell(item.label)} | ${mdCell(item.detail)} | ` +
          `${links} | ${day(item.date)} |`
      );
    });
  }
  lines.push("", "## Product-run UI grades", "");
  if (ev.grades.length === 0) {
    lines.push("No merged UI review given.");
  } else {
    lines.push("| Surface | Grade | Previous | Reviewer's reason |", "| --- | --- | --- | --- |");
    for (const g of ev.grades) {
      lines.push(
        `| ${mdCell(g.surface)} | ${g.grade ?? "-"} | ${g.previous ?? "-"} | ${mdCell(g.reason)} |`
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const safeUrl = (url) => (/^https:\/\//.test(String(url ?? "")) ? esc(url) : "");

/** Render the evidence as one self-contained HTML page. */
export function renderHtml(ev) {
  const rows = ev.gates
    .flatMap((gate) =>
      gate.items.map((item, i) => {
        const head =
          i === 0
            ? `<th rowspan="${gate.items.length}" scope="rowgroup">${esc(gate.id)}<br>` +
              `<span class="t">${esc(gate.title)}</span></th>`
            : "";
        const links = item.links
          .map((l) =>
            safeUrl(l.url) ? `<a href="${safeUrl(l.url)}">${esc(l.text)}</a>` : esc(l.text)
          )
          .join(", ");
        return (
          `<tr>${head}<td class="s ${item.state}">${LABEL[item.state]}</td>` +
          `<td>${esc(item.label)}</td><td>${esc(item.detail)}</td><td>${links}</td>` +
          `<td>${esc(day(item.date))}</td></tr>`
        );
      })
    )
    .join("\n");
  const grades =
    ev.grades.length === 0
      ? "<p>No merged UI review given.</p>"
      : "<table><thead><tr><th>Surface</th><th>Grade</th><th>Previous</th>" +
        "<th>Reviewer's reason</th></tr></thead><tbody>" +
        ev.grades
          .map(
            (g) =>
              `<tr><td>${esc(g.surface)}</td><td class="s ${
                g.grade !== null && g.grade >= MIN_UI_GRADE ? "pass" : "fail"
              }">${g.grade ?? "-"}</td><td>${g.previous ?? "-"}</td><td>${esc(g.reason)}</td></tr>`
          )
          .join("") +
        "</tbody></table>";
  const summary = STATES.filter((s) => ev.counts[s])
    .map((s) => `${ev.counts[s]} ${LABEL[s].toLowerCase()}`)
    .join(", ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Release evidence ${esc(short(ev.sha))}</title>
<style>
body{font:14px/1.45 system-ui,sans-serif;margin:2rem;color:#1d1d1f;background:#fff}
table{border-collapse:collapse;margin:1rem 0;width:100%}
th,td{border:1px solid #d0d0d5;padding:.35rem .5rem;text-align:left;vertical-align:top}
th .t{font-weight:400}
.s{font-weight:600;white-space:nowrap}
.pass{color:#1a7f37}.fail{color:#cf222e}.pending,.missing{color:#9a6700}.waiting{color:#57606a}
code{font-size:13px}
</style>
</head>
<body>
<h1>Release evidence for ${esc(short(ev.sha))}</h1>
<p>Commit <code>${esc(ev.sha)}</code> (${esc(day(ev.date))}) ${esc(ev.subject)}<br>
Generated ${esc(ev.generated)}. Gates: ${esc(summary)}.</p>
<table>
<thead><tr><th>Gate</th><th>Result</th><th>Evidence</th><th>Detail</th><th>Run</th><th>Date</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<h2>Product-run UI grades</h2>
${grades}
</body>
</html>
`;
}

/**
 * Read a product run's merged UI review: a run dir (its review/grades.json and
 * run-info.json) or a grades.json path.
 *
 * @returns {{ doc: object, commit: string | null, source: string }}
 */
export function readGrades(target, read = (p) => readFileSync(p, "utf8")) {
  const isDir = existsSync(target) && statSync(target).isDirectory();
  const gradesPath = isDir ? path.join(target, "review", "grades.json") : target;
  const runDir = isDir ? target : path.dirname(path.dirname(gradesPath));
  const doc = JSON.parse(read(gradesPath));
  let commit = null;
  try {
    const info = JSON.parse(read(path.join(runDir, "run-info.json")));
    if (typeof info?.commit === "string" && info.commit.trim()) commit = info.commit.trim();
  } catch {
    // No run-info.json: the page says the commit is unknown.
  }
  return { doc, commit, source: path.basename(runDir) };
}

const USAGE =
  "usage: release-evidence.mjs <sha|ref> [--grades <product-run dir | grades.json>] " +
  "[--format md|html|json] [--out <file>]";

/** Parse argv; returns the options or `{ error }`. */
export function parseArgs(argv) {
  let parsed;
  try {
    parsed = parseCliArgs(argv, {
      options: {
        grades: { type: "string" },
        format: { type: "string" },
        out: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: true,
      unknown: (arg) => `unknown argument: ${arg}`,
      missingValue: (flag) => `${flag} needs a value`,
    });
  } catch (err) {
    return { error: err.message };
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length !== 1) return { error: "give exactly one commit (sha or ref)" };
  const format = values.format ?? "md";
  if (!["md", "html", "json"].includes(format)) {
    return { error: `--format must be md, html or json, not '${format}'` };
  }
  return { ref: positionals[0], grades: values.grades, format, out: values.out };
}

function firstLine(err) {
  return (
    String(err?.stderr || err?.message || err)
      .trim()
      .split("\n")[0] || "unknown error"
  );
}

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  if (opts.error) {
    console.error(`release-evidence: ${opts.error}\n${USAGE}`);
    return 2;
  }
  const run = (cmd) => (args) =>
    execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const now = process.env.RELEASE_EVIDENCE_NOW
    ? new Date(process.env.RELEASE_EVIDENCE_NOW)
    : new Date();
  if (Number.isNaN(now.getTime())) {
    console.error("release-evidence: RELEASE_EVIDENCE_NOW is not a date");
    return 2;
  }
  let sha;
  try {
    sha = run("git")(["rev-parse", "--verify", `${opts.ref}^{commit}`]).trim();
  } catch {
    console.error(`release-evidence: '${opts.ref}' is not a commit here (git fetch first?)`);
    return 2;
  }
  if (!SHA_RE.test(sha)) {
    console.error(`release-evidence: '${opts.ref}' did not resolve to a sha`);
    return 2;
  }
  let evidence;
  try {
    const grades = opts.grades ? readGrades(opts.grades) : null;
    evidence = collectEvidence({ sha, gh: run("gh"), git: run("git"), grades, now });
  } catch (err) {
    console.error(`release-evidence: ${firstLine(err)}`);
    return 2;
  }
  const page =
    opts.format === "json"
      ? `${JSON.stringify(evidence, null, 2)}\n`
      : opts.format === "html"
        ? renderHtml(evidence)
        : renderMarkdown(evidence);
  if (opts.out) {
    writeFileSync(opts.out, page);
    console.error(`release-evidence: wrote ${opts.out}`);
  } else {
    process.stdout.write(page);
  }
  return evidence.counts.fail > 0 ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
