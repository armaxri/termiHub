// Runs the apt-retries action's scripts against a scratch apt directory.
//
// The runner image's packages.microsoft.com repository for Ubuntu 26.04 began
// answering 403 ("is no longer signed") in 2026-12, and `apt-get update` then
// exited 100 in jobs that install nothing from it.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ACTION = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".github",
  "actions",
  "apt-retries"
);
const HAS_BASH = spawnSync("bash", ["--version"]).status === 0;

let etc;
beforeEach(() => {
  etc = mkdtempSync(path.join(os.tmpdir(), "apt-retries-"));
  mkdirSync(path.join(etc, "sources.list.d"));
});
afterEach(() => rmSync(etc, { recursive: true, force: true }));

const put = (name, text) => writeFileSync(path.join(etc, name), text);
const read = (name) => readFileSync(path.join(etc, name), "utf8");
const run = (script, env = {}) =>
  spawnSync("bash", [path.join(ACTION, script)], {
    encoding: "utf8",
    env: { ...process.env, APT_ETC: etc, ...env },
  });

const UBUNTU_SOURCES = `Types: deb
URIs: mirror+file:/etc/apt/apt-mirrors.txt
Suites: resolute resolute-updates
Components: main universe

Types: deb
URIs: http://security.ubuntu.com/ubuntu/
Suites: resolute-security
Components: main universe
`;
const MICROSOFT_LIST =
  "deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft-prod.gpg] " +
  "https://packages.microsoft.com/ubuntu/26.04/prod resolute main\n";

describe.skipIf(process.platform === "win32" || !HAS_BASH)("third-party-sources.sh", () => {
  it("moves a third-party list out of sources.list.d and keeps the Ubuntu sources", () => {
    put("sources.list.d/ubuntu.sources", UBUNTU_SOURCES);
    put("sources.list.d/microsoft-prod.list", MICROSOFT_LIST);
    put(
      "sources.list.d/azure-cli.sources",
      "Types: deb\nURIs: https://packages.microsoft.com/repos/azure-cli/\nSuites: resolute\n"
    );
    const r = run("third-party-sources.sh");
    expect(r.status, r.stderr).toBe(0);
    expect(readdirSync(path.join(etc, "sources.list.d"))).toEqual(["ubuntu.sources"]);
    expect(read("sources.list.d/ubuntu.sources")).toBe(UBUNTU_SOURCES);
    expect(readdirSync(path.join(etc, "sources.list.d.ci-disabled")).sort()).toEqual([
      "azure-cli.sources",
      "microsoft-prod.list",
    ]);
    expect(read("sources.list.d.ci-disabled/microsoft-prod.list")).toBe(MICROSOFT_LIST);
    expect(r.stdout).toMatch(/microsoft-prod\.list: https:\/\/packages\.microsoft\.com/);
  });

  it("comments out only the third-party lines of a mixed one-line file", () => {
    put(
      "sources.list",
      "# the archive\ndeb http://archive.ubuntu.com/ubuntu resolute main\n" +
        MICROSOFT_LIST +
        "deb-src https://ppa.launchpadcontent.net/x/y/ubuntu resolute main\n"
    );
    const r = run("third-party-sources.sh");
    expect(r.status, r.stderr).toBe(0);
    expect(read("sources.list")).toBe(
      "# the archive\ndeb http://archive.ubuntu.com/ubuntu resolute main\n" +
        `# disabled by apt-retries: ${MICROSOFT_LIST}` +
        "# disabled by apt-retries: deb-src https://ppa.launchpadcontent.net/x/y/ubuntu resolute main\n"
    );
  });

  it("does not take a look-alike host for an Ubuntu one", () => {
    put("sources.list.d/fake.list", "deb https://ubuntu.com.example.org/ubuntu resolute main\n");
    put("sources.list.d/ports.list", "deb http://ports.ubuntu.com/ubuntu-ports resolute main\n");
    const r = run("third-party-sources.sh");
    expect(r.status, r.stderr).toBe(0);
    expect(readdirSync(path.join(etc, "sources.list.d"))).toEqual(["ports.list"]);
  });

  it("changes nothing, twice, when every source is an Ubuntu one", () => {
    put("sources.list.d/ubuntu.sources", UBUNTU_SOURCES);
    for (let i = 0; i < 2; i += 1) {
      const r = run("third-party-sources.sh");
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/No third-party apt source/);
    }
    expect(existsSync(path.join(etc, "sources.list.d.ci-disabled"))).toBe(false);
  });

  it("warns about, and leaves, a deb822 file that mixes both", () => {
    const mixed = UBUNTU_SOURCES + "\nTypes: deb\nURIs: https://example.org/repo\nSuites: x\n";
    put("sources.list.d/mixed.sources", mixed);
    const r = run("third-party-sources.sh");
    expect(r.status, r.stderr).toBe(0);
    expect(read("sources.list.d/mixed.sources")).toBe(mixed);
    expect(r.stdout).toMatch(/::warning title=APT third-party source kept::/);
  });
});

describe.skipIf(process.platform === "win32" || !HAS_BASH)("update-with-retry.sh", () => {
  /** A fake apt-get that fails its first `failures` calls and logs each call. */
  const fakeApt = (failures) => {
    const bin = path.join(etc, "apt-get");
    const log = path.join(etc, "calls");
    writeFileSync(
      bin,
      `#!/usr/bin/env bash\necho "$*" >> "${log}"\n` +
        `[ "$(wc -l < "${log}")" -gt ${failures} ] || exit 100\n`
    );
    chmodSync(bin, 0o755);
    return { APT_GET: bin, APT_UPDATE_SLEEP: "0" };
  };
  const calls = () => read("calls").trim().split("\n");

  it("runs one update when it works", () => {
    const r = run("update-with-retry.sh", fakeApt(0));
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toEqual(["-o Acquire::Retries=5 update"]);
  });

  it("retries a failed update and succeeds", () => {
    const r = run("update-with-retry.sh", fakeApt(2));
    expect(r.status, r.stderr).toBe(0);
    expect(calls()).toHaveLength(3);
    expect(r.stdout).toMatch(/attempt 2\/3/);
  });

  it("gives up after the bounded number of attempts, with an annotation", () => {
    const r = run("update-with-retry.sh", fakeApt(99));
    expect(r.status).toBe(1);
    expect(calls()).toHaveLength(3);
    expect(r.stdout).toMatch(/::error title=apt-get update failed::/);
  });
});
