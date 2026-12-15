#!/usr/bin/env node
// Catch path references that point at nothing (#7645).
//
// A moved or deleted file leaves references behind that no tool complains
// about. Two kinds fail silently, so this check fails for them instead:
//
//   1. A GitHub workflow `on.<event>.paths` / `paths-ignore` pattern that
//      matches no tracked file. The workflow then simply stops starting for the
//      changes it was meant to catch, without any error. The path rules in
//      ci-changes.mjs (`PATH_RULES`) are checked the same way.
//   2. A relative Markdown link (to a file or a folder) in a tracked `*.md`
//      file whose target does not exist. CHANGELOG.md and docs/changes/ are
//      history and may name paths that are gone, so they are skipped.
//   3. A path a workflow or composite action step names as an input: a
//      `working-directory`, a `sparse-checkout` entry, a rust-cache
//      `workspaces` entry or a `--manifest-path` (#7649). A bare directory name
//      there is not path-shaped, so a layout move leaves it stale unnoticed.
//
// A pattern that matches nothing on purpose (a future-proof trigger) goes in
// ALLOWED_UNMATCHED below, with the reason.
//
// Usage: node scripts/internal/check-path-refs.mjs [--root <repo-dir>]
// The pure helpers are exported for unit testing (check-path-refs.test.mjs),
// which also runs the check against the real repo.

import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";
import { parse as parseYaml } from "yaml";
import { isMainModule } from "./is-main-module.mjs";
import { PATH_RULES } from "./ci-changes.mjs";

/** Repository root, derived from this file's location (scripts/internal/). */
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Path patterns allowed to match no tracked file, with the reason. Keys are the
 * pattern text, so the entry applies wherever that pattern appears.
 */
export const ALLOWED_UNMATCHED = {
  // The repo pins its toolchain in .github/rust-version; a rust-toolchain file
  // would override it, so the triggers watch for one being added.
  "rust-toolchain*": "future-proof: a rust-toolchain file would change every Rust build",
  // security-audit.yml: notices:check fails on a bundled font without a license
  // entry (#4357), so a font in any of these formats must trigger it.
  ...Object.fromEntries(
    ["app/src", "app/public"].flatMap((dir) =>
      ["woff2", "woff", "ttf", "otf"].map((ext) => [
        `${dir}/**/*.${ext}`,
        "future-proof: any bundled font format",
      ])
    )
  ),
};

/** Markdown files skipped by the link check: history that may name removed paths. */
const SKIPPED_MARKDOWN = [/^CHANGELOG\.md$/, /^docs\/changes\//];

/** Workflow trigger events whose `paths` filters are checked. */
const PATH_EVENTS = ["push", "pull_request", "pull_request_target"];

/**
 * Turn a GitHub Actions path filter into a RegExp. Supports `**` (any number
 * of path segments, also none for a leading `** /`), `*` (within one segment),
 * `?` (one character), `[...]` character classes and the `+` quantifier.
 *
 * @param {string} glob - the filter pattern, without a leading `!`.
 * @returns {RegExp}
 */
export function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else if (c === "+") {
      out += "+";
    } else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end < 0) {
        out += "\\[";
      } else {
        out += glob.slice(i, end + 1);
        i = end;
      }
    } else {
      out += c.replace(/[.^${}()|\\/]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

/**
 * Collect every `paths` / `paths-ignore` pattern of a workflow.
 *
 * @param {string} text - the workflow YAML.
 * @returns {{ event: string, key: string, pattern: string }[]}
 */
export function workflowPathFilters(text) {
  const doc = parseYaml(text) ?? {};
  // YAML 1.1 readers turn a bare `on:` key into `true`; the yaml package keeps
  // it as the string "on", but accept both.
  const on = doc.on ?? doc[true];
  if (!on || typeof on !== "object" || Array.isArray(on)) return [];
  const filters = [];
  for (const event of PATH_EVENTS) {
    const trigger = on[event];
    if (!trigger || typeof trigger !== "object") continue;
    for (const key of ["paths", "paths-ignore"]) {
      for (const pattern of trigger[key] ?? []) {
        filters.push({ event, key, pattern: String(pattern) });
      }
    }
  }
  return filters;
}

/**
 * Find the workflow path filters that match no tracked file.
 *
 * @param {Record<string, string>} workflows - workflow path -> YAML text.
 * @param {string[]} tracked - tracked repo-relative paths.
 * @param {Record<string, string>} [allowed] - patterns allowed to match nothing.
 * @returns {string[]} problems.
 */
export function staleWorkflowFilters(workflows, tracked, allowed = ALLOWED_UNMATCHED) {
  const problems = [];
  for (const [file, text] of Object.entries(workflows)) {
    for (const { event, key, pattern } of workflowPathFilters(text)) {
      const glob = pattern.startsWith("!") ? pattern.slice(1) : pattern;
      if (Object.hasOwn(allowed, glob)) continue;
      const re = globToRegExp(glob);
      if (!tracked.some((f) => re.test(f))) {
        problems.push(`${file}: on.${event}.${key} '${pattern}' matches no tracked file`);
      }
    }
  }
  return problems;
}

/**
 * Find the ci-changes.mjs path rules that match no tracked file: a root
 * (`dir/`) no tracked file lies under, a file that is not tracked, or (for a
 * rule named `*_NAMES`) a base name no tracked file has.
 *
 * @param {Record<string, string[]>} rules - rule name -> roots/files (PATH_RULES).
 * @param {string[]} tracked - tracked repo-relative paths.
 * @param {Record<string, string>} [allowed] - entries allowed to match nothing.
 * @returns {string[]} problems.
 */
export function staleChangeRules(rules, tracked, allowed = ALLOWED_UNMATCHED) {
  const problems = [];
  const files = new Set(tracked);
  for (const [name, entries] of Object.entries(rules)) {
    for (const entry of entries) {
      if (Object.hasOwn(allowed, entry)) continue;
      let hit;
      if (name.endsWith("_NAMES")) {
        hit = tracked.some((f) => f === entry || f.endsWith(`/${entry}`));
      } else if (entry.endsWith("/")) {
        hit = tracked.some((f) => f.startsWith(entry));
      } else {
        hit = files.has(entry);
      }
      if (!hit) {
        problems.push(
          `scripts/internal/ci-changes.mjs: ${name} '${entry}' matches no tracked file`
        );
      }
    }
  }
  return problems;
}

/** A value that is (or holds) a `${{ }}` expression or a shell variable: not checkable. */
const DYNAMIC = /\$/;

/**
 * Collect the repository paths a workflow or composite action names as step
 * inputs (#7649): `working-directory` (step, `defaults.run`), `actions/checkout`
 * `sparse-checkout` entries, `Swatinem/rust-cache` `workspaces` entries and
 * `--manifest-path` arguments in `run:` scripts. A bare directory name there
 * (`rdp-sidecar` after the move to `crates/rdp-sidecar`) is not path-shaped, so
 * nothing else notices when it goes stale; GitHub then fails only at run time,
 * or (rust-cache) silently caches nothing.
 *
 * Each entry says whether the path must be a directory, a file, or either.
 * `--manifest-path` resolves against the step's `working-directory`.
 *
 * @param {string} text - the workflow / action YAML.
 * @returns {{ key: string, value: string, path: string, kind: "dir"|"file"|"any"|"glob" }[]}
 */
export function workflowPathInputs(text) {
  const doc = parseYaml(text) ?? {};
  const found = [];
  const add = (key, value, kind, base = "") => {
    const raw = String(value).trim();
    if (raw === "" || DYNAMIC.test(raw)) return;
    // Windows steps write `crates\x\Cargo.toml`; git paths use `/`.
    const rel = raw.replace(/^!/, "").replace(/\\/g, "/").replace(/^\//, "");
    const joined = path.posix.normalize(path.posix.join(base || ".", rel));
    const clean = joined.replace(/\/+$/, "").replace(/^\.$/, "");
    found.push({ key, value: raw, path: clean, kind: /[*?[]/.test(rel) ? "glob" : kind });
  };
  const defaultDir = (node) => node?.defaults?.run?.["working-directory"];
  const visitSteps = (steps, jobDir) => {
    for (const step of Array.isArray(steps) ? steps : []) {
      if (!step || typeof step !== "object") continue;
      const own = step["working-directory"];
      if (own !== undefined) add("working-directory", own, "dir");
      const dir = own ?? jobDir;
      const uses = typeof step.uses === "string" ? step.uses : "";
      const inputs = step.with ?? {};
      if (/^actions\/checkout@/.test(uses) && typeof inputs["sparse-checkout"] === "string") {
        for (const line of inputs["sparse-checkout"].split(/\r?\n/)) {
          if (line.trim() && !line.trim().startsWith("#")) add("sparse-checkout", line, "any");
        }
      }
      if (/^Swatinem\/rust-cache@/.test(uses) && typeof inputs.workspaces === "string") {
        for (const line of inputs.workspaces.split(/\r?\n/)) {
          const workspace = line.split("->")[0];
          if (workspace.trim()) add("rust-cache workspaces", workspace, "dir");
        }
      }
      if (typeof step.run === "string" && !(dir !== undefined && DYNAMIC.test(String(dir)))) {
        for (const m of step.run.matchAll(/--manifest-path[= ]+["']?([^\s"';)]+)/g)) {
          add("--manifest-path", m[1], "file", dir === undefined ? "" : String(dir));
        }
      }
    }
  };
  const topDir = defaultDir(doc);
  if (topDir !== undefined) add("defaults.run.working-directory", topDir, "dir");
  for (const job of Object.values(doc.jobs ?? {})) {
    if (!job || typeof job !== "object") continue;
    const jobDir = defaultDir(job);
    if (jobDir !== undefined) add("defaults.run.working-directory", jobDir, "dir");
    visitSteps(job.steps, jobDir ?? topDir);
  }
  visitSteps(doc.runs?.steps, undefined);
  return found;
}

/**
 * Find the step path inputs (see {@link workflowPathInputs}) that name no
 * tracked file or folder.
 *
 * @param {Record<string, string>} workflows - workflow / action path -> YAML text.
 * @param {string[]} tracked - tracked repo-relative paths.
 * @returns {string[]} problems.
 */
export function staleWorkflowPathInputs(workflows, tracked) {
  const files = new Set(tracked);
  const dirs = new Set([""]);
  for (const f of tracked) {
    for (let at = f.indexOf("/"); at >= 0; at = f.indexOf("/", at + 1)) dirs.add(f.slice(0, at));
  }
  const exists = {
    dir: (p) => dirs.has(p),
    file: (p) => files.has(p),
    any: (p) => dirs.has(p) || files.has(p),
    glob: (p) => {
      const re = globToRegExp(p);
      return tracked.some((f) => re.test(f)) || [...dirs].some((d) => re.test(d));
    },
  };
  const problems = [];
  for (const [file, text] of Object.entries(workflows)) {
    for (const { key, value, path: p, kind } of workflowPathInputs(text)) {
      if (p.startsWith("../") || p === "..") continue;
      if (!exists[kind](p)) {
        const what = kind === "dir" ? "no tracked folder" : "nothing tracked";
        problems.push(`${file}: ${key} '${value}' names ${what} ('${p || "."}')`);
      }
    }
  }
  return problems;
}

/**
 * Blank out fenced code blocks, inline code spans and HTML comments so links
 * shown as examples are not checked. Line structure is kept.
 *
 * @param {string} text - Markdown.
 * @returns {string[]} lines.
 */
export function proseLines(text) {
  const lines = text.split(/\r?\n/);
  let fence = null;
  let comment = false;
  return lines.map((line) => {
    if (fence) {
      if (line.trimStart().startsWith(fence)) fence = null;
      return "";
    }
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1];
      return "";
    }
    let out = line;
    if (comment) {
      const end = out.indexOf("-->");
      if (end < 0) return "";
      out = out.slice(end + 3);
      comment = false;
    }
    out = out.replace(/<!--.*?-->/g, "");
    const start = out.indexOf("<!--");
    if (start >= 0) {
      out = out.slice(0, start);
      comment = true;
    }
    return out.replace(/(`+)[\s\S]*?\1/g, "");
  });
}

/** `[text](target "title")` and `![alt](target)`; the target may be `<...>`. */
const INLINE_LINK = /\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+["'(][^)]*)?\)/g;
/** `[label]: target` reference definitions. */
const REFERENCE_DEF = /^\s{0,3}\[(?:[^\]\\]|\\.)+\]:\s*(<[^>]*>|\S+)/;

/**
 * Extract the relative link targets of a Markdown file.
 *
 * @param {string} text - Markdown.
 * @returns {{ target: string, line: number }[]} targets without `#fragment`.
 */
export function relativeLinks(text) {
  const links = [];
  proseLines(text).forEach((line, index) => {
    const raw = [...line.matchAll(INLINE_LINK)].map((m) => m[1]);
    const def = REFERENCE_DEF.exec(line);
    if (def) raw.push(def[1]);
    for (let target of raw) {
      target = target.replace(/^<|>$/g, "");
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) continue;
      target = target.replace(/[?#].*$/, "");
      if (target === "") continue;
      try {
        target = decodeURIComponent(target);
      } catch {
        // Keep the raw form; it then fails to resolve and is reported.
      }
      links.push({ target, line: index + 1 });
    }
  });
  return links;
}

/**
 * Find the relative Markdown links whose target is neither a tracked file nor
 * a folder holding one.
 *
 * @param {Record<string, string>} docs - Markdown path -> text.
 * @param {string[]} tracked - tracked repo-relative paths.
 * @returns {string[]} problems.
 */
export function brokenMarkdownLinks(docs, tracked) {
  const files = new Set(tracked);
  const dirs = new Set([""]);
  for (const f of tracked) {
    for (let at = f.indexOf("/"); at >= 0; at = f.indexOf("/", at + 1)) dirs.add(f.slice(0, at));
  }
  const problems = [];
  for (const [doc, text] of Object.entries(docs)) {
    if (SKIPPED_MARKDOWN.some((re) => re.test(doc))) continue;
    for (const { target, line } of relativeLinks(text)) {
      const resolved = target.startsWith("/")
        ? path.posix.normalize(target.slice(1))
        : path.posix.join(path.posix.dirname(doc), target);
      const clean = resolved.replace(/\/+$/, "").replace(/^\.$/, "");
      if (clean.startsWith("../") || clean === "..") {
        problems.push(`${doc}:${line}: link '${target}' points outside the repository`);
      } else if (!files.has(clean) && !dirs.has(clean)) {
        problems.push(`${doc}:${line}: link '${target}' does not exist`);
      }
    }
  }
  return problems;
}

/**
 * Run both checks against a checkout.
 *
 * @param {string} root - repository root.
 * @returns {string[]} problems.
 */
export function checkRepo(root) {
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
  const read = (f) => readFileSync(path.join(root, f), "utf8");
  const workflows = Object.fromEntries(
    tracked.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)).map((f) => [f, read(f)])
  );
  const actions = Object.fromEntries(
    tracked.filter((f) => /^\.github\/actions\/.+\/action\.ya?ml$/.test(f)).map((f) => [f, read(f)])
  );
  const docs = Object.fromEntries(
    tracked.filter((f) => f.endsWith(".md")).map((f) => [f, read(f)])
  );
  return [
    ...staleWorkflowFilters(workflows, tracked),
    ...staleChangeRules(PATH_RULES, tracked),
    ...staleWorkflowPathInputs({ ...workflows, ...actions }, tracked),
    ...brokenMarkdownLinks(docs, tracked),
  ];
}

if (isMainModule(import.meta.url)) {
  const at = process.argv.indexOf("--root");
  const root = at >= 0 ? path.resolve(process.argv[at + 1]) : DEFAULT_ROOT;
  const problems = checkRepo(root);
  if (problems.length > 0) {
    console.error("Stale path references (see scripts/internal/check-path-refs.mjs):");
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log(
    "Path references OK: workflow path filters, step path inputs and Markdown links resolve."
  );
}
