#!/usr/bin/env node
// Config helpers for the in-app update rehearsal (#6275).
//
// The rehearsal (scripts/internal/update-rehearsal.sh, run by
// .github/workflows/update-rehearsal.yml) proves the in-place update path on CI
// with a THROW-AWAY minisign key and a loopback feed, long before two real
// signed releases exist. It never uses the real updater key, a repository
// secret or a GitHub release. This module writes the three files that make a
// test build talk to that feed instead of GitHub:
//
//   config     A Tauri `--config` fragment for one rehearsal build: the app
//              version, the throw-away public key and the loopback
//              `latest.json` endpoint (`dangerousInsecureTransportProtocol`
//              only here, for 127.0.0.1). It is merged into test builds only;
//              release.yml merges app/src-tauri/tauri.updater.conf.json instead.
//   platforms  An updater-platforms.json for the rehearsed target(s) only, with
//              a loopback `downloadBase`, so the real updater-manifest.mjs and
//              updater-signing.sh write and sign the rehearsal's latest.json.
//   tamper     A copy of a latest.json whose signatures are replaced by another
//              bundle's `.sig` (same key, same signed version, other bytes).
//              The app must refuse it and install nothing.
//
// Usage:
//   node scripts/internal/update-rehearsal.mjs config --version V
//       --pubkey-file FILE --port P --out FILE
//   node scripts/internal/update-rehearsal.mjs platforms --port P
//       --target T [--target T ...] --out FILE
//   node scripts/internal/update-rehearsal.mjs tamper --manifest FILE
//       --signature-file FILE --out FILE
//
// Exit status: 0 ok, 1 failure, 2 bad arguments.

import { readFileSync, writeFileSync } from "node:fs";
import { isMainModule } from "./is-main-module.mjs";
import { parseCliArgs } from "./cli-args.mjs";
import { loadPlatforms } from "./updater-manifest.mjs";

const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;

/** The loopback origin of the rehearsal feed on `port`. */
export function feedOrigin(port) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    throw new Error(`port must be an integer in 1024..65535, got ${JSON.stringify(port)}`);
  }
  return `http://127.0.0.1:${n}`;
}

/**
 * The Tauri config fragment of one rehearsal build.
 *
 * `requireSignedVersion` and the `passive` Windows install mode mirror
 * app/src-tauri/tauri.updater.conf.json, so the rehearsal verifies exactly what a
 * release build verifies; only the key and the endpoint differ.
 */
export function rehearsalConfig({ version, pubkey, port }) {
  if (!VERSION_RE.test(version ?? "")) throw new Error(`bad version ${JSON.stringify(version)}`);
  const key = (pubkey ?? "").trim();
  if (!key) throw new Error("the public key is empty");
  return {
    version,
    plugins: {
      updater: {
        pubkey: key,
        endpoints: [`${feedOrigin(port)}/latest.json`],
        dangerousInsecureTransportProtocol: true,
        requireSignedVersion: true,
        windows: { installMode: "passive" },
      },
    },
  };
}

/**
 * The platforms file of the rehearsal: the published entries for `targets`
 * only, downloaded from the loopback feed (`/download/v{version}/<asset>`).
 */
export function rehearsalPlatforms(platforms, { port, targets }) {
  if (!targets?.length) throw new Error("at least one --target is required");
  const origin = feedOrigin(port);
  const picked = targets.map((target) => {
    const entry = platforms.platforms.find((p) => p.target === target);
    if (!entry) throw new Error(`${target} is not a published updater target`);
    return entry;
  });
  return {
    $comment: "Update rehearsal (#6275): written by update-rehearsal.mjs, never committed.",
    endpoint: `${origin}/latest.json`,
    downloadBase: `${origin}/download/v{version}/`,
    platforms: picked,
  };
}

/** `manifest` with every platform's signature replaced by `signature`. */
export function tamperedManifest(manifest, signature) {
  const sig = (signature ?? "").trim();
  if (!sig) throw new Error("the replacement signature is empty");
  const platforms = manifest?.platforms;
  if (!platforms || typeof platforms !== "object" || Object.keys(platforms).length === 0) {
    throw new Error("the manifest has no platforms");
  }
  const swapped = {};
  for (const [target, entry] of Object.entries(platforms)) {
    if (entry.signature?.trim() === sig) {
      throw new Error(`${target} already carries the replacement signature`);
    }
    swapped[target] = { ...entry, signature: sig };
  }
  return { ...manifest, platforms: swapped };
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!["config", "platforms", "tamper"].includes(command)) {
    throw new Error("command must be config, platforms or tamper");
  }
  const keys = {
    version: "version",
    "pubkey-file": "pubkeyFile",
    port: "port",
    out: "out",
    manifest: "manifest",
    "signature-file": "signatureFile",
  };
  const options = { target: { type: "string", multiple: true } };
  for (const name of Object.keys(keys)) options[name] = { type: "string" };
  const { values } = parseCliArgs(rest, {
    options,
    unknown: (arg) => `unknown option ${arg}`,
    missingValue: (flag) => `${flag} needs a value`,
  });
  const opts = { command, targets: values.target ?? [] };
  for (const [name, key] of Object.entries(keys)) {
    if (values[name] !== undefined) opts[key] = values[name];
  }
  const need = {
    config: ["version", "pubkeyFile", "port", "out"],
    platforms: ["port", "out"],
    tamper: ["manifest", "signatureFile", "out"],
  }[command];
  for (const key of need) {
    if (!opts[key]) throw new Error(`missing ${key} for ${command}`);
  }
  return opts;
}

const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/** CLI entry point; returns the exit status. */
export function main(argv, out = console) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    out.error(`update-rehearsal: ${err.message}`);
    return 2;
  }
  try {
    if (opts.command === "config") {
      const pubkey = readFileSync(opts.pubkeyFile, "utf8");
      writeJson(opts.out, rehearsalConfig({ version: opts.version, pubkey, port: opts.port }));
    } else if (opts.command === "platforms") {
      writeJson(
        opts.out,
        rehearsalPlatforms(loadPlatforms(), { port: opts.port, targets: opts.targets })
      );
    } else {
      const manifest = JSON.parse(readFileSync(opts.manifest, "utf8"));
      const signature = readFileSync(opts.signatureFile, "utf8");
      writeJson(opts.out, tamperedManifest(manifest, signature));
    }
  } catch (err) {
    out.error(`update-rehearsal: ${err.message}`);
    return 1;
  }
  out.log(`update-rehearsal: wrote ${opts.out}`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
