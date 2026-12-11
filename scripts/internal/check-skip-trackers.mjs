#!/usr/bin/env node
// Fail when a skip still cites a tracker that is closed (#7322, audit T-09).
//
// A skip or an expected failure that waits for a fix names the issue it waits
// for. When that issue closes, the skip has to go, and nothing checked that:
// a Windows skip of the remote-folder drag cited #4110 for two months after it
// was closed as fixed, and an `xfail` for #3780 would have hidden the return of
// a panic that issue fixed.
//
// What counts as citing a tracker (an issue number `#N`) in a skip reason:
//
//   * tests/system/skip-allowlist.d/*.json — the `reason` pattern, a
//     `_tracker` key (a number or a list of numbers), and "tracked in/by #N",
//     "until #N", "blocked on/by #N" or "waiting for/on #N" in the `why`.
//     Other numbers in a `why` are history (where a cap was counted from) and
//     are not read;
//   * tests/system/**/*.py — the arguments of `pytest.skip(...)`,
//     `pytest.xfail(...)`, `pytest.mark.skip(...)`, `pytest.mark.skipif(...)`
//     and `pytest.mark.xfail(...)`;
//   * **/*.rs — `#[ignore = "..."]` and `cfg_attr(..., ignore = "...")`.
//
// Many skips are permanent and cite the issue that introduced them ("this OS
// has no container runtime (#5176)"). Such an issue is rightly closed. It is
// listed in tests/system/skip-trackers-settled.json with one sentence on why
// the skip stays. That file is checked too: an entry must still be cited, and
// its issue must be closed (an open one is a live tracker, not a settled one).
//
// Usage:
//   node scripts/internal/check-skip-trackers.mjs [--repo owner/name] [--root <dir>]
//        [--list] [--summary <md>]
//
//   --list   print the cited issues and where they are cited; ask GitHub nothing
//
// Needs `gh` authenticated (GH_TOKEN) to read issue states.
// Exit codes: 0 ok, 1 a closed tracker or a stale settled entry, 2 usage/API error.

import { execFileSync } from "child_process";
import { appendFileSync, readFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { isMainModule } from "./is-main-module.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_REPO = "armaxri/termiHub";

/** Closed issues that skips may keep citing, each with the reason. */
export const SETTLED_FILE = "tests/system/skip-trackers-settled.json";

const ALLOWLIST_DIR = "tests/system/skip-allowlist.d/";

const ISSUE = /#(\d+)/g;

/** Phrases in an allowlist `why` that make the issue after them a tracker. */
const WHY_TRACKER = /\b(?:tracked (?:in|by)|until|blocked (?:on|by)|waiting (?:for|on))\s+#(\d+)/gi;

/** The pytest calls whose arguments are a skip reason. */
const PY_CALL = /\b(?:pytest\.(?:skip|xfail)|(?:pytest\.)?mark\.(?:skip|skipif|xfail))\s*\(/g;

const RUST_IGNORE = /\bignore\s*=\s*"((?:[^"\\]|\\.)*)"/g;

const numbers = (text) => [...text.matchAll(ISSUE)].map((m) => Number(m[1]));

/**
 * The issues an allowlist fragment cites as trackers.
 *
 * @param {string} text the fragment's JSON
 * @returns {number[]}
 */
export function allowlistCitations(text) {
  const raw = JSON.parse(text);
  const cited = [];
  for (const key of ["reason", "nodeid"]) {
    if (typeof raw[key] === "string") cited.push(...numbers(raw[key]));
  }
  const tracker = raw._tracker;
  for (const n of Array.isArray(tracker) ? tracker : tracker === undefined ? [] : [tracker]) {
    if (!Number.isInteger(n) || n <= 0) throw new Error("_tracker must be an issue number");
    cited.push(n);
  }
  if (typeof raw.why === "string") {
    cited.push(...[...raw.why.matchAll(WHY_TRACKER)].map((m) => Number(m[1])));
  }
  return [...new Set(cited)];
}

/**
 * The text of a call's arguments, from just after its `(` to the matching `)`.
 * String literals are skipped over, so a parenthesis inside one does not count.
 *
 * @param {string} text
 * @param {number} open index just after the opening parenthesis
 * @returns {string}
 */
export function callArguments(text, open) {
  let depth = 1;
  let i = open;
  while (i < text.length && depth > 0) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const triple = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      i += triple.length;
      while (i < text.length && !text.startsWith(triple, i)) i += text[i] === "\\" ? 2 : 1;
      i += triple.length;
      continue;
    }
    if (c === "#") {
      // A Python comment runs to the end of the line.
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    i++;
  }
  return text.slice(open, i - 1);
}

/**
 * The issues cited in the skip / xfail reasons of a Python file.
 *
 * @param {string} text
 * @returns {{ issue: number, line: number }[]}
 */
export function pythonCitations(text) {
  const out = [];
  for (const m of text.matchAll(PY_CALL)) {
    const start = m.index + m[0].length;
    const line = text.slice(0, m.index).split("\n").length;
    // Only string literals are a reason; `#` outside one starts a comment.
    const args = callArguments(text, start);
    for (const literal of args.matchAll(
      /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/g
    )) {
      for (const issue of numbers(literal[0])) out.push({ issue, line });
    }
  }
  return out;
}

/**
 * The issues cited in the `ignore = "..."` reasons of a Rust file.
 *
 * @param {string} text
 * @returns {{ issue: number, line: number }[]}
 */
export function rustCitations(text) {
  const out = [];
  for (const m of text.matchAll(RUST_IGNORE)) {
    const line = text.slice(0, m.index).split("\n").length;
    for (const issue of numbers(m[1])) out.push({ issue, line });
  }
  return out;
}

/**
 * Every tracker citation in an in-memory view of the repo.
 *
 * @param {Record<string, string>} files repo-relative path -> contents
 * @returns {Map<number, string[]>} issue -> the places that cite it
 */
export function collectCitations(files) {
  /** @type {Map<number, string[]>} */
  const cited = new Map();
  const add = (issue, where) => {
    if (!cited.has(issue)) cited.set(issue, []);
    cited.get(issue).push(where);
  };
  for (const [name, text] of Object.entries(files)) {
    if (name.startsWith(ALLOWLIST_DIR) && name.endsWith(".json")) {
      for (const issue of allowlistCitations(text)) add(issue, name);
    } else if (name.startsWith("tests/system/") && name.endsWith(".py")) {
      for (const { issue, line } of pythonCitations(text)) add(issue, `${name}:${line}`);
    } else if (name.endsWith(".rs")) {
      for (const { issue, line } of rustCitations(text)) add(issue, `${name}:${line}`);
    }
  }
  return new Map([...cited].sort((a, b) => a[0] - b[0]));
}

/**
 * Parse the settled file: `{ "<issue>": "<why the skip stays>" }`.
 *
 * @param {string} text
 * @returns {Map<number, string>}
 */
export function parseSettled(text) {
  const raw = JSON.parse(text);
  const settled = new Map();
  for (const [key, why] of Object.entries(raw)) {
    if (key.startsWith("$") || key.startsWith("_")) continue;
    if (!/^\d+$/.test(key)) throw new Error(`${SETTLED_FILE}: "${key}" is not an issue number`);
    if (typeof why !== "string" || why.trim().length < 20) {
      throw new Error(`${SETTLED_FILE}: #${key} needs a sentence on why the skip stays`);
    }
    settled.set(Number(key), why);
  }
  return settled;
}

/**
 * The verdict, given each cited issue's state.
 *
 * @param {Map<number, string[]>} cited
 * @param {Map<number, string>} settled
 * @param {Map<number, "open" | "closed" | "missing">} states for every cited and settled issue
 * @returns {string[]} problems; empty when every cited tracker is open or settled
 */
export function findProblems(cited, settled, states) {
  const problems = [];
  for (const [issue, places] of cited) {
    const state = states.get(issue);
    const where = places.slice(0, 3).join(", ") + (places.length > 3 ? ", ..." : "");
    if (state === "missing") {
      problems.push(`#${issue} does not exist, but a skip cites it: ${where}`);
    } else if (state === "closed" && !settled.has(issue)) {
      problems.push(
        `#${issue} is closed, but a skip still cites it: ${where}. Remove the skip (the ` +
          `tracker was fixed), cite the open issue it now waits for, or, if the skip is ` +
          `permanent, add #${issue} to ${SETTLED_FILE} with the reason.`
      );
    }
  }
  for (const issue of settled.keys()) {
    if (!cited.has(issue)) {
      problems.push(`${SETTLED_FILE}: #${issue} is no longer cited by any skip; remove the entry`);
    } else if (states.get(issue) === "open") {
      problems.push(
        `${SETTLED_FILE}: #${issue} is open, so it is a live tracker; remove the entry`
      );
    }
  }
  return problems;
}

/** Load every tracked file this check reads. */
export function loadFiles(root) {
  const listing = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const files = {};
  for (const file of listing.split("\0").filter(Boolean)) {
    const wanted =
      (file.startsWith(ALLOWLIST_DIR) && file.endsWith(".json")) ||
      (file.startsWith("tests/system/") && file.endsWith(".py")) ||
      file.endsWith(".rs");
    if (!wanted) continue;
    try {
      files[file] = readFileSync(path.join(root, file), "utf8");
    } catch {
      // Tracked but deleted in the working tree.
    }
  }
  return files;
}

function issueState(repo, issue) {
  try {
    const out = execFileSync("gh", ["api", `repos/${repo}/issues/${issue}`, "--jq", ".state"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.trim() === "open" ? "open" : "closed";
  } catch (e) {
    if (/HTTP 40[4]|HTTP 410/.test(String(e.stderr ?? ""))) return "missing";
    throw new Error(`gh api issues/${issue} failed: ${String(e.stderr ?? e.message).trim()}`);
  }
}

function main() {
  const argv = process.argv.slice(2);
  const args = { repo: DEFAULT_REPO, root: DEFAULT_ROOT, list: false, summary: null };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === "--list") args.list = true;
    else if (["--repo", "--root", "--summary"].includes(x) && argv[i + 1] !== undefined) {
      args[x.slice(2)] = argv[++i];
    } else {
      console.error(`unknown or incomplete argument: ${x}`);
      return 2;
    }
  }
  let cited;
  let settled;
  try {
    cited = collectCitations(loadFiles(args.root));
    settled = parseSettled(readFileSync(path.join(args.root, SETTLED_FILE), "utf8"));
  } catch (e) {
    console.error(`check-skip-trackers: ${e.message}`);
    return 2;
  }
  if (args.list) {
    for (const [issue, places] of cited) {
      console.log(`#${issue}${settled.has(issue) ? " (settled)" : ""}: ${places.join(", ")}`);
    }
    return 0;
  }
  const states = new Map();
  try {
    for (const issue of new Set([...cited.keys(), ...settled.keys()])) {
      states.set(issue, issueState(args.repo, issue));
    }
  } catch (e) {
    console.error(`check-skip-trackers: ${e.message}`);
    return 2;
  }
  const problems = findProblems(cited, settled, states);
  const open = [...cited.keys()].filter((n) => states.get(n) === "open");
  const out = [
    "## Skip trackers",
    "",
    `${cited.size} issue(s) cited by skip, xfail and ignore reasons: ${open.length} open ` +
      `tracker(s)${open.length ? ` (${open.map((n) => `#${n}`).join(", ")})` : ""}, ` +
      `${settled.size} settled (${SETTLED_FILE}).`,
    "",
    ...(problems.length
      ? problems.map((p) => `- ${p}`)
      : ["Every cited tracker is open or settled."]),
  ];
  console.log(out.join("\n"));
  if (args.summary) appendFileSync(args.summary, out.join("\n") + "\n");
  if (process.env.GITHUB_ACTIONS) {
    for (const p of problems) console.log(`::error title=Skip tracker::${p}`);
  }
  return problems.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main();
}
