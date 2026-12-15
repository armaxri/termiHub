#!/usr/bin/env node
// The first-hour checks of a published release (#7641), as one read-only command.
//
// After the Release run of tag vX.Y.Z, this checks what users and installed
// copies actually get, from the outside:
//
//   release-run  The newest Release run of the tag (push event) concluded success.
//   release      Release vX.Y.Z is published (not a draft), not a prerelease, and
//                has release notes.
//   assets       Every expected asset is attached (the list in release.yml's
//                "Verify Release Assets" job; a test pins the two together), each
//                uploaded and non-empty.
//   sha256       Each agent binary matches its .sha256 sidecar.
//   updater      The release's latest.json is right for X.Y.Z: every updater
//                target, each url the bundle's download URL, each signature the
//                bundle's .sig, verifying against the public key in
//                app/src-tauri/tauri.updater.conf.json and bound to X.Y.Z
//                (updater-manifest.mjs). Skipped when no updater key is set up.
//   attestations Every asset but the .sha256/.sig sidecars passes
//                `gh attestation verify` for release.yml at refs/tags/vX.Y.Z.
//   latest       releases/latest is vX.Y.Z, and the updater endpoint
//                (releases/latest/download/latest.json, what installed copies
//                read) serves the same latest.json as the release.
//
// It never changes anything: it only reads through `gh` (run list, api, release
// download into a temporary directory, attestation verify) and fetches the
// public updater endpoint. It runs every check and reports all failures.
//
// Usage:
//   node scripts/internal/release-verify.mjs --version X.Y.Z [--repo OWNER/NAME]
//       [--attestations all|installers|none] [--keep DIR]
//
//   --attestations  all (default): every attested asset, including the SBOMs and
//                   the debug-symbol archives (about 600 MB to download).
//                   installers: only the desktop bundles and agent binaries.
//                   none: skip the attestation check.
//   --keep DIR      Download into DIR and keep the files (default: a temporary
//                   directory that is removed afterwards). Files already in DIR
//                   are reused.
//
// Exit status: 0 every check passed, 1 a check failed, 2 bad arguments.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseCliArgs } from "./cli-args.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { configuredPubkey, loadPlatforms, manifestProblems } from "./updater-manifest.mjs";

const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;
const ATTESTATION_MODES = ["all", "installers", "none"];

/** Agent binary asset names; they mirror the agent-binaries-* matrices of release.yml. */
export const AGENTS = [
  "termihub-agent-linux-x64",
  "termihub-agent-linux-arm64",
  "termihub-agent-linux-armv7",
  "termihub-agent-macos-arm64",
  "termihub-agent-macos-x64",
  "termihub-agent-windows-x64.exe",
  "termihub-agent-windows-arm64.exe",
];

/** The desktop installer names of `version` (build-app's rename logic). */
export function desktopInstallers(version) {
  return [
    `termiHub-${version}-macos-x64.dmg`,
    `termiHub-${version}-macos-arm64.dmg`,
    `termiHub-${version}-windows-x64.msi`,
    `termiHub-${version}-linux-x64.AppImage`,
    `termiHub-${version}-linux-x64.deb`,
    `termiHub-${version}-linux-x64.rpm`,
    `termiHub-${version}-linux-arm64.deb`,
    `termiHub-${version}-linux-arm64.rpm`,
  ];
}

/**
 * Every asset release `version` must carry: the same list, in the same order,
 * as release.yml's "Verify expected asset set and release notes" step
 * (release-verify.test.mjs runs that step's list and compares).
 * `updater`: the updater key is set up, so latest.json and the signed updater
 * bundles are attached too.
 */
export function expectedAssets(version, { updater }) {
  const expected = desktopInstallers(version);
  if (updater) {
    expected.push(
      "latest.json",
      `termiHub-${version}-macos-x64.app.tar.gz`,
      `termiHub-${version}-macos-x64.app.tar.gz.sig`,
      `termiHub-${version}-macos-arm64.app.tar.gz`,
      `termiHub-${version}-macos-arm64.app.tar.gz.sig`,
      `termiHub-${version}-windows-x64.msi.sig`,
      `termiHub-${version}-linux-x64.AppImage.sig`
    );
  }
  for (const a of AGENTS) expected.push(a, `${a}.sha256`, `${a}.sig`);
  for (const c of ["desktop", "agent", "rdp-sidecar", "frontend"]) {
    expected.push(`termiHub-${version}-sbom-${c}.cdx.json`);
  }
  expected.push(`termiHub-${version}-THIRD_PARTY_NOTICES.txt`);
  for (const p of ["macos-x64", "macos-arm64", "windows-x64", "linux-x64", "linux-arm64"]) {
    expected.push(`termiHub-${version}-debug-symbols-desktop-${p}.tar.gz`);
  }
  for (const a of AGENTS) {
    const n = a.replace(/^termihub-agent-/, "").replace(/\.exe$/, "");
    expected.push(`termiHub-${version}-debug-symbols-agent-${n}.tar.gz`);
  }
  return expected;
}

/** The assets `gh attestation verify` checks: everything but the sidecars. */
export function attestationSubjects(assetNames, mode, version, platforms) {
  if (mode === "none") return [];
  const attested = assetNames.filter((n) => !n.endsWith(".sha256") && !n.endsWith(".sig"));
  if (mode === "all") return attested;
  const installers = new Set([
    ...desktopInstallers(version),
    ...AGENTS,
    ...platforms.platforms.map((p) => p.asset.replaceAll("{version}", version)),
  ]);
  return attested.filter((n) => installers.has(n));
}

/** The default `gh` runner: synchronous, never throws, output as utf8. */
function runGh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { status: 127, stdout: "", stderr: String(r.error.message) };
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** The default endpoint reader: follows redirects like the updater does. */
async function fetchText(url) {
  const res = await fetch(url, { redirect: "follow" });
  return { status: res.status, text: await res.text() };
}

export function parseArgs(argv) {
  const { values } = parseCliArgs(argv, {
    options: {
      version: { type: "string" },
      repo: { type: "string" },
      attestations: { type: "string" },
      keep: { type: "string" },
      config: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    unknown: (arg) => `unknown argument: ${arg}`,
    missingValue: (flag) => `${flag} needs a value`,
  });
  if (values.help) return { help: true };
  const version = (values.version ?? "").replace(/^v/, "");
  if (!VERSION_RE.test(version)) throw new Error("--version X.Y.Z is required");
  const attestations = values.attestations ?? "all";
  if (!ATTESTATION_MODES.includes(attestations)) {
    throw new Error(`--attestations must be one of ${ATTESTATION_MODES.join(", ")}`);
  }
  return {
    version,
    repo: values.repo,
    attestations,
    keep: values.keep,
    config: values.config,
  };
}

/**
 * Run every check. `deps`: { gh(args) -> {status, stdout, stderr},
 * fetchText(url) -> Promise<{status, text}>, out: console-like, platforms,
 * pubkey }. Returns the exit status.
 */
export async function verifyRelease(opts, deps = {}) {
  const gh = deps.gh ?? runGh;
  const fetchUrl = deps.fetchText ?? fetchText;
  const out = deps.out ?? console;
  const platforms = deps.platforms ?? loadPlatforms();
  const pubkey = deps.pubkey ?? configuredPubkey(opts.config);
  const { version } = opts;
  const tag = `v${version}`;
  const results = [];

  const record = (name, problems, detail = "") => {
    results.push({ name, ok: problems.length === 0 });
    if (problems.length === 0) {
      out.log(`  PASS  ${name}${detail ? `: ${detail}` : ""}`);
    } else {
      out.log(`  FAIL  ${name}`);
      for (const p of problems) out.log(`          ${p}`);
    }
  };
  const skip = (name, why) => out.log(`  SKIP  ${name}: ${why}`);

  /** gh call returning parsed JSON, or throwing with gh's own error. */
  const ghJson = (args) => {
    const r = gh(args);
    if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.stderr.trim()}`);
    return JSON.parse(r.stdout);
  };

  let repo = opts.repo;
  if (!repo) {
    const r = gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);
    repo = r.stdout.trim();
    if (r.status !== 0 || !repo) {
      out.error(`release-verify: could not resolve the repository (pass --repo OWNER/NAME)`);
      return 2;
    }
  }

  out.log(`release-verify: first-hour checks of ${repo} ${tag}`);

  // --- release-run -----------------------------------------------------------
  try {
    const runs = ghJson([
      "run",
      "list",
      "--repo",
      repo,
      "--workflow",
      "release.yml",
      "--branch",
      tag,
      "--event",
      "push",
      "--limit",
      "1",
      "--json",
      "databaseId,status,conclusion,url",
    ]);
    const run = runs[0];
    if (!run) record("release-run", [`no Release run for ${tag}`]);
    else if (run.status !== "completed" || run.conclusion !== "success") {
      record("release-run", [
        `run ${run.databaseId} is ${run.status}/${run.conclusion ?? "-"}: ${run.url}`,
        `finish a failed leg with: gh run rerun ${run.databaseId} --failed`,
      ]);
    } else record("release-run", [], `run ${run.databaseId} is green`);
  } catch (err) {
    record("release-run", [err.message]);
  }

  // --- release ---------------------------------------------------------------
  let release = null;
  try {
    release = ghJson(["api", `repos/${repo}/releases/tags/${tag}`]);
  } catch (err) {
    record("release", [`release ${tag} not found: ${err.message}`]);
  }
  if (release) {
    const problems = [];
    if (release.draft) problems.push(`${tag} is still a draft (Publish Release did not run)`);
    if (release.prerelease) {
      problems.push(
        `${tag} is a prerelease: never marked latest, installed copies are not offered it`
      );
    }
    if (!String(release.body ?? "").trim()) problems.push(`${tag} has empty release notes`);
    record("release", problems, `${release.html_url ?? tag}`);
  }

  const assets = release?.assets ?? [];
  const byName = new Map(assets.map((a) => [a.name, a]));
  const updater = Boolean(pubkey);

  // --- assets ----------------------------------------------------------------
  if (release) {
    const expected = expectedAssets(version, { updater });
    const problems = [];
    for (const name of expected) {
      const a = byName.get(name);
      if (!a) problems.push(`missing ${name}`);
      else if (a.state && a.state !== "uploaded") problems.push(`${name} is ${a.state}`);
      else if (!(a.size > 0)) problems.push(`${name} is empty`);
    }
    const extra = assets.map((a) => a.name).filter((n) => !expected.includes(n));
    record(
      "assets",
      problems,
      `all ${expected.length} expected assets attached` +
        (extra.length ? ` (plus ${extra.length} more: ${extra.join(", ")})` : "")
    );
  } else skip("assets", "no release");

  // Downloads go to one directory, each asset at most once.
  const dir = opts.keep ?? mkdtempSync(path.join(tmpdir(), "release-verify-"));
  if (opts.keep) mkdirSync(dir, { recursive: true });
  const download = (name) => {
    const file = path.join(dir, name);
    if (existsSync(file) && statSync(file).size === byName.get(name)?.size) return file;
    const r = gh([
      "release",
      "download",
      tag,
      "--repo",
      repo,
      "--dir",
      dir,
      "--pattern",
      name,
      "--clobber",
    ]);
    if (r.status !== 0 || !existsSync(file)) {
      throw new Error(`could not download ${name}: ${r.stderr.trim()}`);
    }
    return file;
  };

  try {
    // --- sha256 --------------------------------------------------------------
    const agents = AGENTS.filter((a) => byName.has(a) && byName.has(`${a}.sha256`));
    if (agents.length === 0) skip("sha256", "no agent binary with a .sha256 sidecar attached");
    else {
      const problems = [];
      for (const a of agents) {
        try {
          const want = readFileSync(download(`${a}.sha256`), "utf8")
            .trim()
            .split(/\s+/)[0];
          const have = createHash("sha256")
            .update(readFileSync(download(a)))
            .digest("hex");
          if (want.toLowerCase() !== have) problems.push(`${a}: sha256 ${have}, sidecar ${want}`);
        } catch (err) {
          problems.push(err.message);
        }
      }
      record("sha256", problems, `${agents.length} agent binaries match their .sha256`);
    }

    // --- updater -------------------------------------------------------------
    let releaseManifest = null;
    if (!updater) {
      skip("updater", "no updater public key in tauri.updater.conf.json");
    } else if (!byName.has("latest.json")) {
      record("updater", [`${tag} has no latest.json`]);
    } else {
      const problems = [];
      try {
        releaseManifest = JSON.parse(readFileSync(download("latest.json"), "utf8"));
        for (const p of platforms.platforms) {
          const asset = p.asset.replaceAll("{version}", version);
          for (const name of [asset, `${asset}.sig`]) {
            if (byName.has(name)) download(name);
          }
        }
        problems.push(
          ...manifestProblems({ manifest: releaseManifest, version, dir, pubkey, platforms })
        );
      } catch (err) {
        problems.push(err.message);
      }
      record(
        "updater",
        problems,
        `latest.json: ${platforms.platforms.length} targets, each signature verifies and is ` +
          `bound to ${version}`
      );
    }

    // --- attestations --------------------------------------------------------
    const subjects = attestationSubjects(
      assets.map((a) => a.name),
      opts.attestations,
      version,
      platforms
    );
    if (opts.attestations === "none") skip("attestations", "--attestations none");
    else if (subjects.length === 0) skip("attestations", "no assets to verify");
    else {
      const problems = [];
      for (const name of subjects) {
        try {
          const file = download(name);
          const r = gh([
            "attestation",
            "verify",
            file,
            "--repo",
            repo,
            "--signer-workflow",
            `${repo}/.github/workflows/release.yml`,
            "--source-ref",
            `refs/tags/${tag}`,
          ]);
          if (r.status !== 0) problems.push(`${name}: ${r.stderr.trim().split("\n")[0] ?? ""}`);
        } catch (err) {
          problems.push(err.message);
        }
        // Without --keep, the big archives do not pile up in the temp dir.
        if (!opts.keep) rmSync(path.join(dir, name), { force: true });
      }
      record(
        "attestations",
        problems,
        `${subjects.length} assets carry build provenance from release.yml at ${tag}`
      );
    }

    // --- latest --------------------------------------------------------------
    const problems = [];
    try {
      const latest = ghJson(["api", `repos/${repo}/releases/latest`]);
      if (latest.tag_name !== tag) {
        problems.push(`releases/latest is ${latest.tag_name}, not ${tag} (did Mark Latest run?)`);
      }
    } catch (err) {
      problems.push(`releases/latest: ${err.message}`);
    }
    if (updater) {
      const endpoint = platforms.endpoint;
      try {
        const res = await fetchUrl(endpoint);
        if (res.status !== 200) problems.push(`${endpoint} answered HTTP ${res.status}`);
        else {
          const served = JSON.parse(res.text);
          if (served.version !== version) {
            problems.push(`${endpoint} serves version ${served.version}, not ${version}`);
          } else if (
            releaseManifest &&
            JSON.stringify(served) !== JSON.stringify(releaseManifest)
          ) {
            problems.push(`${endpoint} differs from the latest.json attached to ${tag}`);
          }
        }
      } catch (err) {
        problems.push(`${endpoint}: ${err.message}`);
      }
    }
    record(
      "latest",
      problems,
      updater
        ? `releases/latest is ${tag} and the updater endpoint serves ${version}`
        : `releases/latest is ${tag}`
    );
  } finally {
    if (!opts.keep) rmSync(dir, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  out.log("");
  if (failed.length > 0) {
    out.log(`release-verify: ${tag}: ${failed.length} check(s) failed: ${failed.join(", ")}`);
    return 1;
  }
  out.log(`release-verify: ${tag}: all ${results.length} checks passed`);
  return 0;
}

/** CLI entry point; returns the exit status. */
export async function main(argv, deps = {}) {
  const out = deps.out ?? console;
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    out.error(`release-verify: ${err.message}`);
    return 2;
  }
  if (opts.help) {
    const text = readFileSync(new URL(import.meta.url), "utf8").split("\n");
    for (const line of text.slice(1)) {
      if (!line.startsWith("//")) break;
      out.log(line.replace(/^\/\/ ?/, ""));
    }
    return 0;
  }
  return verifyRelease(opts, deps);
}

if (isMainModule(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
