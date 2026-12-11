// Tests for updater-signing.sh's zip extraction. The Windows update rehearsal
// died at `unzip: command not found`: windows-latest's Git Bash has no unzip,
// so the script falls back to the bsdtar Windows ships as System32\tar.exe.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "updater-signing.sh");
const which = (tool) => {
  const r = spawnSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
};
const BASH = which("bash");
const DIRNAME = which("dirname");
// macOS's tar is bsdtar, the same tool as Windows' System32\tar.exe.
const BSDTAR = ["bsdtar", "tar"]
  .map(which)
  .find((t) => t && /bsdtar/.test(spawnSync(t, ["--version"], { encoding: "utf8" }).stdout ?? ""));
const ZIP = which("zip");

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "updater-signing-"));
  mkdirSync(path.join(dir, "bin"));
  mkdirSync(path.join(dir, "out"));
  mkdirSync(path.join(dir, "win", "System32"), { recursive: true });
  // A PATH that holds only what sourcing the script needs: no unzip.
  symlinkSync(DIRNAME, path.join(dir, "bin", "dirname"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const stub = (file, body) => {
  writeFileSync(file, `#!${BASH}\n${body}\n`);
  chmodSync(file, 0o755);
};

/** Source the script and call extract_zip ARCHIVE cargo-tauri.exe OUT. */
const extract = (archive, env = {}) =>
  spawnSync(
    BASH,
    [
      "-c",
      'source "$1"; extract_zip "$2" cargo-tauri.exe "$3"',
      "t",
      SCRIPT,
      archive,
      `${dir}/out`,
    ],
    { encoding: "utf8", env: { PATH: path.join(dir, "bin"), ...env } }
  );

describe.skipIf(process.platform === "win32" || !BASH || !DIRNAME)(
  "updater-signing.sh extract_zip",
  () => {
    it("uses unzip where the host has it (macOS, Linux)", () => {
      stub(path.join(dir, "bin", "unzip"), `printf '%s\\n' "$@" > "${dir}/unzip.args"`);
      stub(path.join(dir, "win", "System32", "tar.exe"), `: > "${dir}/tar.called"`);
      const r = extract("/a/signer.zip", { SYSTEMROOT: path.join(dir, "win") });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(path.join(dir, "unzip.args"), "utf8").trim().split("\n")).toEqual([
        "-q",
        "/a/signer.zip",
        "cargo-tauri.exe",
        "-d",
        `${dir}/out`,
      ]);
      expect(existsSync(path.join(dir, "tar.called"))).toBe(false);
    });

    it("falls back to System32's bsdtar when there is no unzip (windows-latest)", () => {
      stub(path.join(dir, "win", "System32", "tar.exe"), `printf '%s\\n' "$@" > "${dir}/tar.args"`);
      const r = extract("/a/signer.zip", { SYSTEMROOT: path.join(dir, "win") });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(path.join(dir, "tar.args"), "utf8").trim().split("\n")).toEqual([
        "-xf",
        "/a/signer.zip",
        "-C",
        `${dir}/out`,
        "cargo-tauri.exe",
      ]);
    });

    it("takes the Windows directory from WINDIR when SYSTEMROOT is unset", () => {
      stub(path.join(dir, "win", "System32", "tar.exe"), `: > "${dir}/tar.called"`);
      const r = extract("/a/signer.zip", { WINDIR: path.join(dir, "win") });
      expect(r.status, r.stderr).toBe(0);
      expect(existsSync(path.join(dir, "tar.called"))).toBe(true);
    });

    it("fails with a clear message when the host has neither", () => {
      const r = extract("/a/signer.zip");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/cannot extract \/a\/signer\.zip: no unzip, and no bsdtar/);
    });

    it.skipIf(!BSDTAR || !ZIP)("bsdtar really extracts the one member from a zip", () => {
      writeFileSync(path.join(dir, "cargo-tauri.exe"), "signer\n");
      writeFileSync(path.join(dir, "other.txt"), "not wanted\n");
      const z = spawnSync(ZIP, ["-q", "signer.zip", "cargo-tauri.exe", "other.txt"], { cwd: dir });
      expect(z.status).toBe(0);
      symlinkSync(BSDTAR, path.join(dir, "win", "System32", "tar.exe"));
      const r = extract(path.join(dir, "signer.zip"), { SYSTEMROOT: path.join(dir, "win") });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(path.join(dir, "out", "cargo-tauri.exe"), "utf8")).toBe("signer\n");
      expect(existsSync(path.join(dir, "out", "other.txt"))).toBe(false);
    });

    it("still runs its commands when executed, not sourced", () => {
      const r = spawnSync(BASH, [SCRIPT, "bogus"], { encoding: "utf8" });
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/command must be install-signer or sign/);
    });
  }
);
