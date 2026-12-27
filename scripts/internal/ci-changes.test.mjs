import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AGENT_FILES,
  AGENT_ROOTS,
  classify,
  allAreas,
  testMatrix,
  LINUX_TEST_SHARDS,
  formatOutputs,
  findCommentOnlyRust,
  isNarrowableRustSource,
  hasSkipTestsTag,
  skipTestsRequested,
  skipTestsNote,
  skipTestsBlockers,
  resolveSkipTests,
  skipTestsIgnoredNote,
  SKIP_TESTS_TAG,
} from "./ci-changes.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "ci-changes.mjs");
const REPO_ROOT = path.resolve(path.dirname(SCRIPT), "..", "..");

const on = (flags) => Object.keys(flags).filter((k) => flags[k]);

describe("classify", () => {
  it("runs nothing for an editor and agent config only PR", () => {
    expect(on(classify([".vscode/settings.json", ".claude/settings.json"]))).toEqual([]);
  });

  it("runs only the markdown checks for a docs-only PR", () => {
    expect(on(classify(["docs/contributing.md", "README.md", "docs/features.md"]))).toEqual([
      "markdown",
    ]);
  });

  it("runs the Rust gates and the notices suite for a license-config change", () => {
    expect(on(classify([".cargo/about.toml"]))).toEqual([
      "rust",
      "frontend",
      "agent",
      "rustdoc",
      "plugin_fuzz",
    ]);
    expect(classify([".cargo/deny.toml"]).deps).toBe(true);
  });

  it("runs only the markdown checks for a markdownlint-config-only PR", () => {
    expect(on(classify([".config/markdownlint.jsonc"]))).toEqual(["markdown"]);
  });

  it("treats a frontend-only PR as frontend (no Rust)", () => {
    expect(on(classify(["app/src/components/Foo.tsx", "app/src/store/appStore.ts"]))).toEqual([
      "frontend",
    ]);
  });

  it("runs the frontend lanes for a rendered-visual-check change (#4712)", () => {
    expect(on(classify(["tests/visual/surfaces.spec.ts"]))).toEqual(["frontend"]);
  });

  it("treats a Rust-only PR as rust (no frontend)", () => {
    expect(on(classify(["app/src-tauri/src/lib.rs"]))).toEqual(["rust", "rustdoc"]);
  });

  it("flags agent for anything the agent binary builds from (#3615)", () => {
    expect(on(classify(["crates/agent/src/main.rs"]))).toEqual(["rust", "agent", "rustdoc"]);
    expect(on(classify(["crates/core/src/lib.rs"]))).toEqual([
      "rust",
      "sidecar",
      "agent",
      "rustdoc",
    ]);
    expect(on(classify(["crates/agent/tests/local_agent_integration.rs"]))).toEqual([
      "rust",
      "agent",
      "rustdoc",
    ]);
    expect(on(classify(["crates/vendor/vnc-rs/src/lib.rs"]))).toEqual(["rust", "agent", "rustdoc"]);
    expect(classify(["crates/plugin-api/src/lib.rs"])).toMatchObject({ rust: true, agent: true });
    expect(classify(["crates/plugin-runner/src/lib.rs"])).toMatchObject({
      rust: true,
      agent: true,
    });
    expect(classify(["crates/win-security/src/lib.rs"])).toMatchObject({ rust: true, agent: true });
    expect(classify(["rust-toolchain.toml"])).toMatchObject({ rust: true, agent: true });
    expect(classify(["Cargo.lock"])).toMatchObject({ rust: true, deps: true, agent: true });
  });

  it("flags plugin_fuzz for anything the plugin-runner fuzz crate builds from (#4257)", () => {
    const fuzz = ["rust", "agent", "rustdoc", "plugin_fuzz"];
    expect(on(classify(["crates/plugin-runner/src/ipc/messages.rs"]))).toEqual(fuzz);
    expect(on(classify(["crates/plugin-runner/fuzz/src/lib.rs"]))).toEqual(fuzz);
    expect(on(classify(["crates/plugin-runner/fuzz/fuzz_targets/host_decode.rs"]))).toEqual(fuzz);
    expect(classify(["crates/plugin-runner/Cargo.toml"])).toMatchObject({
      deps: true,
      plugin_fuzz: true,
    });
    expect(on(classify(["crates/plugin-api/src/lib.rs"]))).toEqual(fuzz);
    // win-security also feeds the RDP sidecar through core (#4357).
    expect(on(classify(["crates/win-security/src/windows.rs"]))).toEqual([
      "rust",
      "sidecar",
      "agent",
      "rustdoc",
      "plugin_fuzz",
    ]);
    expect(on(classify(["rust-toolchain.toml"]))).toEqual([
      "rust",
      "sidecar",
      "agent",
      "rustdoc",
      "plugin_fuzz",
    ]);
    expect(on(classify([".cargo/config.toml"]))).toEqual(fuzz);
    expect(classify(["Cargo.toml"])).toMatchObject({ rust: true, plugin_fuzz: true });
  });

  it("does not flag plugin_fuzz for Rust the fuzz crate does not build from", () => {
    expect(classify(["crates/core/src/lib.rs"]).plugin_fuzz).toBe(false);
    expect(classify(["crates/agent/src/main.rs"]).plugin_fuzz).toBe(false);
    expect(classify(["app/src-tauri/src/lib.rs"]).plugin_fuzz).toBe(false);
    expect(classify(["crates/core/Cargo.toml"]).plugin_fuzz).toBe(false);
    // The fuzz crate keeps its own lockfile; the workspace one does not feed it.
    expect(classify(["Cargo.lock"]).plugin_fuzz).toBe(false);
    expect(classify(["app/src/main.tsx"]).plugin_fuzz).toBe(false);
  });

  it("narrows a comment-only plugin-runner change off the fuzz check", () => {
    const path = "crates/plugin-runner/src/ipc/messages.rs";
    expect(on(classify([path], { commentOnly: new Set([path]) }))).toEqual(["rustdoc"]);
  });

  it("does not flag agent for Rust the agent does not build from", () => {
    expect(classify(["app/src-tauri/src/lib.rs"]).agent).toBe(false);
    expect(classify(["examples/plugin/src/lib.rs"]).agent).toBe(false);
    expect(classify(["crates/core/Cargo.toml"]).agent).toBe(true);
  });

  it("runs the Rust and agent test legs when the Rust test driver changes", () => {
    expect(on(classify(["scripts/internal/ci-rust-tests.sh"]))).toEqual([
      "rust",
      "frontend",
      "scripts",
      "agent",
      "rustdoc",
    ]);
  });

  it("runs the frontend suite for Tauri config changes — the CSP guard is vitest (#3627)", () => {
    for (const conf of ["app/src-tauri/tauri.conf.json", "app/src-tauri/tauri.windows.conf.json"]) {
      expect(on(classify([conf]))).toEqual(["rust", "frontend", "rustdoc"]);
    }
  });

  it("runs the frontend suite for capability changes — the capability guard is vitest (#3115)", () => {
    expect(on(classify(["app/src-tauri/capabilities/default.json"]))).toEqual([
      "rust",
      "frontend",
      "rustdoc",
    ]);
  });

  it("runs the script smoke (real ConPTY fetch) when the ConPTY pins change (#4121)", () => {
    expect(classify(["app/src-tauri/packaging/windows/conpty.env"])).toMatchObject({
      rust: true,
      scripts: true,
    });
  });

  it("flags lockfile and manifest changes as deps", () => {
    expect(classify(["Cargo.lock"])).toMatchObject({ rust: true, deps: true });
    expect(classify(["crates/core/Cargo.toml"])).toMatchObject({ rust: true, deps: true });
    expect(classify(["pnpm-lock.yaml"])).toMatchObject({ frontend: true, deps: true });
  });

  it("keeps the sidecar lockfile to the sidecar job", () => {
    expect(
      on(classify(["crates/rdp-sidecar/Cargo.lock", "crates/rdp-sidecar/src/main.rs"]))
    ).toEqual(["sidecar"]);
  });

  // #4357: rdp-sidecar depends on termihub-core by path, core pulls
  // win-security by path and inherits versions from the root Cargo.toml, so a
  // change there alters the shipped sidecar graph and must run its cargo-deny gate.
  it("runs the sidecar job for what the sidecar compiles from outside crates/rdp-sidecar/", () => {
    expect(classify(["crates/core/src/lib.rs"]).sidecar).toBe(true);
    expect(classify(["crates/core/Cargo.toml"])).toMatchObject({ sidecar: true, deps: true });
    expect(classify(["crates/win-security/src/lib.rs"]).sidecar).toBe(true);
    expect(classify(["Cargo.toml"])).toMatchObject({ rust: true, sidecar: true });
    expect(classify(["rust-toolchain.toml"]).sidecar).toBe(true);
  });

  it("does not run the sidecar job for Rust the sidecar does not build from", () => {
    // The sidecar resolves against its own lockfile, not the workspace one.
    expect(classify(["Cargo.lock"]).sidecar).toBe(false);
    expect(classify(["crates/agent/src/main.rs"]).sidecar).toBe(false);
    expect(classify(["app/src-tauri/src/lib.rs"]).sidecar).toBe(false);
    expect(classify(["crates/plugin-runner/src/lib.rs"]).sidecar).toBe(false);
    expect(classify(["app/src/main.tsx"]).sidecar).toBe(false);
  });

  it("narrows a comment-only core change off the sidecar job", () => {
    const path = "crates/core/src/lib.rs";
    expect(on(classify([path], { commentOnly: new Set([path]) }))).toEqual(["rustdoc"]);
  });

  it("maps ts-rs generated types to both rust and frontend", () => {
    expect(classify(["app/src/types/generated/Foo.ts"])).toMatchObject({
      rust: true,
      frontend: true,
    });
  });

  it("routes scripts by kind", () => {
    expect(on(classify(["scripts/dev.sh"]))).toEqual(["frontend", "scripts"]);
    expect(on(classify(["scripts/hooks/pre-push"]))).toEqual(["frontend", "scripts"]);
    expect(on(classify(["scripts/internal/parse-issue-refs.mjs"]))).toEqual(["frontend"]);
    expect(on(classify(["scripts/internal/ci-changes.mjs"]))).toEqual(["frontend"]);
    expect(on(classify(["scripts/internal/check-testid-drift.py"]))).toEqual([
      "frontend",
      "harness",
    ]);
    expect(classify(["scripts/package-plugin.sh"])).toMatchObject({ rust: true, scripts: true });
  });

  // #3942: the scripts/internal vitest suite (run by the `frontend` area) reads
  // files across scripts/**, e.g. regen-testid-catalog.test.mjs pins the hook's
  // trigger list to scripts/internal/build-testid-catalog.py. #3935 changed only that .py,
  // skipped vitest, and turned develop red after merge.
  it("runs the scripts/internal vitest suite for a PR touching only a pinned Python script", () => {
    const flags = classify(["scripts/internal/build-testid-catalog.py"]);
    expect(flags).toMatchObject({ frontend: true, harness: true });
    // The vitest suite runs in the Frontend Tests jobs (gated on `frontend`),
    // not in a Run Tests leg (#5465).
    expect(testMatrix(flags, true)).toEqual([]);
  });

  it("runs the scripts/internal vitest suite for every file under scripts/", () => {
    for (const path of [
      "scripts/internal/build-testid-catalog.py",
      "scripts/internal/coverage-baseline.json",
      "scripts/internal/release-marker-allowlist.json",
      "scripts/README.md",
      "scripts/package-plugin.sh",
      "scripts/pnpm-audit-prod-gate.sh",
      "scripts/internal/ci-rust-tests.sh",
      "scripts/hooks/pre-push",
    ]) {
      expect(classify([path]).frontend, path).toBe(true);
    }
  });

  it("adds scripts for any shell script, wherever it lives", () => {
    expect(classify(["crates/agent/docker/entrypoint.sh"])).toMatchObject({
      rust: true,
      scripts: true,
    });
    expect(on(classify(["tests/docker/ssh/setup.sh"]))).toEqual(["scripts", "harness"]);
  });

  it("maps the Python harness to harness", () => {
    expect(on(classify(["tests/system/tests/test_x.py"]))).toEqual(["harness"]);
  });

  it("runs the harness contract test when the in-app test bridge changes", () => {
    expect(on(classify(["app/src/testbridge/protocol.ts"]))).toEqual(["frontend", "harness"]);
  });

  it("runs the machinery suite for files its isolation tests read (#4358)", () => {
    // test_dev_local.py parses the compose files and the shell resolver; a PR
    // touching only these used to skip the machinery job and merge untested.
    expect(on(classify(["tests/docker/docker-compose.yml"]))).toEqual(["scripts", "harness"]);
    expect(on(classify(["scripts/internal/dev-local-env.sh"]))).toEqual([
      "frontend",
      "scripts",
      "harness",
    ]);
    for (const fixture of ["sh", "ps1"]) {
      expect(classify([`scripts/internal/native-sshd-fixture.${fixture}`])).toMatchObject({
        harness: true,
        scripts: true,
      });
    }
    expect(classify(["scripts/test.sh"])).toMatchObject({ harness: true });
    expect(classify(["scripts/test-system-py.sh"])).toMatchObject({ harness: true });
    expect(classify(["scripts/internal/build-system-test-agent.sh"])).toMatchObject({
      harness: true,
    });
    // Unrelated scripts and examples stay off the harness lane.
    expect(classify(["scripts/dev.sh"]).harness).toBe(false);
    expect(classify(["examples/plugins/clock-widget/src/lib.rs"]).harness).toBe(false);
  });

  it("fails open on CI plumbing", () => {
    expect(classify([".github/workflows/code-quality.yml"])).toEqual(allAreas());
    expect(classify([".github/actions/setup-pnpm/action.yml"])).toEqual(allAreas());
  });

  it("runs actionlint only when CI plumbing changes (#3327)", () => {
    expect(classify([".github/workflows/agent.yml"]).workflows).toBe(true);
    expect(classify(["app/src/main.tsx", "crates/core/src/lib.rs", "docs/a.md"]).workflows).toBe(
      false
    );
    expect(classify(["scripts/dev.sh"]).workflows).toBe(false);
  });

  it("fails open on an unrecognised path", () => {
    expect(classify(["brand-new-dir/thing.bin"])).toEqual(allAreas());
    expect(classify(["docs/a.md", ".gitattributes"])).toEqual(allAreas());
  });

  it("ignores blank lines and normalises backslashes", () => {
    expect(on(classify(["", "  ", "app\\src\\main.tsx"]))).toEqual(["frontend"]);
  });
});

describe("agent.yml path filter (#4358)", () => {
  // No YAML parser is a direct dependency, so read the `push` `paths:` list
  // line-wise (the workflow is post-merge only since #5461; no pull_request): `  <event>:` at indent 2, then `    paths:`, then `      - '…'`
  // items (comments skipped) until the first other line.
  const text = readFileSync(path.join(REPO_ROOT, ".github/workflows/agent.yml"), "utf8");
  const pathsOf = (event) => {
    const lines = text.split("\n");
    let at = lines.indexOf(`  ${event}:`);
    if (at < 0) throw new Error(`agent.yml has no ${event} trigger`);
    while (at < lines.length && !/^ {4}paths:\s*$/.test(lines[at])) at += 1;
    const found = [];
    for (at += 1; at < lines.length; at += 1) {
      if (/^\s*#/.test(lines[at])) continue;
      const item = /^ {6}- '([^']+)'\s*$/.exec(lines[at]);
      if (!item) break;
      found.push(item[1]);
    }
    if (found.length === 0) throw new Error(`agent.yml ${event} has no paths filter`);
    return found;
  };
  const triggers = { push: { paths: pathsOf("push") } };
  const toolchain = ["rust-toolchain*", ".github/rust-version", ".github/actions/setup-rust/**"];

  it("has no pull_request trigger (post-merge only, #5461)", () => {
    expect(text.split("\n")).not.toContain("  pull_request:");
  });

  it("push paths cover every agent input", () => {
    const paths = triggers.push.paths;
    for (const root of AGENT_ROOTS) expect(paths).toContain(`${root}**`);
    for (const file of AGENT_FILES) expect(paths).toContain(file);
    for (const entry of toolchain) expect(paths).toContain(entry);
  });

  it("classifies every agent.yml path pattern as an agent input", () => {
    // The converse direction: nothing in the filter that the job gate would
    // then skip, except the workflow's own plumbing and scripts it runs.
    const own = /^(\.github\/|scripts\/|tests\/release-crash-probe\/)/;
    for (const pattern of triggers.push.paths) {
      if (own.test(pattern)) continue;
      const sample = pattern.replace(/\*\*$/, "x.rs").replace(/\*$/, ".toml");
      expect(classify([sample]).agent, pattern).toBe(true);
    }
  });
});

describe("live lane path filters (#4618)", () => {
  // Per-platform live lanes (Windows SSH host, WSL) run post-merge (#5461) only
  // on develop pushes whose files match a hand-written `push.paths` list, not
  // ci-changes.mjs. A source file the suite exercises but the list omits means
  // a merge changing it skips the lane (#4609 changed crates/core/src/backends/ssh/remote_shell.rs and
  // the Windows SSH host lane never ran). Each lane declares here the sources
  // its suite exercises; the workflow must list every one of them verbatim.
  // When a suite starts exercising a new area, add it here and to the
  // workflow.
  const LANES = {
    "windows-ssh-host.yml": [
      // Desktop -> Windows host (windows_ssh_host_tests.rs).
      "app/src-tauri/src/terminal/agent_deploy.rs",
      "app/src-tauri/src/terminal/agent_install.rs",
      "app/src-tauri/src/terminal/agent_setup.rs",
      "app/src-tauri/src/terminal/agent_setup_outcome.rs",
      "app/src-tauri/src/terminal/agent_setup_windows.rs",
      "app/src-tauri/src/terminal/agent_binary.rs",
      "app/src-tauri/src/terminal/backend.rs",
      "app/src-tauri/src/terminal/jsonrpc.rs",
      "app/src-tauri/src/terminal/agent_manager/**",
      "app/src-tauri/src/utils/remote_exec.rs",
      "app/src-tauri/src/utils/ssh_auth.rs",
      // The core SSH backend, incl. the shell-integration setup (#4143) and
      // the initial-command / OSC 7 setup it takes from session/shell.rs.
      "crates/core/src/backends/ssh/**",
      "crates/core/src/session/shell.rs",
      // Windows agent -> targets (native_sshd_agent_backends.rs).
      "crates/core/src/backends/docker/list.rs",
      "crates/core/src/backends/docker/runtime.rs",
      "crates/agent/src/daemon/**",
      "crates/agent/src/session/**",
      "crates/agent/tests/native_sshd_agent_backends.rs",
      "crates/agent/tests/common/**",
      // The Git Bash DefaultShell leg (#5015).
      "crates/core/tests/ssh_native.rs",
      "crates/core/tests/resize_input_repro.rs",
      "crates/core/tests/common/**",
      // The recipe and fixture.
      "scripts/internal/run-windows-ssh-host-suite.sh",
      "scripts/internal/native-sshd-fixture.*",
      ".github/workflows/windows-ssh-host.yml",
    ],
    "wsl-live.yml": [
      "crates/core/src/backends/wsl.rs",
      "crates/core/src/backends/wsl_*.rs",
      "crates/core/src/backends/conpty_cursor.rs",
      "crates/core/src/session/shell.rs",
      "crates/core/src/files/browser.rs",
      "crates/core/src/files/copy.rs",
      "crates/core/src/files/local.rs",
      "crates/core/src/files/ranged.rs",
      "crates/core/src/files/utils.rs",
      "crates/core/src/files/transfer/attempt.rs",
      "crates/core/src/files/transfer/local.rs",
      "crates/core/src/files/transfer/local_folder.rs",
      "crates/core/src/files/transfer/mod.rs",
      "crates/core/src/files/transfer/progress.rs",
      "crates/core/src/files/transfer/registry.rs",
      "crates/core/src/files/transfer/retry.rs",
      "crates/core/src/files/transfer/scheduler.rs",
      "crates/core/src/files/transfer/state.rs",
      // The desktop spawn path the wsl-spawn-grades job drives (#4962).
      "app/src-tauri/src/commands/spawn.rs",
      "app/src-tauri/src/spawn/**",
      "app/src/components/Spawn/**",
      "tests/system/tests/test_external_spawn.py",
      // The WSL default shell the same job grades (#8874).
      "app/src-tauri/src/utils/shell_detect.rs",
      "app/src/utils/defaultShellConfig.ts",
      "app/src/utils/localShellChoices.ts",
      "tests/system/tests/test_shell_picker.py",
      // The WSL shell User setting the same job grades (#9528).
      "app/src/components/Terminal/shellStartFailure.ts",
      "app/src/utils/connectionErrorHints.ts",
      "tests/system/tests/test_wsl_docker_shell_user.py",
      // The WSL install itself (#5317).
      ".github/actions/setup-wsl-debian/**",
      "scripts/internal/fetch-wsl-distro.sh",
      ".github/workflows/wsl-live.yml",
    ],
  };

  // Read `push:` -> `paths:` line-wise (no YAML parser dependency),
  // accepting single- or double-quoted items and skipping comment lines.
  const pushPaths = (workflow) => {
    const lines = readFileSync(path.join(REPO_ROOT, ".github/workflows", workflow), "utf8").split(
      "\n"
    );
    if (lines.includes("  pull_request:")) {
      throw new Error(`${workflow} must not run on pull_request (#5461)`);
    }
    let at = lines.indexOf("  push:");
    if (at < 0) throw new Error(`${workflow} has no push trigger`);
    for (at += 1; at < lines.length && !/^ {4}paths:\s*$/.test(lines[at]); at += 1) {
      if (/^ {0,2}\S/.test(lines[at])) throw new Error(`${workflow} push has no paths`);
    }
    const found = [];
    for (at += 1; at < lines.length; at += 1) {
      if (/^\s*#/.test(lines[at])) continue;
      const item = /^ {6}- (["'])([^"']+)\1\s*$/.exec(lines[at]);
      if (!item) break;
      found.push(item[2]);
    }
    return found;
  };

  // Minimal glob -> RegExp for the patterns these filters use: `**` spans
  // directories, `*` stays within one path segment.
  const globRegExp = (glob) =>
    new RegExp(
      "^" +
        glob
          .split("**")
          .map((part) =>
            part
              .split("*")
              .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
              .join("[^/]*")
          )
          .join(".*") +
        "$"
    );
  const tracked = execFileSync("git", ["ls-files"], { cwd: REPO_ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

  describe.each(Object.entries(LANES))("%s", (workflow, required) => {
    const paths = pushPaths(workflow);

    it("lists every source area its suite exercises", () => {
      const missing = required.filter((glob) => !paths.includes(glob));
      expect(missing, `add these to ${workflow} push.paths`).toEqual([]);
    });

    it("lists no path that matches nothing (a renamed or deleted file)", () => {
      const stale = paths.filter((glob) => !tracked.some((f) => globRegExp(glob).test(f)));
      expect(stale, `${workflow} push.paths entries matching no file`).toEqual([]);
    });
  });

  it("matches globs the way the path filters do", () => {
    expect(
      globRegExp("crates/core/src/backends/ssh/**").test("crates/core/src/backends/ssh/a/b.rs")
    ).toBe(true);
    expect(
      globRegExp("crates/core/src/backends/wsl_*.rs").test("crates/core/src/backends/wsl_exec.rs")
    ).toBe(true);
    expect(
      globRegExp("crates/core/src/backends/wsl_*.rs").test("crates/core/src/backends/wsl/x.rs")
    ).toBe(false);
    expect(
      globRegExp("crates/core/src/files/local.rs").test("crates/core/src/files/localXrs")
    ).toBe(false);
  });
});

describe("comment-only Rust changes (#3903)", () => {
  const commentOnly = new Set(["crates/core/src/backends/ssh/unattended.rs"]);

  it("narrows a comment-only Rust PR to fmt + rustdoc", () => {
    const flags = classify(["crates/core/src/backends/ssh/unattended.rs"], { commentOnly });
    expect(on(flags)).toEqual(["rustdoc"]);
    expect(testMatrix(flags, true)).toEqual([]);
  });

  it("keeps the full Rust lane when any other Rust file has code changes", () => {
    const flags = classify(
      ["crates/core/src/backends/ssh/unattended.rs", "crates/agent/src/main.rs"],
      {
        commentOnly,
      }
    );
    expect(on(flags)).toEqual(["rust", "agent", "rustdoc"]);
  });

  it("combines with other areas as before", () => {
    const flags = classify(["crates/core/src/backends/ssh/unattended.rs", "docs/a.md"], {
      commentOnly,
    });
    expect(on(flags)).toEqual(["markdown", "rustdoc"]);
  });

  it("sets rustdoc for every Rust change, and all areas stay on for CI plumbing", () => {
    expect(classify(["app/src-tauri/src/lib.rs"]).rustdoc).toBe(true);
    expect(classify(["app/src/main.tsx"]).rustdoc).toBe(false);
    expect(allAreas().rustdoc).toBe(true);
  });

  it("only narrows workspace .rs sources", () => {
    expect(isNarrowableRustSource("crates/core/src/lib.rs")).toBe(true);
    expect(isNarrowableRustSource("crates/rdp-sidecar/src/main.rs")).toBe(false);
    expect(isNarrowableRustSource("Cargo.toml")).toBe(false);
    expect(isNarrowableRustSource(".github/x.rs")).toBe(false);
    // A comment-only claim for a non-narrowable path is ignored.
    const flags = classify(["crates/rdp-sidecar/src/main.rs"], {
      commentOnly: new Set(["crates/rdp-sidecar/src/main.rs"]),
    });
    expect(on(flags)).toEqual(["sidecar"]);
  });

  it("findCommentOnlyRust reads each file's diff and fails open on git errors", () => {
    const sources = {
      "B:crates/core/src/a.rs": "/// old\nfn a() {}\n",
      "H:crates/core/src/a.rs": "/// new\nfn a() {}\n",
      "B:crates/core/src/b.rs": "fn b() { 1 }\n",
      "H:crates/core/src/b.rs": "fn b() { 2 }\n",
    };
    const git = (args) => {
      if (args[0] === "diff") return "--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y\n";
      const source = sources[args[1]];
      if (source === undefined) throw new Error("fatal: path does not exist");
      return source;
    };
    const found = findCommentOnlyRust(
      [
        "crates/core/src/a.rs",
        "crates/core/src/b.rs",
        "crates/core/src/new.rs",
        "app/src/main.tsx",
      ],
      "B",
      "H",
      git
    );
    expect([...found]).toEqual(["crates/core/src/a.rs"]);
  });
});

describe("testMatrix", () => {
  const linux = (shard) => ({
    os: "ubuntu-latest",
    shard,
    shards: LINUX_TEST_SHARDS,
    label: `ubuntu-latest, ${shard}/${LINUX_TEST_SHARDS}`,
  });
  const linuxShards = () => Array.from({ length: LINUX_TEST_SHARDS }, (_, i) => linux(i + 1));

  it("is every Linux shard plus Windows and macOS post-merge", () => {
    expect(testMatrix(classify(["docs/a.md"]), false)).toEqual([
      ...linuxShards(),
      { os: "windows-latest", shard: 1, shards: 1, label: "windows-latest" },
      { os: "macos-latest", shard: 1, shards: 1, label: "macos-latest" },
    ]);
  });

  it("runs only the Linux shards for Rust PRs, never Windows or macOS (#5465)", () => {
    expect(testMatrix(classify(["crates/core/src/lib.rs"]), true)).toEqual(linuxShards());
  });

  it("numbers the Linux shards 1..N exactly once, so every partition runs", () => {
    expect(LINUX_TEST_SHARDS).toBeGreaterThanOrEqual(1);
    const shards = testMatrix(classify(["crates/core/src/lib.rs"]), true).map((leg) => leg.shard);
    expect(shards).toEqual(Array.from({ length: LINUX_TEST_SHARDS }, (_, i) => i + 1));
  });

  it("has no Run Tests leg for frontend-only PRs (Frontend Tests runs vitest)", () => {
    expect(testMatrix(classify(["app/src/main.tsx"]), true)).toEqual([]);
  });

  it("is empty for docs-only PRs", () => {
    expect(testMatrix(classify(["docs/a.md"]), true)).toEqual([]);
  });
});

// code-quality.yml holds two copies of shard counts the scripts cannot read at
// run time: the Run Tests fail-open fallback matrix and the Frontend Tests
// shard list. Drift would silently drop a shard (#5465).
describe("code-quality.yml shard drift", () => {
  const text = readFileSync(path.join(REPO_ROOT, ".github/workflows/code-quality.yml"), "utf8");

  it("falls back to exactly the post-merge Run Tests matrix", () => {
    const m = text.match(
      /include: \$\{\{ fromJSON\(needs\.changes\.outputs\.test_matrix \|\| '([^']+)'\) \}\}/
    );
    expect(m, "Run Tests matrix fallback not found").not.toBeNull();
    expect(JSON.parse(m[1])).toEqual(testMatrix(allAreas(), false));
  });

  /** The text of the top-level job `id`, cut at the next top-level job. */
  const jobText = (id) => {
    const start = text.indexOf(`\n  ${id}:\n`);
    expect(start, `job ${id}`).toBeGreaterThan(-1);
    const rest = text.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9_-]*:\n/);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };

  it("merges exactly as many vitest blobs as there are Frontend Tests shards", () => {
    // Read each value from its own job: other jobs (visual-checks) have shard matrices too.
    const shards = jobText("frontend-tests").match(/^ {8}shard: \[([0-9, ]+)\]$/m);
    expect(shards, "Frontend Tests shard list not found").not.toBeNull();
    const list = shards[1].split(",").map((n) => Number(n.trim()));
    expect(list).toEqual(Array.from({ length: list.length }, (_, i) => i + 1));
    const expected = jobText("frontend-coverage").match(/^ {6}FRONTEND_TEST_SHARDS: '([0-9]+)'$/m);
    expect(expected, "FRONTEND_TEST_SHARDS not found").not.toBeNull();
    expect(Number(expected[1])).toBe(list.length);
  });
});

// rust-cache-warm.yml saves the Linux key the Run Tests shards restore
// (#5469). rust-cache keys on `v0-rust-<key>[-<job id>]-<OS>-<arch>-<env>-<lock>`,
// where <env> hashes the rustc versions and every CARGO/CC/CFLAGS/CXX/CMAKE/RUST
// env var present at the cache step. Pin every input of that key on both sides.
describe("rust-cache-warm.yml saves the key Run Tests restores", () => {
  const read = (file) => readFileSync(path.join(REPO_ROOT, ".github/workflows", file), "utf8");
  const quality = read("code-quality.yml");
  const warm = read("rust-cache-warm.yml");
  const KEY_ENV = /^\s*(CARGO|CC|CFLAGS|CXX|CMAKE|RUST)\w*:/m;

  /** The `steps:` of the job `id`, cut at the next top-level job. */
  const jobText = (text, id) => {
    const start = text.indexOf(`\n  ${id}:\n`);
    expect(start, `job ${id}`).toBeGreaterThan(-1);
    const rest = text.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9_-]*:\n/);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };
  /** The step names before the rust-cache step, and that step's `with:` lines. */
  const cacheStep = (job) => {
    const at = job.indexOf("uses: Swatinem/rust-cache@");
    expect(at, "rust-cache step").toBeGreaterThan(-1);
    const names = [...job.slice(0, at).matchAll(/^ {6}- name: (.+)$/gm)].map((m) => m[1]);
    const uses = job.slice(at).split("\n")[0];
    const withBlock = job.slice(at).split(/\n {6}- /)[0];
    return { names: names.slice(0, -1), uses, withBlock };
  };

  const tests = cacheStep(jobText(quality, "tests"));
  const warmJob = jobText(warm, "warm-linux");
  const warmCache = cacheStep(warmJob);

  it("uses the same rust-cache pin and an explicit, job-id-free key", () => {
    expect(warmCache.uses).toBe(tests.uses);
    for (const side of [tests, warmCache]) {
      expect(side.withBlock).toMatch(/^ {10}key: tests$/m);
      expect(side.withBlock).toMatch(/^ {10}add-job-id-key: 'false'$/m);
      expect(side.withBlock).not.toMatch(/prefix-key|shared-key|env-vars|workspaces:/);
    }
  });

  it("sets up nothing before the cache step that could change the env hash", () => {
    expect(warmCache.names).toEqual(["Checkout code", "Setup Rust"]);
    // The Run Tests steps before its cache step: the Node steps run only on the
    // Windows/macOS legs, so the Linux shard sees checkout + Setup Rust too.
    expect(tests.names).toEqual(["Checkout code", "Setup Rust", "Setup pnpm", "Setup Node.js"]);
    expect(jobText(quality, "tests")).toMatch(
      /- name: Setup Rust\n {8}if: [^\n]*\n {8}uses: \.\/\.github\/actions\/setup-rust\n/
    );
    expect(warmJob).toMatch(/- name: Setup Rust\n {8}uses: \.\/\.github\/actions\/setup-rust\n/);
  });

  it("sets no key-relevant env var at workflow or job level", () => {
    for (const text of [quality, warm]) {
      for (const block of text.matchAll(/^( {0}| {4})env:\n((?:\1 {2}.*\n)+)/gm)) {
        expect(block[2]).not.toMatch(KEY_ENV);
      }
    }
  });

  it("builds the targets ci-rust-tests.sh compiles", () => {
    const script = readFileSync(path.join(REPO_ROOT, "scripts/internal/ci-rust-tests.sh"), "utf8");
    expect(script).toContain("targets=(--all-features --lib --bins --tests)");
    expect(warmJob).toContain(
      "cargo test --workspace --all-features --lib --bins --tests --no-run"
    );
  });
});

describe("formatOutputs", () => {
  it("emits one key=value line per area plus the matrix", () => {
    const out = formatOutputs(classify(["app/src/main.tsx"]), true);
    expect(out).toContain("frontend=true\n");
    expect(out).toContain("rust=false\n");
    expect(out).toContain("agent=false\n");
    expect(out).toContain("workflows=false\n");
    expect(out).toContain("test_matrix=[]\n");
  });

  it("reports tests=true by default and keeps the matrix", () => {
    const out = formatOutputs(classify(["crates/core/src/lib.rs"]), true);
    expect(out).toContain("tests=true\n");
    expect(out).toContain(
      `test_matrix=${JSON.stringify(testMatrix(classify(["crates/core/src/lib.rs"]), true))}\n`
    );
  });

  it("under [skip-tests] reports tests=false and an empty matrix, areas unchanged", () => {
    const out = formatOutputs(classify(["crates/core/src/lib.rs"]), true, { skipTests: true });
    expect(out).toContain("tests=false\n");
    expect(out).toContain("test_matrix=[]\n");
    // Quality/lint/rustdoc jobs still see their areas.
    expect(out).toContain("rust=true\n");
    expect(out).toContain("rustdoc=true\n");
  });
});

describe("[skip-tests] tag (#3915)", () => {
  // A fake git that answers `log -1 --format=%B <sha> --` from a sha->message map.
  const fakeGit = (messages) => (args) => {
    expect(args.slice(0, 3)).toEqual(["log", "-1", "--format=%B"]);
    const sha = args[3];
    if (!(sha in messages)) throw new Error(`unknown revision ${sha}`);
    return messages[sha];
  };
  const HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const OLDER = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  it("matches the exact tag anywhere in the message", () => {
    expect(hasSkipTestsTag("docs: fix typo [skip-tests]")).toBe(true);
    expect(hasSkipTestsTag("style: reflow\n\n[skip-tests]\n")).toBe(true);
    expect(hasSkipTestsTag("docs: fix typo")).toBe(false);
    expect(hasSkipTestsTag("docs: [skip tests] [skip-test]")).toBe(false);
    expect(hasSkipTestsTag(undefined)).toBe(false);
    expect(SKIP_TESTS_TAG).toBe("[skip-tests]");
  });

  it("skips when the PR head commit carries the tag", () => {
    const git = fakeGit({ [HEAD]: "docs: reword comment [skip-tests]\n", [OLDER]: "feat: x\n" });
    expect(skipTestsRequested({ eventName: "pull_request", headSha: HEAD, git })).toBe(true);
  });

  it("does not skip when only an older commit carries the tag", () => {
    const git = fakeGit({ [HEAD]: "fix: real change\n", [OLDER]: "docs: typo [skip-tests]\n" });
    expect(skipTestsRequested({ eventName: "pull_request", headSha: HEAD, git })).toBe(false);
  });

  it("ignores the tag on push, schedule and dispatch events", () => {
    const git = fakeGit({ [HEAD]: "docs: typo [skip-tests]\n" });
    for (const eventName of ["push", "schedule", "workflow_dispatch", "workflow_call", undefined]) {
      expect(skipTestsRequested({ eventName, headSha: HEAD, git })).toBe(false);
    }
  });

  it("fails open (runs tests) without a head sha, on an unsafe rev, or on a git error", () => {
    const git = fakeGit({ [HEAD]: "docs: typo [skip-tests]\n" });
    expect(skipTestsRequested({ eventName: "pull_request", headSha: "", git })).toBe(false);
    expect(skipTestsRequested({ eventName: "pull_request", headSha: "--output=x", git })).toBe(
      false
    );
    expect(skipTestsRequested({ eventName: "pull_request", headSha: OLDER, git })).toBe(false);
  });

  it("is ignored when the PR changes CI itself (.github or detection/gate scripts)", () => {
    const git = fakeGit({ [HEAD]: "style: reflow [skip-tests]\n" });
    const blocking = [
      ".github/workflows/code-quality.yml",
      ".github/actions/detect-changes/action.yml",
      "scripts/internal/ci-changes.mjs",
      "scripts/internal/ci-changes.test.mjs",
      "scripts/internal/rust-comment-diff.mjs",
      "scripts/internal/rust-comment-diff.test.mjs",
      "scripts/internal/ci-rust-tests.sh",
      "scripts/internal/pr-gate.mjs",
      "scripts/internal/pr-gate.test.mjs",
    ];
    for (const path of blocking) {
      const paths = ["crates/core/src/lib.rs", path];
      expect(skipTestsBlockers(paths)).toEqual([path]);
      expect(resolveSkipTests({ eventName: "pull_request", headSha: HEAD, paths, git })).toEqual({
        skip: false,
        requested: true,
        blockedBy: [path],
      });
    }
    // Other scripts/internal helpers and ordinary code do not block it.
    const paths = ["crates/core/src/lib.rs", "scripts/internal/bundle-size.mjs", "docs/a.md"];
    expect(skipTestsBlockers(paths)).toEqual([]);
    expect(resolveSkipTests({ eventName: "pull_request", headSha: HEAD, paths, git }).skip).toBe(
      true
    );
    expect(skipTestsIgnoredNote([".github/x.yml"])).toBe(
      "[skip-tests] ignored: this PR changes CI (.github/x.yml); running every lane"
    );
  });

  it("names the sha in the job-summary note", () => {
    expect(skipTestsNote(HEAD)).toBe(`tests skipped by [skip-tests] on ${HEAD}`);
  });

  // End to end against a real git repo shaped like a pull_request checkout: HEAD
  // is the synthetic merge commit, HEAD^1 the base tip, HEAD^2 the PR head.
  describe("CLI against a simulated PR merge commit", () => {
    const git = (cwd, ...args) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@example.com",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@example.com",
        },
      }).trim();

    /** Build base -> PR commits (messages in order) -> merge commit; returns the dir. */
    const makePr = (messages) => {
      const dir = mkdtempSync(path.join(tmpdir(), "ci-changes-skip-"));
      git(dir, "init", "-q", "-b", "develop");
      git(dir, "config", "commit.gpgsign", "false");
      writeFileSync(path.join(dir, "base.txt"), "base\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "--no-verify", "-m", "chore: base");
      git(dir, "checkout", "-q", "-b", "pr");
      messages.forEach((message, i) => {
        writeFileSync(path.join(dir, `f${i}.rs`), `// ${i}\n`);
        git(dir, "add", ".");
        git(dir, "commit", "-q", "--no-verify", "-m", message);
      });
      git(dir, "checkout", "-q", "develop");
      writeFileSync(path.join(dir, "develop.txt"), "moved on\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "--no-verify", "-m", "chore: develop advanced");
      // Even a tagged merge-commit message must not count: only the PR head does.
      git(dir, "merge", "-q", "--no-ff", "--no-verify", "-m", "Merge pr [skip-tests]", "pr");
      return dir;
    };

    const run = (dir, args) => {
      const summary = path.join(dir, "summary.md");
      writeFileSync(summary, "");
      const res = spawnSync(process.execPath, [SCRIPT, ...args], {
        cwd: dir,
        input: "crates/core/src/lib.rs\n",
        encoding: "utf8",
        env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
      });
      expect(res.status).toBe(0);
      return { out: res.stdout, summary: readFileSync(summary, "utf8"), stderr: res.stderr };
    };

    it("skips when the PR head (HEAD^2 / head.sha) is tagged, and says so", () => {
      const dir = makePr(["feat: real change", "docs: reword comment [skip-tests]"]);
      try {
        const headSha = git(dir, "rev-parse", "HEAD^2");
        for (const rev of [headSha, "HEAD^2"]) {
          const { out, summary } = run(dir, ["--event", "pull_request", "--head-sha", rev]);
          expect(out).toContain("tests=false\n");
          expect(out).toContain("test_matrix=[]\n");
          expect(out).toContain("rust=true\n");
          expect(summary).toContain(`tests skipped by [skip-tests] on ${rev}`);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("runs everything when only an older PR commit is tagged", () => {
      const dir = makePr(["docs: reword comment [skip-tests]", "fix: real change"]);
      try {
        const headSha = git(dir, "rev-parse", "HEAD^2");
        const { out, summary } = run(dir, ["--event", "pull_request", "--head-sha", headSha]);
        expect(out).toContain("tests=true\n");
        expect(out).toContain(
          `test_matrix=${JSON.stringify(testMatrix(classify(["crates/core/src/lib.rs"]), true))}\n`
        );
        expect(summary).toBe("");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("ignores the tag, with a notice, when the PR changes CI", () => {
      const dir = makePr(["style: reflow [skip-tests]"]);
      try {
        const summary = path.join(dir, "summary.md");
        writeFileSync(summary, "");
        const res = spawnSync(
          process.execPath,
          [SCRIPT, "--event", "pull_request", "--head-sha", "HEAD^2"],
          {
            cwd: dir,
            input: "crates/core/src/lib.rs\n.github/workflows/build.yml\n",
            encoding: "utf8",
            env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
          }
        );
        expect(res.status).toBe(0);
        expect(res.stdout).toContain("tests=true\n");
        expect(res.stderr).toContain("[skip-tests] ignored: this PR changes CI");
        expect(readFileSync(summary, "utf8")).toContain("[skip-tests] ignored");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("ignores the tag on a push event and never reads the merge commit", () => {
      const dir = makePr(["docs: reword comment [skip-tests]"]);
      try {
        const headSha = git(dir, "rev-parse", "HEAD^2");
        expect(run(dir, ["--event", "push", "--head-sha", headSha]).out).toContain("tests=true\n");
        // HEAD is the merge commit; its own "[skip-tests]" is irrelevant — the
        // action always passes the PR head, and --all (non-PR events) never skips.
        expect(run(dir, ["--all"]).out).toContain("tests=true\n");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
