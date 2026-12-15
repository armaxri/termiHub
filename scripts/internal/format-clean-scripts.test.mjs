// Pins scripts/format.{sh,cmd} to the globs that `pnpm format:check` and
// `pnpm markdownlint` check, and scripts/clean.{sh,cmd} to every Cargo target
// directory (#7656). A format script that hand-rolls its own globs drifts: it
// once skipped tests/visual/**, so ./scripts/format.sh did not make
// ./scripts/check.sh pass.
import { describe, it, expect } from "vitest";
import { execFileSync } from "child_process";
import process from "process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  readdirSync,
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  chmodSync,
  copyFileSync,
} from "fs";
import { tmpdir } from "os";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const scripts = JSON.parse(read("package.json")).scripts;

/** The non-comment lines of a .sh or .cmd script. */
function codeLines(rel) {
  return read(rel)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !/^rem(\s|$)/i.test(l));
}

describe("package format scripts", () => {
  it("`format` is `format:check` with --write", () => {
    expect(scripts.format).toBe(
      scripts["format:check"].replace(/^prettier --check /, "prettier --write ")
    );
    expect(scripts["format:check"]).toMatch(/^prettier --check /);
  });

  it("`markdownlint:fix` is `markdownlint` with --fix", () => {
    expect(scripts["markdownlint:fix"]).toBe(
      scripts.markdownlint.replace(/(--config \S+) /, "$1 --fix ")
    );
  });
});

describe.each(["scripts/format.sh", "scripts/format.cmd"])("%s", (rel) => {
  const lines = codeLines(rel);

  it("runs the `format` and `markdownlint:fix` package scripts", () => {
    expect(lines.some((l) => /\bpnpm run format$/.test(l))).toBe(true);
    expect(lines.some((l) => /\bpnpm run markdownlint:fix$/.test(l))).toBe(true);
  });

  it("does not call prettier or markdownlint with its own globs", () => {
    expect(lines.filter((l) => /\b(prettier|markdownlint-cli2)\b/.test(l))).toEqual([]);
  });

  it("formats the workspace and the RDP sidecar outside it", () => {
    expect(lines).toContain("cargo fmt --all");
    expect(lines.some((l) => /rdp-sidecar/.test(l))).toBe(true);
  });
});

describe.each(["scripts/clean.sh", "scripts/clean.cmd"])("%s", (rel) => {
  it("cleans the workspace and the RDP sidecar target", () => {
    const text = codeLines(rel).join("\n");
    expect(text).toMatch(/clean_cargo_target Cargo\.toml target/);
    expect(text).toMatch(
      /clean_cargo_target crates[\\/]rdp-sidecar[\\/]Cargo\.toml crates[\\/]rdp-sidecar[\\/]target/
    );
  });
});

describe.runIf(process.platform !== "win32")("scripts/clean.sh on a scratch repo", () => {
  /** A git repo holding clean.sh, with a stub `cargo` that logs its args. */
  function scratch() {
    const dir = mkdtempSync(path.join(tmpdir(), "clean-sh-"));
    const repo = path.join(dir, "repo");
    mkdirSync(path.join(repo, "scripts"), { recursive: true });
    mkdirSync(path.join(repo, "crates/rdp-sidecar"), { recursive: true });
    copyFileSync(path.join(ROOT, "scripts/clean.sh"), path.join(repo, "scripts/clean.sh"));
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "cargo"), `#!/bin/sh\necho "$@" >> "${dir}/cargo.log"\n`);
    chmodSync(path.join(bin, "cargo"), 0o755);
    const run = () =>
      execFileSync("bash", ["scripts/clean.sh"], {
        cwd: repo,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: "utf8",
      });
    const cargoLog = () =>
      existsSync(path.join(dir, "cargo.log"))
        ? readFileSync(path.join(dir, "cargo.log"), "utf8")
        : "";
    return {
      dir,
      repo,
      run,
      cargoLog,
      cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  it("runs cargo clean for both manifests when the targets are plain dirs", () => {
    const s = scratch();
    try {
      mkdirSync(path.join(s.repo, "target/debug"), { recursive: true });
      mkdirSync(path.join(s.repo, "crates/rdp-sidecar/target/debug"), { recursive: true });
      s.run();
      expect(s.cargoLog()).toBe(
        "clean --manifest-path Cargo.toml\nclean --manifest-path crates/rdp-sidecar/Cargo.toml\n"
      );
    } finally {
      s.cleanup();
    }
  });

  it("empties symlinked targets but keeps the links", () => {
    const s = scratch();
    try {
      for (const [link, vol] of [
        ["target", "vol/target"],
        ["crates/rdp-sidecar/target", "vol/sidecar-target"],
      ]) {
        const real = path.join(s.dir, vol);
        mkdirSync(path.join(real, "debug/deps"), { recursive: true });
        writeFileSync(path.join(real, ".rustc_info.json"), "{}");
        writeFileSync(path.join(real, "CACHEDIR.TAG"), "x");
        symlinkSync(real, path.join(s.repo, link));
      }
      s.run();
      expect(s.cargoLog()).toBe("");
      for (const link of ["target", "crates/rdp-sidecar/target"]) {
        const p = path.join(s.repo, link);
        expect(lstatSync(p).isSymbolicLink()).toBe(true);
        expect(readdirSync(p)).toEqual([]);
      }
    } finally {
      s.cleanup();
    }
  });
});
