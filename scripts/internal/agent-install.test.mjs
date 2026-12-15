// Runs crates/agent/install.sh against a throwaway copy of the repo layout, with stub
// cargo/systemctl/id commands on PATH, so its binary lookup is graded without
// installing anything (#7582).
//
// The agent is a cargo workspace member, so `cargo build --release -p
// termihub-agent` writes to the repo-root target/, but the old installer only
// looked at crates/agent/target/release and failed after a normal build. The installer
// must take the target directory from `cargo metadata`, fall back to the
// repo-root target/ (a symlink in the dev checkouts), and accept a path argument.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import process from "process";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVICE = "termihub-agent.service";

let work;
let repo;
let bin;

/** Write an executable stub command into the stub bin directory. */
function stub(name, body) {
  writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(path.join(bin, name), 0o755);
}

/** Stub `cargo metadata` so it reports `dir` as the workspace target_directory. */
function cargoReports(dir) {
  writeFileSync(
    path.join(work, "metadata.json"),
    JSON.stringify({ packages: [], target_directory: dir, workspace_root: repo, version: 1 })
  );
  stub("cargo", `[ "$1" = metadata ] || exit 1\ncat "${path.join(work, "metadata.json")}"`);
}

/** Place a fake agent binary at `<dir>/release/termihub-agent`. */
function fakeBinary(dir, content = "fake-agent") {
  mkdirSync(path.join(dir, "release"), { recursive: true });
  const file = path.join(dir, "release", "termihub-agent");
  writeFileSync(file, content);
  chmodSync(file, 0o755);
  return file;
}

function run(...args) {
  const result = spawnSync("bash", [path.join(repo, "crates", "agent", "install.sh"), ...args], {
    encoding: "utf8",
    // Run from an unrelated cwd: the installer must not depend on `cd agent`.
    cwd: work,
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, STUB_LOG: path.join(work, "calls.log") },
  });
  return { out: result.stdout + result.stderr, status: result.status };
}

function calls() {
  const log = path.join(work, "calls.log");
  return existsSync(log) ? readFileSync(log, "utf8") : "";
}

beforeEach(() => {
  work = mkdtempSync(path.join(tmpdir(), "agent-install-"));
  repo = path.join(work, "repo");
  bin = path.join(work, "bin");
  mkdirSync(path.join(repo, "crates", "agent", "systemd"), { recursive: true });
  mkdirSync(bin);
  copyFileSync(
    path.join(ROOT, "crates", "agent", "install.sh"),
    path.join(repo, "crates", "agent", "install.sh")
  );
  copyFileSync(
    path.join(ROOT, "crates", "agent", "systemd", SERVICE),
    path.join(repo, "crates", "agent", "systemd", SERVICE)
  );
  writeFileSync(
    path.join(repo, "crates", "agent", "Cargo.toml"),
    '[package]\nname = "termihub-agent"\n'
  );
  // Default: no usable cargo (as under sudo on a Pi). Tests override as needed.
  stub("cargo", "exit 127");
  stub("systemctl", 'echo "systemctl $*" >>"$STUB_LOG"');
  // A non-root uid, so a live install refuses before touching the system even
  // when the test runner itself is root (CI containers).
  stub("id", "echo 1000");
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

// The installer is a Linux/systemd bash script, and the stubs need a POSIX PATH
// and bash, so Windows skips it. Linux and macOS grade it.
describe.skipIf(process.platform === "win32")("agent install.sh binary lookup (#7582)", () => {
  it("installs the binary from the workspace target dir reported by cargo metadata", () => {
    const custom = path.join(work, "custom-target");
    fakeBinary(custom, "from-metadata");
    fakeBinary(path.join(repo, "target"), "from-repo-root");
    cargoReports(custom);
    const dest = path.join(work, "stage");

    const { out, status } = run("--destdir", dest);

    expect(status, out).toBe(0);
    expect(readFileSync(path.join(dest, "usr/local/bin/termihub-agent"), "utf8")).toBe(
      "from-metadata"
    );
    expect(existsSync(path.join(dest, "etc/systemd/system", SERVICE))).toBe(true);
    // A staged install never reloads or enables the live systemd.
    expect(calls()).toBe("");
  });

  it("falls back to the repo-root target/ (a symlink) when cargo is unavailable", () => {
    const real = path.join(work, "build-volume", "target");
    fakeBinary(real, "from-symlinked-root");
    symlinkSync(real, path.join(repo, "target"));
    const dest = path.join(work, "stage");

    const { out, status } = run("--destdir", dest);

    expect(status, out).toBe(0);
    expect(readFileSync(path.join(dest, "usr/local/bin/termihub-agent"), "utf8")).toBe(
      "from-symlinked-root"
    );
  });

  it("still accepts a legacy crates/agent/target build", () => {
    fakeBinary(path.join(repo, "crates", "agent", "target"), "from-agent-target");
    const dest = path.join(work, "stage");

    const { out, status } = run("--destdir", dest);

    expect(status, out).toBe(0);
    expect(readFileSync(path.join(dest, "usr/local/bin/termihub-agent"), "utf8")).toBe(
      "from-agent-target"
    );
  });

  it("prefers an explicit binary path, positional or --binary", () => {
    fakeBinary(path.join(repo, "target"), "from-repo-root");
    const explicit = path.join(work, "cross", "termihub-agent");
    mkdirSync(path.dirname(explicit));
    writeFileSync(explicit, "from-argument");

    for (const args of [[explicit], ["--binary", explicit]]) {
      const dest = path.join(work, `stage-${args.length}`);
      const { out, status } = run("--destdir", dest, ...args);
      expect(status, out).toBe(0);
      expect(readFileSync(path.join(dest, "usr/local/bin/termihub-agent"), "utf8")).toBe(
        "from-argument"
      );
    }
  });

  it("fails on a missing explicit path instead of searching elsewhere", () => {
    fakeBinary(path.join(repo, "target"), "from-repo-root");
    const { out, status } = run("--dry-run", path.join(work, "nope"));
    expect(status).toBe(1);
    expect(out).toContain("binary not found at");
  });

  it("lists every searched location when no binary exists", () => {
    const { out, status } = run("--dry-run");
    expect(status).toBe(1);
    expect(out).toContain(path.join(repo, "target", "release", "termihub-agent"));
    expect(out).toContain(
      path.join(repo, "crates", "agent", "target", "release", "termihub-agent")
    );
    expect(out).toContain("cargo build --release -p termihub-agent");
  });

  it("changes nothing in --dry-run mode", () => {
    fakeBinary(path.join(repo, "target"));
    const dest = path.join(work, "stage");

    const { out, status } = run("--dry-run", "--destdir", dest);

    expect(status, out).toBe(0);
    expect(out).toContain("[dry-run] install -m 755");
    expect(out).toContain("Dry run: nothing was changed.");
    expect(existsSync(dest)).toBe(false);
  });

  it("refuses a live install without root", () => {
    fakeBinary(path.join(repo, "target"));
    const { out, status } = run();
    expect(status).toBe(1);
    expect(out).toContain("must be run as root");
    expect(calls()).toBe("");
  });

  it("prints usage for --help", () => {
    const { out, status } = run("--help");
    expect(status).toBe(0);
    expect(out).toContain("Usage: sudo ./install.sh");
  });
});
