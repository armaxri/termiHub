#!/usr/bin/env node
// Designated-requirement checks for termiHub's stable macOS signing identity (#5545).
//
// macOS ties an app's keychain access to its *designated requirement* (DR): the
// keychain item's access list stores the DR of the app that wrote it, and only
// code satisfying that DR reads it without a prompt.
//   - An ad-hoc signature has no certificate, so its DR is the build hash
//     (`cdhash H"..."`). Every release has a new one, so every update loses
//     access to the passwords the previous release saved.
//   - Code signed by a certificate gets `identifier "<id>" and certificate
//     root = H"<sha1>"` (a self-signed certificate is its own root; a chained
//     one may read `certificate leaf`). Every build signed by the same
//     certificate has the SAME DR, so saved passwords keep working.
//   - Code signed with an Apple Developer ID gets `identifier "<id>" and
//     anchor apple generic and ... and certificate leaf[subject.OU] = <TEAMID>`
//     (#7577): the DR names the Apple Team ID, not one certificate, so it
//     survives a renewed Developer ID certificate too.
//
// This module parses `codesign -d -r-` output and checks that a signature
// carries the pinned identity, so release.yml and the one-time setup script
// (setup-macos-signing-identity.sh) can prove the DR before anything ships.
// The pin lives in macos-signing-identity.json (public data): either the SHA-1
// of the self-signed certificate the DR names, plus the subject for humans, or
// the Team ID of a Developer ID (`teamId`, #7577). Never both.
//
// CLI (macOS: runs `codesign -d -r- <path>` itself):
//   node scripts/internal/macos-signing.mjs pinned [--file <pin.json>]
//       Print the pinned certificate SHA-1 ("" while none is set up).
//   node scripts/internal/macos-signing.mjs pinned-team [--file <pin.json>]
//       Print the pinned Developer ID Team ID ("" while none is set up).
//   node scripts/internal/macos-signing.mjs check (--cert-sha1 <hex> | --team-id <id>)
//       [--identifier <id>] <path>...
//       Exit 1 unless every <path> is signed by that certificate, or by a
//       Developer ID of that team (and, with --identifier, under that
//       identifier).
//   node scripts/internal/macos-signing.mjs same <path> <path>...
//       Exit 1 unless every <path> has the same certificate-based DR. Ad-hoc
//       signatures fail: their DR is the build hash and never matches.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./is-main-module.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Committed public pin of the signing certificate. */
export const PIN_FILE = path.join(HERE, "macos-signing-identity.json");

const SHA1_RE = /^[0-9a-f]{40}$/;
/** An Apple Team ID: ten upper-case letters and digits. */
const TEAM_ID_RE = /^[A-Z0-9]{10}$/;

/**
 * The Developer ID part of a designated requirement, as codesign writes it:
 * anchored at Apple, issued by the Developer ID CA (the intermediate's marker
 * OID), a Developer ID Application leaf (the leaf's marker OID), and the team.
 */
const DEVELOPER_ID_DR_RE = new RegExp(
  '^(?:identifier\\s+(?:"([^"]+)"|([^\\s"]+))\\s+and\\s+)?' +
    "anchor\\s+apple\\s+generic\\s+and\\s+" +
    "certificate\\s+1\\[field\\.1\\.2\\.840\\.113635\\.100\\.6\\.2\\.6\\]\\s*/\\*\\s*exists\\s*\\*/\\s+and\\s+" +
    "certificate\\s+leaf\\[field\\.1\\.2\\.840\\.113635\\.100\\.6\\.1\\.13\\]\\s*/\\*\\s*exists\\s*\\*/\\s+and\\s+" +
    'certificate\\s+leaf\\[subject\\.OU\\]\\s*=\\s*(?:"([A-Z0-9]{10})"|([A-Z0-9]{10}))$'
);

/**
 * Validate an Apple Team ID.
 *
 * @param {string} value
 * @returns {string} the Team ID
 */
export function normalizeTeamId(value) {
  const id = String(value ?? "").trim();
  if (!TEAM_ID_RE.test(id)) {
    throw new Error(
      `not an Apple Team ID (10 upper-case letters/digits): ${JSON.stringify(value)}`
    );
  }
  return id;
}

/**
 * Normalise a certificate SHA-1 as printed by openssl (`AB:CD:...`),
 * `security find-identity` (upper-case hex) or codesign (lower-case hex).
 *
 * @param {string} value
 * @returns {string} 40 lower-case hex digits
 */
export function normalizeSha1(value) {
  const hex = String(value ?? "")
    .replace(/^sha1\s*fingerprint\s*=\s*/i, "")
    .replace(/[:\s]/g, "")
    .toLowerCase();
  if (!SHA1_RE.test(hex)) {
    throw new Error(`not a certificate SHA-1: ${JSON.stringify(value)}`);
  }
  return hex;
}

/**
 * Extract the designated requirement from `codesign -d -r- <path>` output
 * (stdout and stderr together). An ad-hoc signature prints its implicit DR as
 * a comment (`# designated => cdhash H"..."`); that is returned as well, so
 * the caller can name it.
 *
 * @param {string} output
 * @returns {string | null} the requirement text, or null when none is printed
 */
export function extractDesignatedRequirement(output) {
  for (const line of String(output).split(/\r?\n/)) {
    const m = /^\s*(?:#\s*)?designated\s*=>\s*(.+?)\s*$/.exec(line);
    if (m) return m[1];
  }
  return null;
}

/**
 * Parse a designated requirement into the parts this project cares about.
 *
 * @param {string} requirement e.g. `identifier "com.termihub.app" and certificate root = H"<sha1>"`
 * @returns {{kind: "certificate", identifier: string | null, slot: "leaf" | "root", certSha1: string}
 *   | {kind: "developer-id", identifier: string | null, teamId: string}
 *   | {kind: "cdhash", cdhash: string}
 *   | {kind: "other", requirement: string}}
 */
export function parseRequirement(requirement) {
  const text = String(requirement).trim();
  // Ad hoc: one build hash, or one per architecture of a universal binary
  // (`cdhash H"…" or cdhash H"…"`).
  if (/^cdhash\s+H"[0-9a-fA-F]+"(?:\s+or\s+cdhash\s+H"[0-9a-fA-F]+")*$/.test(text)) {
    const hashes = [...text.matchAll(/H"([0-9a-fA-F]+)"/g)].map((m) => m[1].toLowerCase());
    return { kind: "cdhash", cdhash: hashes.join(" ") };
  }
  // The whole DR must be exactly "[identifier X and] certificate leaf|root = H"…"",
  // so a DR that adds or swaps clauses (anchor apple, a team id) is "other".
  const cert =
    /^(?:identifier\s+(?:"([^"]+)"|([^\s"]+))\s+and\s+)?certificate\s+(leaf|root)\s*=\s*H"([0-9a-fA-F]{40})"$/.exec(
      text
    );
  if (cert) {
    return {
      kind: "certificate",
      identifier: cert[1] ?? cert[2] ?? null,
      slot: /** @type {"leaf" | "root"} */ (cert[3]),
      certSha1: cert[4].toLowerCase(),
    };
  }
  const devId = DEVELOPER_ID_DR_RE.exec(text);
  if (devId) {
    return {
      kind: "developer-id",
      identifier: devId[1] ?? devId[2] ?? null,
      teamId: devId[3] ?? devId[4],
    };
  }
  return { kind: "other", requirement: text };
}

/**
 * Check one `codesign -d -r-` output against the pin: a self-signed
 * certificate (`certSha1`) or a Developer ID team (`teamId`), exactly one.
 *
 * @param {string} output codesign output
 * @param {{certSha1?: string, teamId?: string, identifier?: string, label?: string}} expected
 * @returns {string} the designated requirement (for logging)
 * @throws {Error} naming what is wrong (ad hoc, another certificate or team, wrong identifier)
 */
export function checkDesignatedRequirement(output, expected) {
  const label = expected.label ?? "binary";
  const hasCert = expected.certSha1 !== undefined && expected.certSha1 !== "";
  const hasTeam = expected.teamId !== undefined && expected.teamId !== "";
  if (hasCert === hasTeam) {
    throw new Error("expected exactly one of a certificate SHA-1 and a Team ID");
  }
  const wantCert = hasCert ? normalizeSha1(expected.certSha1) : null;
  const wantTeam = hasTeam ? normalizeTeamId(expected.teamId) : null;
  const requirement = extractDesignatedRequirement(output);
  if (requirement === null) {
    throw new Error(`${label}: codesign printed no designated requirement (unsigned?)`);
  }
  const dr = parseRequirement(requirement);
  if (dr.kind === "cdhash") {
    throw new Error(
      `${label}: ad-hoc signature (designated requirement is the build hash ${dr.cdhash}); ` +
        "keychain access would not survive an update"
    );
  }
  if (wantCert !== null) {
    if (dr.kind !== "certificate") {
      throw new Error(`${label}: unexpected designated requirement: ${requirement}`);
    }
    if (dr.certSha1 !== wantCert) {
      throw new Error(
        `${label}: signed by certificate ${dr.certSha1}, expected the pinned ${wantCert}`
      );
    }
  } else {
    if (dr.kind !== "developer-id") {
      throw new Error(
        `${label}: not a Developer ID designated requirement (expected team ${wantTeam}): ${requirement}`
      );
    }
    if (dr.teamId !== wantTeam) {
      throw new Error(`${label}: signed by team ${dr.teamId}, expected the pinned ${wantTeam}`);
    }
  }
  if (expected.identifier !== undefined && dr.identifier !== expected.identifier) {
    throw new Error(
      `${label}: signing identifier ${JSON.stringify(dr.identifier)}, expected ${JSON.stringify(expected.identifier)}`
    );
  }
  return requirement;
}

/**
 * Check that several signatures share one certificate-based DR. This is the
 * property that keeps keychain access across updates: two builds with
 * different code (different cdhash, different signing time) signed by the same
 * identity under the same identifier must yield the same requirement.
 *
 * @param {{label: string, output: string}[]} signatures
 * @returns {string} the shared requirement
 */
export function checkSameRequirement(signatures) {
  if (signatures.length < 2) throw new Error("need at least two signatures to compare");
  let first = null;
  for (const { label, output } of signatures) {
    const requirement = extractDesignatedRequirement(output);
    if (requirement === null) throw new Error(`${label}: no designated requirement`);
    const dr = parseRequirement(requirement);
    if (dr.kind !== "certificate" && dr.kind !== "developer-id") {
      throw new Error(`${label}: not certificate-based (${requirement})`);
    }
    if (first === null) {
      first = { label, requirement };
    } else if (requirement !== first.requirement) {
      throw new Error(
        `designated requirements differ:\n  ${first.label}: ${first.requirement}\n  ${label}: ${requirement}`
      );
    }
  }
  return first.requirement;
}

/**
 * Read the pinned certificate SHA-1.
 *
 * @param {string} [file]
 * @returns {string} 40 lower-case hex digits, or "" while no identity is set up
 */
export function readPinned(file = PIN_FILE) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  const value = String(data.certificateSha1 ?? "");
  return value === "" ? "" : normalizeSha1(value);
}

/**
 * Read the pinned Developer ID Team ID.
 *
 * @param {string} [file]
 * @returns {string} the Team ID, or "" while no Developer ID is set up
 */
export function readPinnedTeam(file = PIN_FILE) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  const value = String(data.teamId ?? "");
  return value === "" ? "" : normalizeTeamId(value);
}

function codesignRequirement(target) {
  // codesign writes "Executable=..." to stderr and the DR to stdout.
  try {
    return execFileSync("codesign", ["-d", "-r-", target], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    throw new Error(
      `codesign -d -r- ${target} failed: ${String(err.stderr ?? err.message).trim()}`
    );
  }
}

/**
 * Run the CLI.
 *
 * @param {string[]} args
 * @param {(target: string) => string} [readRequirement] injectable for tests
 * @returns {string} text for stdout
 */
export function runCli(args, readRequirement = codesignRequirement) {
  const [command, ...rest] = args;
  if (command === "pinned") {
    if (rest.length === 2 && rest[0] === "--file") return `${readPinned(rest[1])}\n`;
    if (rest.length > 0) throw new Error("usage: pinned [--file <pin.json>]");
    return `${readPinned()}\n`;
  }
  if (command === "pinned-team") {
    if (rest.length === 2 && rest[0] === "--file") return `${readPinnedTeam(rest[1])}\n`;
    if (rest.length > 0) throw new Error("usage: pinned-team [--file <pin.json>]");
    return `${readPinnedTeam()}\n`;
  }
  if (command === "check") {
    let certSha1;
    let teamId;
    let identifier;
    const targets = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--cert-sha1") certSha1 = rest[++i];
      else if (rest[i] === "--team-id") teamId = rest[++i];
      else if (rest[i] === "--identifier") identifier = rest[++i];
      else if (rest[i].startsWith("--")) throw new Error(`unknown option: ${rest[i]}`);
      else targets.push(rest[i]);
    }
    if (!certSha1 === !teamId) {
      throw new Error("check needs exactly one of --cert-sha1 <hex> and --team-id <id>");
    }
    if (targets.length === 0) throw new Error("check needs at least one path");
    return targets
      .map((target) => {
        const dr = checkDesignatedRequirement(readRequirement(target), {
          certSha1,
          teamId,
          identifier,
          label: target,
        });
        return `ok  ${target}: ${dr}\n`;
      })
      .join("");
  }
  if (command === "same") {
    const requirement = checkSameRequirement(
      rest.map((target) => ({ label: target, output: readRequirement(target) }))
    );
    return `ok  ${rest.length} signatures share: ${requirement}\n`;
  }
  throw new Error(
    `unknown command: ${command ?? "(none)"} (expected pinned, pinned-team, check or same)`
  );
}

if (isMainModule(import.meta.url)) {
  try {
    process.stdout.write(runCli(process.argv.slice(2)));
  } catch (err) {
    console.error(`macos-signing: ${err.message}`);
    process.exit(1);
  }
}
