// Tests for the first-hour release checks (#7641). Everything runs against a
// fake `gh` and a fake updater endpoint built from in-memory fixtures: nothing
// reaches GitHub, and every test checks the script only ever reads.

import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { AGENTS, attestationSubjects, expectedAssets, main, parseArgs } from "./release-verify.mjs";
import { loadPlatforms } from "./updater-manifest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const VERSION = "1.2.3";
const TAG = `v${VERSION}`;
const REPO = "owner/repo";
const platforms = loadPlatforms();

/** A throwaway minisign key that signs like `tauri signer sign`. */
function makeSigner() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  const keyId = randomBytes(8);
  const pubText = `untrusted comment: minisign public key\n${Buffer.concat([
    Buffer.from("Ed"),
    keyId,
    raw,
  ]).toString("base64")}\n`;
  return {
    pubkey: Buffer.from(pubText).toString("base64"),
    sign(data, version) {
      const digest = createHash("blake2b512").update(data).digest();
      const sig = sign(null, digest, privateKey);
      const trusted = `timestamp:1\tfile:x\tversion:${version}`;
      const global = sign(null, Buffer.concat([sig, Buffer.from(trusted)]), privateKey);
      const text =
        "untrusted comment: signature from tauri secret key\n" +
        `${Buffer.concat([Buffer.from("ED"), keyId, sig]).toString("base64")}\n` +
        `trusted comment: ${trusted}\n${global.toString("base64")}\n`;
      return Buffer.from(text).toString("base64");
    },
  };
}

/** The asset list release.yml's "Verify Release Assets" step builds, by running it. */
function workflowExpectedAssets(updater) {
  const wf = parseYaml(readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8"));
  const step = wf.jobs["verify-release"].steps.find(
    (s) => s.name === "Verify expected asset set and release notes"
  );
  const script = step.run.slice(0, step.run.indexOf('echo "Fetching asset list'));
  const r = spawnSync("bash", ["-c", `${script}\nprintf '%s\\n' "\${expected[@]}"`], {
    encoding: "utf8",
    env: { ...process.env, VERSION, UPDATER: updater ? "true" : "false" },
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim().split("\n");
}

/**
 * A published release fixture: every expected asset with real content, the
 * updater bundles signed by `signer`, and a latest.json built from them.
 */
function fixture({ updater = true } = {}) {
  const signer = makeSigner();
  const files = new Map();
  for (const name of expectedAssets(VERSION, { updater })) files.set(name, Buffer.from(name));
  for (const a of AGENTS) {
    const hex = createHash("sha256").update(files.get(a)).digest("hex");
    files.set(`${a}.sha256`, Buffer.from(`${hex}  ${a}\n`));
  }
  if (updater) {
    const entries = {};
    for (const p of platforms.platforms) {
      const asset = p.asset.replaceAll("{version}", VERSION);
      const sig = signer.sign(files.get(asset), VERSION);
      files.set(`${asset}.sig`, Buffer.from(sig));
      entries[p.target] = {
        signature: sig,
        url: platforms.downloadBase.replaceAll("{version}", VERSION) + encodeURIComponent(asset),
      };
    }
    files.set(
      "latest.json",
      Buffer.from(JSON.stringify({ version: VERSION, notes: "", platforms: entries }))
    );
  }
  return {
    signer,
    files,
    release: {
      tag_name: TAG,
      html_url: `https://github.com/${REPO}/releases/tag/${TAG}`,
      draft: false,
      prerelease: false,
      body: "Notes.",
    },
    latestTag: TAG,
    run: { databaseId: 9, status: "completed", conclusion: "success", url: "https://x/9" },
    unattested: new Set(),
    endpoint: null, // null: serve the release's latest.json
  };
}

/** Run main() against fixture `fx`; returns the exit status, output and gh calls. */
async function verify(fx, extraArgs = [], { pubkey = fx.signer.pubkey } = {}) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
    const [a, b] = args;
    if (a === "run" && b === "list") return ok(JSON.stringify(fx.run ? [fx.run] : []));
    if (a === "api" && args[1] === `repos/${REPO}/releases/tags/${TAG}`) {
      if (!fx.release) return { status: 1, stdout: "", stderr: "HTTP 404: Not Found" };
      const assets = [...fx.files].map(([name, data]) => ({
        name,
        size: data.length,
        state: "uploaded",
      }));
      return ok(JSON.stringify({ ...fx.release, assets }));
    }
    if (a === "api" && args[1] === `repos/${REPO}/releases/latest`) {
      return ok(JSON.stringify({ tag_name: fx.latestTag }));
    }
    if (a === "release" && b === "download") {
      const dir = args[args.indexOf("--dir") + 1];
      const name = args[args.indexOf("--pattern") + 1];
      writeFileSync(path.join(dir, name), fx.files.get(name));
      return ok("");
    }
    if (a === "attestation" && b === "verify") {
      const name = path.basename(args[2]);
      return fx.unattested.has(name)
        ? { status: 1, stdout: "", stderr: "no matching attestations found" }
        : ok("");
    }
    throw new Error(`unexpected gh call: ${args.join(" ")}`);
  };
  const fetchText = async (url) => {
    calls.push(["fetch", url]);
    return { status: 200, text: fx.endpoint ?? fx.files.get("latest.json").toString() };
  };
  const lines = [];
  const out = { log: (l) => lines.push(l), error: (l) => lines.push(l) };
  const status = await main(["--version", VERSION, "--repo", REPO, ...extraArgs], {
    gh,
    fetchText,
    out,
    platforms,
    pubkey,
  });
  // Read-only: the only gh calls are lookups, downloads and attestation checks.
  for (const c of calls) {
    const head = c.slice(0, 2).join(" ");
    expect(
      ["run list", "release download", "attestation verify"].includes(head) ||
        c[0] === "api" ||
        c[0] === "fetch"
    ).toBe(true);
    if (c[0] === "api") expect(c).not.toContain("-X");
  }
  return { status, out: lines.join("\n"), calls };
}

describe("expectedAssets", () => {
  it("matches release.yml's Verify Release Assets list, with and without the updater", () => {
    expect(expectedAssets(VERSION, { updater: true })).toEqual(workflowExpectedAssets(true));
    expect(expectedAssets(VERSION, { updater: false })).toEqual(workflowExpectedAssets(false));
  });
});

describe("attestationSubjects", () => {
  const names = expectedAssets(VERSION, { updater: true });

  it("skips the .sha256 and .sig sidecars", () => {
    const all = attestationSubjects(names, "all", VERSION, platforms);
    expect(all.some((n) => n.endsWith(".sig") || n.endsWith(".sha256"))).toBe(false);
    expect(all).toContain("latest.json");
    expect(all).toContain(`termiHub-${VERSION}-debug-symbols-desktop-linux-x64.tar.gz`);
  });

  it("installers: only desktop bundles, updater bundles and agents", () => {
    const some = attestationSubjects(names, "installers", VERSION, platforms);
    expect(some).toContain(`termiHub-${VERSION}-macos-arm64.dmg`);
    expect(some).toContain(`termiHub-${VERSION}-macos-arm64.app.tar.gz`);
    expect(some).toContain("termihub-agent-windows-arm64.exe");
    expect(some.some((n) => n.includes("debug-symbols") || n.includes("sbom"))).toBe(false);
    expect(attestationSubjects(names, "none", VERSION, platforms)).toEqual([]);
  });
});

describe("parseArgs", () => {
  it("needs a version and a known attestation mode", () => {
    expect(() => parseArgs([])).toThrow("--version");
    expect(() => parseArgs(["--version", "1.2"])).toThrow("--version");
    expect(() => parseArgs(["--version", "1.2.3", "--attestations", "some"])).toThrow(
      "--attestations"
    );
    expect(() => parseArgs(["--version", "1.2.3", "--bogus"])).toThrow("unknown argument");
    expect(parseArgs(["--version", "v1.2.3"])).toMatchObject({
      version: "1.2.3",
      attestations: "all",
    });
  });

  it("main exits 2 on bad arguments", async () => {
    const out = { log: () => {}, error: () => {} };
    expect(await main(["--version", "x"], { out })).toBe(2);
  });
});

describe("verifyRelease", () => {
  it("passes every check on a correct published release", async () => {
    const r = await verify(fixture());
    expect(r.status, r.out).toBe(0);
    for (const check of [
      "release-run",
      "release",
      "assets",
      "sha256",
      "updater",
      "attestations",
      "latest",
    ]) {
      expect(r.out).toMatch(new RegExp(`PASS  ${check}\\b`));
    }
    expect(r.out).toContain("all 7 checks passed");
    expect(r.calls).toContainEqual(["fetch", platforms.endpoint]);
    const verified = r.calls.filter((c) => c[0] === "attestation");
    expect(verified).toHaveLength(
      expectedAssets(VERSION, { updater: true }).filter(
        (n) => !n.endsWith(".sig") && !n.endsWith(".sha256")
      ).length
    );
    expect(verified[0]).toEqual(
      expect.arrayContaining([
        "--signer-workflow",
        `${REPO}/.github/workflows/release.yml`,
        "--source-ref",
        `refs/tags/${TAG}`,
      ])
    );
  });

  it("downloads each asset once", async () => {
    const r = await verify(fixture());
    const downloads = r.calls
      .filter((c) => c[0] === "release")
      .map((c) => c[c.indexOf("--pattern") + 1]);
    // Attestation downloads are removed again without --keep, but the updater
    // and sha256 checks run first and share theirs.
    const counts = downloads.reduce((m, n) => m.set(n, (m.get(n) ?? 0) + 1), new Map());
    expect(counts.get("termihub-agent-linux-x64")).toBe(1);
  });

  const failing = [
    ["a failed Release run", (fx) => (fx.run.conclusion = "failure"), "release-run", "--failed"],
    ["no Release run", (fx) => (fx.run = null), "release-run", "no Release run"],
    ["a draft", (fx) => (fx.release.draft = true), "release", "draft"],
    ["a prerelease", (fx) => (fx.release.prerelease = true), "release", "prerelease"],
    ["empty notes", (fx) => (fx.release.body = " \n"), "release", "empty release notes"],
    [
      "a missing asset",
      (fx) => fx.files.delete(`termiHub-${VERSION}-debug-symbols-agent-linux-armv7.tar.gz`),
      "assets",
      "missing termiHub-1.2.3-debug-symbols-agent-linux-armv7.tar.gz",
    ],
    [
      "an agent that does not match its .sha256",
      (fx) => fx.files.set("termihub-agent-linux-arm64", Buffer.from("tampered")),
      "sha256",
      "termihub-agent-linux-arm64: sha256",
    ],
    [
      "an updater bundle signed for another version",
      (fx) => {
        const asset = `termiHub-${VERSION}-linux-x64.AppImage`;
        const sig = fx.signer.sign(fx.files.get(asset), "1.2.2");
        fx.files.set(`${asset}.sig`, Buffer.from(sig));
        const m = JSON.parse(fx.files.get("latest.json").toString());
        m.platforms["linux-x86_64-appimage"].signature = sig;
        fx.files.set("latest.json", Buffer.from(JSON.stringify(m)));
        fx.endpoint = JSON.stringify(m);
      },
      "updater",
      'signed for version "1.2.2"',
    ],
    [
      "a latest.json for another version",
      (fx) => {
        const m = JSON.parse(fx.files.get("latest.json").toString());
        fx.files.set("latest.json", Buffer.from(JSON.stringify({ ...m, version: "1.2.2" })));
        fx.endpoint = JSON.stringify(m);
      },
      "updater",
      'version is "1.2.2"',
    ],
    [
      "an asset without provenance",
      (fx) => fx.unattested.add(`termiHub-${VERSION}-windows-x64.msi`),
      "attestations",
      "termiHub-1.2.3-windows-x64.msi: no matching attestations",
    ],
    [
      "releases/latest on the old release",
      (fx) => (fx.latestTag = "v1.2.2"),
      "latest",
      "Mark Latest",
    ],
    [
      "an endpoint that still serves the old version",
      (fx) => (fx.endpoint = JSON.stringify({ version: "1.2.2", platforms: {} })),
      "latest",
      "serves version 1.2.2",
    ],
    [
      "an endpoint that differs from the release's latest.json",
      (fx) => {
        const m = JSON.parse(fx.files.get("latest.json").toString());
        fx.endpoint = JSON.stringify({ ...m, notes: "other" });
      },
      "latest",
      "differs from the latest.json",
    ],
  ];

  it.each(failing)("fails on %s", async (_, mutate, check, message) => {
    const fx = fixture();
    mutate(fx);
    const r = await verify(fx);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(`FAIL  ${check}`);
    expect(r.out).toContain(message);
    expect(r.out).toMatch(new RegExp(`check\\(s\\) failed: .*${check}`));
  });

  it("reports a missing release and still checks releases/latest", async () => {
    const fx = fixture();
    fx.release = null;
    const r = await verify(fx);
    expect(r.status).toBe(1);
    expect(r.out).toContain("FAIL  release");
    expect(r.out).toContain("SKIP  assets");
    expect(r.out).toMatch(/FAIL {2}updater|FAIL {2}latest/);
  });

  it("skips the updater check and the endpoint without an updater key", async () => {
    const fx = fixture({ updater: false });
    const r = await verify(fx, [], { pubkey: "" });
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("SKIP  updater");
    expect(r.calls.some((c) => c[0] === "fetch")).toBe(false);
  });

  it("--attestations none skips them, installers limits them", async () => {
    let r = await verify(fixture(), ["--attestations", "none"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("SKIP  attestations");
    expect(r.calls.some((c) => c[0] === "attestation")).toBe(false);
    r = await verify(fixture(), ["--attestations", "installers"]);
    expect(r.status).toBe(0);
    const verified = r.calls.filter((c) => c[0] === "attestation").map((c) => path.basename(c[2]));
    expect(verified.some((n) => n.includes("debug-symbols"))).toBe(false);
    expect(verified).toContain(`termiHub-${VERSION}-linux-arm64.deb`);
  });
});
