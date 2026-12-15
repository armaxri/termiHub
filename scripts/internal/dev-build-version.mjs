#!/usr/bin/env node
// Stamp a dev build version into the agent and desktop crates (#7666).
//
// Dev Build CI (.github/workflows/dev-build.yml) runs this before it compiles
// the agent or the desktop, so every dev build carries `<base>-dev.<run>`
// (e.g. `0.1.0-dev.4211`) instead of the release version. Then:
//   - a dev agent never reports the release version, so the downgrade policy
//     and the desktop's update-outcome check see a real difference;
//   - the agent picks the dev signing channel from its own version (see
//     crates/core/src/agent_update_signature.rs) and trusts the dev key;
//   - the desktop treats itself as a dev build and caches dev agents apart.
//
// Only the [package] version of each crate in DEV_VERSION_CRATES changes.
// tauri.conf.json keeps the numeric version: installers (MSI in particular)
// need one, and the desktop's own update check reads the bundle version.
// Cargo rewrites Cargo.lock for the changed workspace members on the next
// build, so run this after any `--locked` cargo step in the same job.
//
// Usage:
//   node scripts/internal/dev-build-version.mjs stamp --run <N> [--root <dir>]
// Prints the stamped version on its last line. Fails on a crate that already
// carries a pre-release (never stamps twice) and on a bad run number.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The crates whose version a dev build carries: the agent and the desktop. */
export const DEV_VERSION_CRATES = ["crates/agent/Cargo.toml", "app/src-tauri/Cargo.toml"];

/** Mirrors `termihub_core::util::version::DEV_PRE_RELEASE`. */
const DEV_PRE_RELEASE = "dev";

/**
 * The dev version of `base` for CI run `run`: `<base>-dev.<run>`.
 * @param {string} base A plain `MAJOR.MINOR.PATCH` release version.
 * @param {string|number} run The CI run number (a positive integer).
 * @returns {string}
 */
export function devVersion(base, run) {
  const runText = String(run);
  if (!/^[1-9]\d*$/.test(runText)) {
    throw new Error(`run number must be a positive integer, got ${JSON.stringify(runText)}`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(base)) {
    throw new Error(`version ${base} is already a pre-release or not MAJOR.MINOR.PATCH`);
  }
  return `${base}-${DEV_PRE_RELEASE}.${runText}`;
}

/**
 * Rewrite the `[package]` version of a Cargo.toml text to its dev version.
 * @param {string} text Cargo.toml contents.
 * @param {string|number} run The CI run number.
 * @returns {{text: string, from: string, to: string}}
 */
export function stampCargoToml(text, run) {
  const re = /(^\[package\]\s*\n(?:(?!\[)[^\n]*\n)*?version\s*=\s*")([^"]*)(")/m;
  const match = text.match(re);
  if (!match) throw new Error("no [package] version found");
  const from = match[2];
  const to = devVersion(from, run);
  return { text: text.replace(re, `$1${to}$3`), from, to };
}

function main(argv) {
  const [command, ...rest] = argv;
  let run = "";
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--run") run = rest[++i] ?? "";
    else if (rest[i] === "--root") root = path.resolve(rest[++i] ?? "");
    else throw new Error(`unknown option ${rest[i]}`);
  }
  if (command !== "stamp") throw new Error("usage: dev-build-version.mjs stamp --run <N>");
  const stamped = DEV_VERSION_CRATES.map((file) => {
    const full = path.join(root, file);
    const result = stampCargoToml(readFileSync(full, "utf8"), run);
    return { full, file, ...result };
  });
  const versions = new Set(stamped.map((s) => s.to));
  if (versions.size !== 1) {
    throw new Error(`the crates disagree on their version: ${[...versions].join(", ")}`);
  }
  for (const s of stamped) {
    writeFileSync(s.full, s.text);
    console.log(`${s.file}: ${s.from} -> ${s.to}`);
  }
  console.log([...versions][0]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`dev-build-version: ${e.message}`);
    process.exit(1);
  }
}
