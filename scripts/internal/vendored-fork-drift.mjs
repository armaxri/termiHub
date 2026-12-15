#!/usr/bin/env node
// Upstream drift + advisory watch for the vendored forks.
//
// A path / [patch.crates-io] fork is invisible to `cargo update`, Dependabot,
// cargo-audit and cargo-deny: none of them will ever tell us that upstream fixed
// a decoder bug or that a RustSec advisory names the crate we forked. This
// script closes that gap for every entry in crates/vendor/vendored-forks.json by asking:
//
//   1. crates.io  — is there a stable upstream release newer than the version we
//                   last reviewed (`reviewed_version`)?
//   2. GitHub     — which upstream commits touching the forked crate
//                   (`upstream_path`) landed after the last reviewed commit
//                   (`reviewed_commit`)? Catches fixes before they are released.
//   3. OSV        — which advisories (OSV ingests the RustSec advisory-db and
//                   GHSA) affect the upstream crate at our `base_version`? Minus
//                   the ones listed in `acknowledged_advisories`.
//
// The register's "watched" array lists non-forked crates whose upstream is
// watched too (#7511): the `ironrdp-*` crates the RDP sidecar takes from
// crates.io. `cargo update` stays on the locked semver line, so nothing else
// says when upstream lands a client-path fix on master or releases a breaking
// minor. For them the script asks (1) and (2) only, and reports them in their
// own section; OSV is skipped because cargo-audit / cargo-deny already see
// non-forked crates in crates/rdp-sidecar/Cargo.lock.
//
// It needs no build and no Cargo toolchain, only node_modules (`pnpm install`)
// for the semver package (#7565). It writes a Markdown report and, on
// GitHub Actions, the outputs `attention` (true/false) and `digest` (stable hash
// of the findings, for idempotent issue updates) to $GITHUB_OUTPUT. The Vendored
// Forks workflow turns that into one tracking issue.
//
// Usage: node scripts/internal/vendored-fork-drift.mjs [--root <repo-dir>] [--out <report.md>]
// Env:   GITHUB_TOKEN / GH_TOKEN (optional locally; raises the GitHub API rate limit).
// Exit:  0 whether or not drift was found; 1 when an upstream query failed.
// The pure helpers are exported for unit testing (vendored-fork-drift.test.mjs).

import { appendFileSync, readFileSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { fileURLToPath } from "url";
import path from "path";
import { isMainModule } from "./is-main-module.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MANIFEST = "crates/vendor/vendored-forks.json";
const USER_AGENT = "termiHub-vendored-fork-drift (https://github.com/armaxri/termiHub)";

/** Commits listed per fork in the report; the count is always complete. */
const MAX_LISTED_COMMITS = 30;

/**
 * Commits listed per watched crate. Lower than for forks: about 17 IronRDP
 * crates share one report, which is also the tracking-issue body (64 KiB cap).
 */
const MAX_LISTED_WATCHED_COMMITS = 10;

// semver is loaded lazily so a checkout without node_modules fails with a
// clear instruction instead of ERR_MODULE_NOT_FOUND at import time (#7565).
const semver = await import("semver").then(
  (mod) => mod.default ?? mod,
  (error) => {
    if (error?.code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
);

/**
 * Compare two versions by SemVer 2.0.0 precedence (the `semver` package):
 * numeric pre-release identifiers compare numerically (`rc.10` > `rc.9`), a
 * pre-release sorts below its release, and build metadata is ignored.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} negative if a < b, 0 if equal, positive if a > b.
 * @throws {Error} when either is not a valid semver, or semver is not installed.
 */
export function compareVersions(a, b) {
  if (semver === null) {
    throw new Error(
      "semver is not installed: run `pnpm install --frozen-lockfile` first " +
        "(vendored-fork-drift.mjs compares versions with it, #7565)"
    );
  }
  for (const v of [a, b]) {
    if (semver.valid(v) === null) throw new Error(`not a valid semver version: ${v}`);
  }
  return semver.compare(a, b);
}

/**
 * "https://github.com/owner/repo(.git)" -> "owner/repo".
 *
 * @param {string} url
 * @returns {string}
 */
export function githubSlug(url) {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!match) throw new Error(`not a GitHub repository URL: ${url}`);
  return match[1];
}

/**
 * Decide what needs attention for one fork, given the upstream data.
 *
 * @param {object} fork - one vendored-forks.json entry.
 * @param {object} upstream
 * @param {string | null} upstream.latestVersion - newest stable crates.io version.
 * @param {Array<{ sha: string, date: string, message: string, url: string }>} upstream.commits
 *   upstream commits touching the forked crate after `reviewed_commit`.
 * @param {Array<{ id: string, aliases: string[], summary: string, url: string }>} upstream.advisories
 *   advisories affecting the upstream crate at `base_version`.
 */
export function evaluateFork(fork, { latestVersion, commits, advisories }) {
  const acknowledged = new Set((fork.acknowledged_advisories ?? []).map((ack) => ack.id));
  const openAdvisories = advisories.filter(
    (adv) => !acknowledged.has(adv.id) && !adv.aliases.some((alias) => acknowledged.has(alias))
  );
  const newRelease =
    latestVersion !== null && compareVersions(latestVersion, fork.reviewed_version) > 0
      ? latestVersion
      : null;
  const reasons = [];
  if (openAdvisories.length > 0) {
    reasons.push(`${openAdvisories.length} advisory(ies) affect upstream ${fork.base_version}`);
  }
  if (newRelease) reasons.push(`upstream released ${newRelease}`);
  if (commits.length > 0) reasons.push(`${commits.length} new upstream commit(s)`);
  return {
    fork,
    latestVersion,
    newRelease,
    commits,
    openAdvisories,
    acknowledgedCount: advisories.length - openAdvisories.length,
    attention: reasons.length > 0,
    reasons,
  };
}

/**
 * Decide what needs attention for one watched (non-forked) crate: a crates.io
 * release newer than `reviewed_version`, or upstream commits under
 * `upstream_path` after `reviewed_commit`. No advisories: cargo-audit and
 * cargo-deny already cover crates consumed from crates.io.
 *
 * @param {object} entry - one vendored-forks.json "watched" entry.
 * @param {object} upstream
 * @param {string | null} upstream.latestVersion - newest stable crates.io version.
 * @param {Array<{ sha: string, date: string, message: string, url: string }>} upstream.commits
 */
export function evaluateWatched(entry, { latestVersion, commits }) {
  const newRelease =
    latestVersion !== null && compareVersions(latestVersion, entry.reviewed_version) > 0
      ? latestVersion
      : null;
  const reasons = [];
  if (newRelease) reasons.push(`upstream released ${newRelease}`);
  if (commits.length > 0) reasons.push(`${commits.length} new upstream commit(s)`);
  return {
    entry,
    latestVersion,
    newRelease,
    commits,
    attention: reasons.length > 0,
    reasons,
  };
}

/**
 * Stable digest of the findings (not of timestamps), so the tracking issue is
 * only rewritten when something actually changed.
 *
 * @param {ReturnType<typeof evaluateFork>[]} results
 * @param {ReturnType<typeof evaluateWatched>[]} [watched] - watched-crate results.
 * @returns {string}
 */
export function findingsDigest(results, watched = []) {
  const identity = results.map((r) => ({
    crate: r.fork.crate,
    release: r.newRelease,
    commits: r.commits.map((c) => c.sha),
    advisories: r.openAdvisories.map((a) => a.id).sort(),
  }));
  for (const w of watched) {
    identity.push({
      watched: w.entry.crate,
      release: w.newRelease,
      commits: w.commits.map((c) => c.sha),
    });
  }
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 16);
}

/**
 * Render the Markdown report (also used verbatim as the tracking-issue body).
 *
 * @param {ReturnType<typeof evaluateFork>[]} results
 * @param {{ generatedAt: string, runUrl?: string | null, digest: string, repoUrl?: string }} meta
 * @param {ReturnType<typeof evaluateWatched>[]} [watched] - watched-crate results, rendered in
 *   their own section.
 * @returns {string}
 */
export function renderReport(
  results,
  { generatedAt, runUrl = null, digest, repoUrl = "https://github.com/armaxri/termiHub" },
  watched = []
) {
  const attention = results.filter((r) => r.attention);
  const out = [];
  out.push("## Vendored fork upstream drift");
  out.push("");
  out.push(
    attention.length > 0
      ? `**${attention.length} of ${results.length} vendored fork(s) need a review.**`
      : `All ${results.length} vendored fork(s) are level with the reviewed upstream state.`
  );
  out.push("");
  out.push(
    "Forks are consumed by path / `[patch.crates-io]`, so `cargo update`, cargo-audit and " +
      "cargo-deny never see upstream fixes or advisories for them. Register: " +
      `[\`crates/vendor/vendored-forks.json\`](${repoUrl}/blob/develop/vendor/vendored-forks.json); process: ` +
      `[docs/supply-chain.md → Vendored forks](${repoUrl}/blob/develop/docs/supply-chain.md#vendored-forks).`
  );
  out.push("");
  out.push(
    "| Fork | Base | Reviewed up to | Latest on crates.io | New upstream commits | Open advisories |"
  );
  out.push("| --- | --- | --- | --- | --- | --- |");
  for (const r of results) {
    const f = r.fork;
    out.push(
      `| \`${f.path}\` | ${f.base_version} | ${f.reviewed_version} (\`${f.reviewed_commit.slice(0, 9)}\`) | ` +
        `${r.latestVersion ?? "?"}${r.newRelease ? " ⚠" : ""} | ${r.commits.length}${r.commits.length ? " ⚠" : ""} | ` +
        `${r.openAdvisories.length}${r.openAdvisories.length ? " ⚠" : ""} |`
    );
  }
  for (const r of results.filter((x) => x.attention)) {
    const f = r.fork;
    out.push("");
    out.push(`### \`${f.crate}\` — ${r.reasons.join("; ")}`);
    out.push("");
    out.push(`Upstream: ${f.upstream_repo}${f.upstream_path ? ` (\`${f.upstream_path}\`)` : ""}`);
    if (r.openAdvisories.length > 0) {
      out.push("");
      out.push(`**Advisories affecting upstream ${f.base_version}** (highest priority):`);
      out.push("");
      for (const adv of r.openAdvisories) {
        const aliases = adv.aliases.length ? ` (${adv.aliases.join(", ")})` : "";
        out.push(`- [${adv.id}](${adv.url})${aliases} — ${adv.summary || "no summary"}`);
      }
    }
    if (r.newRelease) {
      out.push("");
      out.push(
        `**New release:** ${f.crate} ${r.newRelease} ` +
          `(https://crates.io/crates/${f.watch.crates_io}/${r.newRelease}); reviewed up to ${f.reviewed_version}.`
      );
    }
    if (r.commits.length > 0) {
      out.push("");
      out.push(`**Upstream commits after \`${f.reviewed_commit.slice(0, 9)}\`:**`);
      out.push("");
      for (const c of r.commits.slice(0, MAX_LISTED_COMMITS)) {
        out.push(`- [\`${c.sha.slice(0, 9)}\`](${c.url}) ${c.date.slice(0, 10)} — ${c.message}`);
      }
      if (r.commits.length > MAX_LISTED_COMMITS) {
        out.push(`- … and ${r.commits.length - MAX_LISTED_COMMITS} more`);
      }
    }
  }
  out.push(...renderWatchedSection(watched));
  if (attention.length > 0) {
    out.push("");
    out.push("### How to resolve");
    out.push("");
    out.push(
      "1. Read the listed commits/releases/advisories. Port every security or robustness fix " +
        "that reaches our fork, or re-base the fork on the new upstream release (then update " +
        "`base_*` in the register and the fork README)."
    );
    out.push(
      "2. Bump `reviewed_version` / `reviewed_commit` in `crates/vendor/vendored-forks.json` to the " +
        "upstream state you reviewed."
    );
    out.push(
      "3. An advisory that does not apply to the fork goes into `acknowledged_advisories` with " +
        "a reason. The next weekly run closes this issue once nothing is left."
    );
  }
  if (watched.some((w) => w.attention)) {
    out.push("");
    out.push("### How to resolve (watched crates)");
    out.push("");
    out.push(
      "1. Read the listed releases and commits. A fix that matters is adopted by bumping the " +
        "crate in `crates/rdp-sidecar/Cargo.toml` (a new 0.y minor is a breaking release: port the " +
        "sidecar code), or by a fork if it cannot wait for a release."
    );
    out.push(
      "2. Bump `reviewed_version` / `reviewed_commit` of the `watched` entry in " +
        "`crates/vendor/vendored-forks.json` to the upstream state you reviewed, and drop a `pending` " +
        "fix once a release you adopted contains it."
    );
  }
  out.push("");
  out.push(`_Generated ${generatedAt}${runUrl ? ` by [this run](${runUrl})` : ""}._`);
  out.push("");
  out.push(`<!-- vendored-fork-drift digest: ${digest} -->`);
  return `${out.join("\n")}\n`;
}

/**
 * The report section for the watched (non-forked) crates. Empty when the
 * register watches none.
 *
 * @param {ReturnType<typeof evaluateWatched>[]} watched
 * @returns {string[]} report lines.
 */
export function renderWatchedSection(watched) {
  if (watched.length === 0) return [];
  const attention = watched.filter((w) => w.attention);
  const out = [];
  out.push("");
  out.push("## Watched upstream crates (not forked)");
  out.push("");
  out.push(
    attention.length > 0
      ? `**${attention.length} of ${watched.length} watched crate(s) moved upstream.**`
      : `All ${watched.length} watched crate(s) are level with the reviewed upstream state.`
  );
  out.push("");
  out.push(
    "Consumed from crates.io, so cargo-audit and cargo-deny cover their advisories; but " +
      "`cargo update` stays on the locked line and never reports a fix on upstream master or a " +
      "breaking minor release (#7511)."
  );
  out.push("");
  out.push(
    "| Crate | Reviewed up to | Latest on crates.io | New upstream commits | Pending fixes |"
  );
  out.push("| --- | --- | --- | --- | --- |");
  for (const w of watched) {
    const e = w.entry;
    const pending = Array.isArray(e.pending) ? e.pending.length : 0;
    out.push(
      `| \`${e.crate}\` | ${e.reviewed_version} (\`${e.reviewed_commit.slice(0, 9)}\`) | ` +
        `${w.latestVersion ?? "?"}${w.newRelease ? " ⚠" : ""} | ` +
        `${w.commits.length}${w.commits.length ? " ⚠" : ""} | ${pending} |`
    );
  }
  for (const w of attention) {
    const e = w.entry;
    out.push("");
    out.push(`### Watched \`${e.crate}\` — ${w.reasons.join("; ")}`);
    out.push("");
    out.push(`Upstream: ${e.upstream_repo}${e.upstream_path ? ` (\`${e.upstream_path}\`)` : ""}`);
    out.push("");
    out.push(`Why it is watched: ${e.reason}`);
    if (Array.isArray(e.pending) && e.pending.length > 0) {
      out.push("");
      out.push("**Pending upstream fixes** (check whether this release carries them):");
      out.push("");
      for (const fix of e.pending) {
        const commit = fix.upstream_commit ? ` (\`${fix.upstream_commit.slice(0, 9)}\`)` : "";
        out.push(`- ${fix.summary}${commit}`);
      }
    }
    if (w.newRelease) {
      out.push("");
      out.push(
        `**New release:** ${e.crate} ${w.newRelease} ` +
          `(https://crates.io/crates/${e.watch.crates_io}/${w.newRelease}); reviewed up to ${e.reviewed_version}.`
      );
    }
    if (w.commits.length > 0) {
      out.push("");
      out.push(`**Upstream commits after \`${e.reviewed_commit.slice(0, 9)}\`:**`);
      out.push("");
      for (const c of w.commits.slice(0, MAX_LISTED_WATCHED_COMMITS)) {
        out.push(`- [\`${c.sha.slice(0, 9)}\`](${c.url}) ${c.date.slice(0, 10)} — ${c.message}`);
      }
      if (w.commits.length > MAX_LISTED_WATCHED_COMMITS) {
        out.push(`- … and ${w.commits.length - MAX_LISTED_WATCHED_COMMITS} more`);
      }
    }
  }
  return out;
}

async function getJson(url, init = {}, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...(init.headers ?? {}) },
      });
      if (res.ok) return res.json();
      lastError = new Error(`${init.method ?? "GET"} ${url} -> HTTP ${res.status}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
  }
  throw lastError;
}

function githubHeaders() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/** Newest stable (non-yanked, non-pre-release) crates.io version of a crate. */
export async function fetchLatestVersion(crate) {
  const data = await getJson(`https://crates.io/api/v1/crates/${encodeURIComponent(crate)}`);
  return data.crate?.max_stable_version ?? data.crate?.max_version ?? null;
}

/**
 * Committer dates of reviewed commits, keyed by "owner/repo@sha". Every watched
 * IronRDP crate shares one reviewed commit; look it up once per run.
 */
const reviewedDates = new Map();

/**
 * Upstream commits touching the forked (or watched) crate after `reviewed_commit`.
 *
 * @param {{ upstream_repo: string, upstream_branch: string, upstream_path?: string,
 *   reviewed_commit: string }} fork - a "forks" or "watched" register entry.
 */
export async function fetchNewCommits(fork) {
  const slug = githubSlug(fork.upstream_repo);
  const api = `https://api.github.com/repos/${slug}`;
  const headers = githubHeaders();
  const key = `${slug}@${fork.reviewed_commit}`;
  if (!reviewedDates.has(key)) {
    const reviewed = await getJson(`${api}/commits/${fork.reviewed_commit}`, { headers });
    reviewedDates.set(key, reviewed.commit.committer.date);
  }
  const since = reviewedDates.get(key);
  const commits = [];
  for (let page = 1; page <= 10; page++) {
    const params = new URLSearchParams({
      sha: fork.upstream_branch,
      since,
      per_page: "100",
      page: String(page),
    });
    if (fork.upstream_path) params.set("path", fork.upstream_path);
    const batch = await getJson(`${api}/commits?${params}`, { headers });
    for (const c of batch) {
      if (c.sha === fork.reviewed_commit) continue;
      // `since` is inclusive and compares committer dates: drop anything not
      // strictly newer than the reviewed commit.
      if (c.commit.committer.date <= since) continue;
      commits.push({
        sha: c.sha,
        date: c.commit.committer.date,
        message: c.commit.message.split("\n")[0],
        url: c.html_url,
      });
    }
    if (batch.length < 100) break;
  }
  return commits;
}

/** Advisories (RustSec + GHSA via OSV) affecting `crate` at `version`. */
export async function fetchAdvisories(crate, version, ecosystem = "crates.io") {
  const data = await getJson("https://api.osv.dev/v1/query", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ package: { name: crate, ecosystem }, version }),
  });
  const byId = new Map();
  for (const vuln of data.vulns ?? []) {
    const aliases = vuln.aliases ?? [];
    // OSV returns both the RUSTSEC and the GHSA record for one issue; keep one.
    const all = [vuln.id, ...aliases];
    if (all.some((id) => byId.has(id))) continue;
    const rustsec = all.find((id) => id.startsWith("RUSTSEC-"));
    const id = rustsec ?? vuln.id;
    byId.set(id, {
      id,
      aliases: all.filter((alias) => alias !== id),
      summary: vuln.summary ?? "",
      url: rustsec
        ? `https://rustsec.org/advisories/${rustsec}`
        : `https://osv.dev/vulnerability/${vuln.id}`,
    });
  }
  return [...byId.values()];
}

async function main(argv) {
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? null : argv[i + 1];
  };
  const root = path.resolve(flag("--root") ?? DEFAULT_ROOT);
  const outPath = flag("--out");
  const manifest = JSON.parse(readFileSync(path.join(root, MANIFEST), "utf8"));

  const results = [];
  const errors = [];
  for (const fork of manifest.forks) {
    try {
      const [latestVersion, commits, advisories] = await Promise.all([
        fetchLatestVersion(fork.watch.crates_io),
        fetchNewCommits(fork),
        fetchAdvisories(fork.watch.crates_io, fork.base_version, fork.watch.osv_ecosystem),
      ]);
      results.push(evaluateFork(fork, { latestVersion, commits, advisories }));
    } catch (err) {
      errors.push(`${fork.path}: ${err.message}`);
    }
  }
  const watched = [];
  // Sequential: one crates.io request at a time (its crawler policy), and the
  // watched crates all share one GitHub repository.
  for (const entry of manifest.watched ?? []) {
    try {
      const latestVersion = await fetchLatestVersion(entry.watch.crates_io);
      const commits = await fetchNewCommits(entry);
      watched.push(evaluateWatched(entry, { latestVersion, commits }));
    } catch (err) {
      errors.push(`watched ${entry.crate}: ${err.message}`);
    }
  }
  if (errors.length > 0) {
    // Never report "all clear" on a partial picture: fail the run instead.
    console.error("Upstream query failed:\n" + errors.map((e) => `  - ${e}`).join("\n"));
    return 1;
  }

  const digest = findingsDigest(results, watched);
  const runUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null;
  const repoUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}`
      : undefined;
  const report = renderReport(
    results,
    {
      generatedAt: new Date().toISOString(),
      runUrl,
      digest,
      repoUrl,
    },
    watched
  );
  if (outPath) writeFileSync(outPath, report);
  else process.stdout.write(report);

  const attention = results.some((r) => r.attention) || watched.some((w) => w.attention);
  for (const r of results) {
    console.error(`${r.fork.crate}: ${r.attention ? r.reasons.join("; ") : "no drift"}`);
  }
  for (const w of watched) {
    console.error(`${w.entry.crate} (watched): ${w.attention ? w.reasons.join("; ") : "no drift"}`);
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `attention=${attention}\ndigest=${digest}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  return 0;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err);
      process.exitCode = 1;
    }
  );
}
