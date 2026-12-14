#!/usr/bin/env node
// Keep every first-party Rust crate under the workspace's safety policy
// (ERR2-005, TOOL2-002, PKG2-008 — #4343).
//
// Two policies are declared in one place but must hold for crates that the
// root workspace cannot reach, so a crate added later (or a workspace-excluded
// one) silently escapes them. This check fails if:
//
//   1. the root `[profile.release]` does not set `overflow-checks = true`
//      (ERR-010: a silent integer wrap is worse than a fail-fast panic);
//   2. a workspace-excluded crate (`rdp-sidecar`, which has its own Cargo.lock
//      and therefore its own profiles) declares a `[profile.release]`
//      `overflow-checks` or `strip` that differs from the root's — the root
//      profile does NOT apply to it;
//   3. a first-party crate root — `src/lib.rs`, `src/main.rs` and every
//      `[[bin]] path` of each workspace member outside `vendor/`, `examples/`
//      and `tests/`, plus the excluded crates — does not carry the TOOL-010
//      no-panic header
//        #![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used, clippy::panic))]
//      Clippy's restriction lints are off by default, so a root without it is
//      linted with none of them even under CI's `clippy -D warnings`;
//   4. a first-party crate other than the runner itself turns on the plugin
//      runner's `runner` feature (dlopen + self-confinement) for a normal
//      dependency (ADR-19, ARCH2-004 — #4373): a `[dependencies]` /
//      `[target.*.dependencies]` entry on `termihub-plugin-runner` that does
//      not set `default-features = false` or that lists `runner` in its
//      `features`, or a `[features]` entry naming `termihub-plugin-runner/runner`.
//      Dev-dependencies are exempt — they never reach a shipping build. This
//      keeps "termiHub never loads a plugin in-process" a compile-time fact for
//      the desktop and core.
//
// Sibling of check-rust-version.mjs (rust-version drift for the same crates).
//
// Usage: node scripts/internal/check-crate-policy.mjs [--root <repo-dir>]
// The pure helpers are exported for unit testing (check-crate-policy.test.mjs).

import { existsSync, readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";
import { isMainModule } from "./is-main-module.mjs";
import { STANDALONE_CRATES, workspaceMembers } from "./check-rust-version.mjs";
import { isTable, parseToml, stringArray, tableAt } from "./toml-doc.mjs";

/** Repository root, derived from this file's location (scripts/internal/). */
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Release-profile keys an excluded crate must restate with the root's value. */
export const MIRRORED_RELEASE_KEYS = ["overflow-checks", "strip", "debug"];

/**
 * Workspace-member path prefixes that are not first-party shipped code: vendored
 * forks keep upstream's lint policy, example plugins and test probes are not
 * shipped.
 */
export const NON_POLICY_PREFIXES = ["vendor/", "examples/", "tests/"];

/**
 * Render a parsed TOML value the way the gate reports it: strings quoted
 * (`"debuginfo"`), booleans and numbers bare (`true`, `0`).
 *
 * @param {unknown} value
 * @returns {string}
 */
function renderValue(value) {
  if (typeof value === "string" || isTable(value) || Array.isArray(value)) {
    return JSON.stringify(value);
  }
  return String(value);
}

/**
 * Read a `key = value` from one TOML table, rendered as TOML-like text.
 *
 * @param {string} toml - manifest text.
 * @param {string} table - table name without brackets, e.g. "profile.release".
 * @param {string} key - the key, e.g. "overflow-checks".
 * @returns {string | null} the value (`true`, `"debuginfo"`), or null.
 */
export function tableValue(toml, table, key) {
  const body = tableAt(parseToml(toml), table);
  if (body === null || !Object.hasOwn(body, key)) return null;
  return renderValue(body[key]);
}

/**
 * Whether a crate-root source carries the TOOL-010 no-panic header.
 *
 * Requires an inner `#![cfg_attr(not(test), deny(...))]` naming all three of
 * `clippy::unwrap_used`, `clippy::expect_used` and `clippy::panic` (any order,
 * any whitespace). Commented-out headers do not count.
 *
 * @param {string} source - the crate root's Rust source.
 * @returns {boolean}
 */
export function hasNoPanicHeader(source) {
  const code = source.replace(/\/\/[^\n]*/g, "");
  const attrs = code.matchAll(
    /#!\[\s*cfg_attr\(\s*not\(\s*test\s*\)\s*,\s*deny\(([^)]*)\)\s*\)\s*\]/g
  );
  for (const attr of attrs) {
    const lints = attr[1].split(",").map((lint) => lint.trim());
    if (
      ["clippy::unwrap_used", "clippy::expect_used", "clippy::panic"].every((l) =>
        lints.includes(l)
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * List the `path = "..."` of every `[[bin]]` table in a manifest.
 *
 * @param {string} toml - crate manifest text.
 * @returns {string[]} bin source paths relative to the crate directory.
 */
export function binPaths(toml) {
  const bins = parseToml(toml).bin;
  if (!Array.isArray(bins)) return [];
  return bins.filter((bin) => isTable(bin) && typeof bin.path === "string").map((bin) => bin.path);
}

/**
 * The first-party crates the no-panic policy covers.
 *
 * @param {string} rootManifest - root Cargo.toml.
 * @returns {string[]} crate directories relative to the repo root.
 */
export function policyCrates(rootManifest) {
  const members = workspaceMembers(rootManifest).filter(
    (member) => !NON_POLICY_PREFIXES.some((prefix) => member.startsWith(prefix))
  );
  return [...members, ...STANDALONE_CRATES];
}

/** The plugin runner's package name, and the feature only its binary may enable. */
export const RUNNER_PACKAGE = "termihub-plugin-runner";
export const RUNNER_FEATURE = "runner";

/**
 * Map each `[table]` header's key path to its raw text, so problems name a
 * table the way the manifest spells it. Header-looking lines inside strings
 * can only add unused entries.
 *
 * @param {string} toml - manifest text.
 * @returns {Map<string, string>} JSON key path -> header text without brackets.
 */
function headerSpellings(toml) {
  const spellings = new Map();
  for (const line of toml.split(/\r?\n/)) {
    const header = line.match(/^\s*\[([^[\]]+)\]\s*(?:#.*)?$/);
    if (!header) continue;
    try {
      const keys = [];
      let node = parseToml(`[${header[1]}]`);
      while (isTable(node) && Object.keys(node).length === 1) {
        const [key] = Object.keys(node);
        keys.push(key);
        node = node[key];
      }
      spellings.set(JSON.stringify(keys), header[1].trim());
    } catch {
      // Not a header after all (e.g. text inside a multi-line string).
    }
  }
  return spellings;
}

/** Spell one key path as a TOML table name (fallback when no header names it). */
function spellPath(keys) {
  return keys.map((key) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : `'${key}'`)).join(".");
}

/**
 * The normal (non-dev, non-build) dependency tables of a parsed manifest:
 * `dependencies` and every `target.<cfg>.dependencies`.
 *
 * @param {Record<string, unknown>} doc - parsed manifest.
 * @returns {{ keys: string[], deps: Record<string, unknown> }[]}
 */
function normalDependencyTables(doc) {
  const tables = [];
  if (isTable(doc.dependencies)) tables.push({ keys: ["dependencies"], deps: doc.dependencies });
  if (isTable(doc.target)) {
    for (const [cfg, platform] of Object.entries(doc.target)) {
      if (isTable(platform) && isTable(platform.dependencies)) {
        tables.push({ keys: ["target", cfg, "dependencies"], deps: platform.dependencies });
      }
    }
  }
  return tables;
}

/**
 * Resolve a dependency entry to the package it names and its effective
 * default-features / features, following `workspace = true` into the root's
 * `[workspace.dependencies]` (whose `default-features` wins; features add up).
 *
 * @param {string} name - the dependency key (possibly a rename).
 * @param {unknown} spec - the entry: a version string or a table.
 * @param {Record<string, unknown>} workspaceDeps - root `[workspace.dependencies]`.
 * @returns {{ pkg: string, defaultFeatures: boolean, features: string[] }}
 */
function resolveDependency(name, spec, workspaceDeps) {
  const entry = isTable(spec) ? spec : {};
  let source = entry;
  if (entry.workspace === true) {
    const inherited = workspaceDeps[name];
    source = isTable(inherited) ? inherited : {};
  }
  return {
    pkg: typeof source.package === "string" ? source.package : name,
    defaultFeatures: source["default-features"] !== false,
    features: [
      ...(source === entry ? [] : (stringArray(source.features) ?? [])),
      ...(stringArray(entry.features) ?? []),
    ],
  };
}

/**
 * Find every way a manifest turns on the runner's `runner` feature through a
 * normal (non-dev) dependency — policy rule 4.
 *
 * Reads the parsed manifest, so every TOML spelling counts: inline tables,
 * dotted keys (`termihub-plugin-runner.features = [...]`), dotted tables
 * (`[dependencies.termihub-plugin-runner]`), multi-line arrays, a bare version
 * string, a rename (`alias = { package = "termihub-plugin-runner", … }`),
 * `workspace = true` (resolved against `workspaceDeps`) and `[features]`
 * entries naming `<dep>/runner` or `<dep>?/runner`.
 *
 * @param {string} toml - crate manifest text.
 * @param {Record<string, unknown>} [workspaceDeps] - the root manifest's
 *   `[workspace.dependencies]`, for entries that set `workspace = true`.
 * @returns {string[]} problems, without the crate prefix; empty when clean.
 */
export function runnerFeatureLeaks(toml, workspaceDeps = {}) {
  const doc = parseToml(toml);
  const spellings = headerSpellings(toml);
  const problems = [];
  const runnerNames = new Set([RUNNER_PACKAGE]);

  for (const { keys, deps } of normalDependencyTables(doc)) {
    const table = spellings.get(JSON.stringify(keys)) ?? spellPath(keys);
    for (const [name, spec] of Object.entries(deps)) {
      const dep = resolveDependency(name, spec, workspaceDeps);
      if (dep.pkg !== RUNNER_PACKAGE) continue;
      runnerNames.add(name);
      const dotted = spellings.get(JSON.stringify([...keys, name]));
      const where = dotted === undefined ? `[${table}] ${name}` : `[${dotted}]`;
      if (dep.defaultFeatures) {
        problems.push(
          `${where}: a normal dependency on ${RUNNER_PACKAGE} must set \`default-features = false\` ` +
            `(its default \`${RUNNER_FEATURE}\` feature is runner-only, ADR-19)`
        );
      }
      if (dep.features.includes(RUNNER_FEATURE)) {
        problems.push(
          `${where}: a normal dependency on ${RUNNER_PACKAGE} must not enable ` +
            `\`${RUNNER_FEATURE}\` (ADR-19)`
        );
      }
    }
  }

  const forwards = new Set(
    [...runnerNames].flatMap((n) => [`${n}/${RUNNER_FEATURE}`, `${n}?/${RUNNER_FEATURE}`])
  );
  for (const enables of Object.values(isTable(doc.features) ? doc.features : {})) {
    for (const item of stringArray(enables) ?? []) {
      if (forwards.has(item)) {
        problems.push(`[features]: must not enable ${RUNNER_PACKAGE}/${RUNNER_FEATURE} (ADR-19)`);
      }
    }
  }
  return problems;
}

/**
 * Run every policy rule against an in-memory view of the repo.
 *
 * @param {object} repo
 * @param {string} repo.rootManifest - root Cargo.toml.
 * @param {Record<string, string | null>} repo.standaloneManifests - crate dir -> Cargo.toml.
 * @param {Record<string, Record<string, string | null> | null>} repo.crateRoots -
 *   crate dir -> (root source path relative to the crate -> its source), or
 *   null when the crate's Cargo.toml is missing.
 * @param {Record<string, string | null>} [repo.memberManifests] - crate dir ->
 *   Cargo.toml for every crate rule 4 covers (omitted: rule 4 is skipped).
 * @returns {string[]} human-readable problems; empty when compliant.
 */
export function findProblems(repo) {
  const problems = [];

  const rootOverflow = tableValue(repo.rootManifest, "profile.release", "overflow-checks");
  if (rootOverflow !== "true") {
    problems.push(
      `Cargo.toml [profile.release] must set \`overflow-checks = true\` (ERR-010), got ${JSON.stringify(
        rootOverflow
      )}`
    );
  }

  for (const [crate, manifest] of Object.entries(repo.standaloneManifests)) {
    if (manifest === null) {
      problems.push(`${crate}/Cargo.toml not found`);
      continue;
    }
    for (const key of MIRRORED_RELEASE_KEYS) {
      const expected = tableValue(repo.rootManifest, "profile.release", key);
      const actual = tableValue(manifest, "profile.release", key);
      if (actual !== expected) {
        problems.push(
          `${crate}/Cargo.toml [profile.release] ${key} is ${JSON.stringify(actual)}, expected ` +
            `${JSON.stringify(expected)} (the root profile does not apply to a workspace-excluded crate)`
        );
      }
    }
  }

  for (const [crate, roots] of Object.entries(repo.crateRoots)) {
    if (roots === null) {
      problems.push(`${crate}/Cargo.toml not found`);
      continue;
    }
    if (Object.keys(roots).length === 0) {
      problems.push(`${crate}: no crate root found (src/lib.rs, src/main.rs or a [[bin]] path)`);
    }
    for (const [file, source] of Object.entries(roots)) {
      if (source === null) {
        problems.push(`${crate}/${file}: [[bin]] path does not exist`);
      } else if (!hasNoPanicHeader(source)) {
        problems.push(
          `${crate}/${file}: missing the TOOL-010 header ` +
            "`#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used, clippy::panic))]`"
        );
      }
    }
  }

  const workspaceDeps = tableAt(parseToml(repo.rootManifest), "workspace.dependencies") ?? {};
  for (const [crate, manifest] of Object.entries(repo.memberManifests ?? {})) {
    if (manifest === null) continue; // reported by the crate-root rule
    for (const problem of runnerFeatureLeaks(manifest, workspaceDeps)) {
      problems.push(`${crate}/Cargo.toml ${problem}`);
    }
  }
  return problems;
}

/** @returns {string | null} file contents, or null if the file does not exist. */
function readOrNull(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/**
 * Collect one crate's root sources: src/lib.rs and src/main.rs when present,
 * plus every `[[bin]] path` (null when that path is missing).
 *
 * @param {string} root - repository root.
 * @param {string} crate - crate directory relative to the root.
 * @returns {Record<string, string | null> | null} null when Cargo.toml is missing.
 */
function crateRootSources(root, crate) {
  const manifest = readOrNull(path.join(root, crate, "Cargo.toml"));
  if (manifest === null) return null;
  const roots = {};
  for (const file of ["src/lib.rs", "src/main.rs"]) {
    const source = readOrNull(path.join(root, crate, file));
    if (source !== null) roots[file] = source;
  }
  for (const file of binPaths(manifest)) {
    const normalized = path.posix.normalize(file.replace(/\\/g, "/"));
    if (!(normalized in roots)) roots[normalized] = readOrNull(path.join(root, crate, normalized));
  }
  return roots;
}

/**
 * Load the repo view `findProblems` expects from disk.
 *
 * @param {string} root - repository root.
 */
export function loadRepo(root) {
  const rootManifest = readFileSync(path.join(root, "Cargo.toml"), "utf8");
  const standaloneManifests = Object.fromEntries(
    STANDALONE_CRATES.map((c) => [c, readOrNull(path.join(root, c, "Cargo.toml"))])
  );
  const crateRoots = Object.fromEntries(
    policyCrates(rootManifest).map((c) => [c, crateRootSources(root, c)])
  );
  // Rule 4 covers every crate in the tree (examples and test probes too) but
  // the runner itself, whose binary is the one thing that may load a plugin.
  const memberManifests = Object.fromEntries(
    [...workspaceMembers(rootManifest), ...STANDALONE_CRATES]
      .filter((c) => c !== "plugin-runner")
      .map((c) => [c, readOrNull(path.join(root, c, "Cargo.toml"))])
  );
  return { rootManifest, standaloneManifests, crateRoots, memberManifests };
}

// CLI mode.
if (isMainModule(import.meta.url)) {
  const rootFlag = process.argv.indexOf("--root");
  const root = rootFlag !== -1 ? path.resolve(process.argv[rootFlag + 1]) : DEFAULT_ROOT;
  const repo = loadRepo(root);
  const problems = findProblems(repo);
  if (problems.length > 0) {
    console.error(
      "First-party crate policy drift (ERR-010 / TOOL-010 / ADR-19, see #4343, #4373):"
    );
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const roots = Object.values(repo.crateRoots).reduce(
    (n, r) => n + (r === null ? 0 : Object.keys(r).length),
    0
  );
  console.log(
    `Crate policy: release overflow-checks/strip/debug mirrored in ${STANDALONE_CRATES.join(", ")}; ` +
      `no-panic header on all ${roots} first-party crate roots; ` +
      `no crate enables ${RUNNER_PACKAGE}/${RUNNER_FEATURE} outside dev-dependencies.`
  );
}
