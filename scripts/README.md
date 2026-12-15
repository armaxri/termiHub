# Scripts

Helper scripts for common development tasks. Most scripts have a `.sh` (Unix/macOS) and a `.cmd` (Windows) variant; `test-system.sh` (Linux and macOS) is `.sh` only, and the Python helpers (`*.py`) run on every platform. All scripts can be run from anywhere in the repo.

| Script                             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setup`                            | Install all dependencies and do an initial build                                                                                                                                                                                                                                                                                                                                                                                      |
| `dev`                              | Start the app in dev mode with hot-reload; accepts an optional port argument (default: this checkout's `dev_port` from `dev.local.json`, else 1420)                                                                                                                                                                                                                                                                                   |
| `build`                            | Build the app for production (creates platform installer); on macOS also cross-compiles agent for Linux x86_64 + aarch64                                                                                                                                                                                                                                                                                                              |
| `test`                             | Run all unit tests (frontend + backend + agent)                                                                                                                                                                                                                                                                                                                                                                                       |
| `coverage`                         | Unified whole-app coverage — runs frontend (vitest/v8) + Rust (cargo-llvm-cov), merges both lcov files, and prints ONE repo-wide number, then fails on a per-component coverage drop vs `scripts/internal/coverage-baseline.json` (ratchet). `--update-baseline` raises the baseline. Needs `cargo-llvm-cov`. `--dry-run` skips the heavy runs and only exercises the merge/summary                                                   |
| `check`                            | Read-only quality checks mirroring CI (formatting, linting, clippy)                                                                                                                                                                                                                                                                                                                                                                   |
| `ci-local`                         | **Reproduce the per-PR CI gate with one command** — mirrors `.github/workflows/code-quality.yml` job by job (composes `check`, then adds the gates it lacks: staleness diffs, machete, sidecar, rustdoc, shell/workflow lint, tests, machinery, audits, packaging, commitlint). The summary lists the CI jobs it skips. `--quick` runs the quality-only subset (the pre-push hook)                                                    |
| `format`                           | Auto-fix all formatting issues (Prettier + cargo fmt)                                                                                                                                                                                                                                                                                                                                                                                 |
| `clean`                            | Remove all build artifacts for a fresh start                                                                                                                                                                                                                                                                                                                                                                                          |
| `test-system-py`                   | One-command runner for the Python **bridge** harness — builds the app if missing/stale (`--debug`), brings up `--fixtures`, forwards args to `tests/system/pytest.sh`                                                                                                                                                                                                                                                                 |
| `run-guided-manual`                | One-command starter for the **guided-manual** operator suite (`--manual`) — starts Docker if needed, loads the fixture ssh-agent key, builds if stale, runs, and tees the full transcript to a gitignored `tests/reports/manual-run.log` (SSH fixtures + X11 display are handled by the harness). Just run it and answer the prompts                                                                                                  |
| `test-system`                      | Linux/macOS system test orchestration (branches on the OS): Docker containers, virtual serial ports, unit tests, Rust integration tests; `--dry-run` prints the plan without starting anything                                                                                                                                                                                                                                        |
| `test-system-windows`              | Windows system test orchestration via WSL/Git Bash: Docker or Podman, unit tests, Rust integration tests                                                                                                                                                                                                                                                                                                                              |
| `setup-agent-cross`                | Install cross-compilation toolchains for building the agent for 3 Linux targets (musl), including cross-rs at the version pinned in `.github/cross-version` (`--dry-run` shows the plan)                                                                                                                                                                                                                                              |
| `build-agents`                     | Build the remote agent: Linux targets via cross-rs (musl), or macOS/Windows targets natively (`--native`)                                                                                                                                                                                                                                                                                                                             |
| `build-plugin-runner`              | Build the out-of-process plugin runner (`termihub-plugin-runner`); `--tauri-externalbin` stages it (+ `.sha256`) in `app/src-tauri/binaries/` for bundling, as `build.sh` does                                                                                                                                                                                                                                                            |
| `build-rdp-sidecar`                | Build the RDP sidecar (`termihub-rdp-helper`, a workspace-excluded crate with its own `Cargo.lock`); `--tauri-externalbin` stages it in `app/src-tauri/binaries/` for bundling                                                                                                                                                                                                                                                            |
| `release-check`                    | Validate release readiness — version consistency, changelog (incl. unconsolidated `docs/changes/` fragments), unit tests, coverage ratchet, quality checks, git state, branch, green CI integration lanes for HEAD (via `gh`), a blocking TODO/FIXME/HACK scan (allowlist: `internal/release-marker-allowlist.json`), and a real bundle build + smoke test. See [docs/contributing.md](../docs/contributing.md#pre-release-checklist) |
| `smoke-test`                       | Post-install smoke test — launches the built app, verifies basic UI functionality, and confirms clean shutdown                                                                                                                                                                                                                                                                                                                        |
| `package-plugin`                   | Package a plugin source directory into a validated `.termihub-plugin` archive — builds the backend `cdylib` (if the source is a Rust crate) and stages it, then validates the manifest and zips the package layout. See [docs/plugin-authoring.md](../docs/plugin-authoring.md)                                                                                                                                                       |
| `internal/build-testid-catalog.py` | Scan `app/src/**` for every `data-testid` into a local, git-ignored catalog (`tests/system/testid-catalog.md`) so test authors confirm a selector without reading components; not committed — CI regenerates and verifies coverage instead of diffing it                                                                                                                                                                                  |
| `internal/system-test-timing.py`   | Download recent `system-integration.yml` job logs (needs `gh`) or read `--log-dir`, and print per-OS p50/p95/max tables of the harness's `[termihub-test-timing]` lines, pytest `--durations` and deadline hits — the data the per-operation harness deadlines are sized from                                                                                                                                                         |

## Typical workflow

```bash
# First time
./scripts/setup.sh

# Daily development
./scripts/dev.sh

# Run a second instance in parallel (e.g. two checkouts side-by-side)
./scripts/dev.sh 1422            # explicit port argument
cp .config/dev.local.json.example dev.local.json   # per-checkout config (gitignored)
# Edit dev.local.json: distinct dev_port + compose_project + test_port_offset.
# This also isolates the test environments (Docker, serial, E2E) so several
# checkouts can run all tests at once — see docs/testing/parallel-isolation.md "Parallel test isolation".

# Before pushing
./scripts/format.sh
./scripts/ci-local.sh            # reproduce the full per-PR CI gate locally
# (or the pieces individually: ./scripts/test.sh + ./scripts/check.sh)

# Python bridge harness — one command (build if needed + fixtures + pytest)
./scripts/test-system-py.sh --debug -k sftp_infra -x -s            # debug build, one suite
./scripts/test-system-py.sh --fixtures "ssh-password ssh-keys" -m integration -k ssh
./scripts/test-system-py.sh --skip-build -m "not integration"     # fast machinery suite
./scripts/test-system-py.sh --dry-run --debug -k ssh              # preview the plan only

# Per-machine comprehensive system tests (Linux / macOS — one script, branches on the OS)
./scripts/test-system.sh                        # Unit + integration, no E2E
./scripts/test-system.sh --with-fault           # Include network fault tests
./scripts/test-system.sh --with-all             # Include fault + stress + ftp profiles
./scripts/test-system.sh --dry-run              # Print the plan without starting anything
./scripts/test-system-windows.sh                # Windows via WSL/Git Bash
```

```cmd
REM Per-machine comprehensive system tests (Windows — cmd.exe)
scripts\test-system-windows.cmd                                          REM Full run
scripts\test-system-windows.cmd --skip-unit                              REM Integration tests only
scripts\test-system-windows.cmd --skip-integration                       REM Unit tests only (Podman — no docker buildx)
```

```bash
# Agent cross-compilation (one-time setup + build)
./scripts/setup-agent-cross.sh        # Install cross-compilation toolchains (pinned cross-rs)
./scripts/build-agents.sh             # Build agent for all Linux targets
./scripts/build-agents.sh --targets aarch64-unknown-linux-musl  # Build specific target
./scripts/build-agents.sh --native --targets x86_64-pc-windows-msvc  # Windows x64 (run on Windows)

# Guided-manual tests (@pytest.mark.manual in tests/system/; see docs/testing.md)
./scripts/run-guided-manual.sh -k guided_native_input   # one suite, with an operator
(cd tests/system && ./pytest.sh --collect-only -q -m manual)  # list every manual test

# data-testid catalog (for system-test authors)
# The autoformat PostToolUse hook regenerates this automatically after a source
# .tsx edit; run it by hand only when editing outside that flow.
python scripts/internal/build-testid-catalog.py            # Regenerate the local (git-ignored) catalog
python scripts/internal/build-testid-catalog.py --stdout   # Print without writing

# Post-install smoke test
./scripts/smoke-test.sh ./target/release/termihub                  # Linux
./scripts/smoke-test.sh /Applications/termiHub.app                 # macOS
```

## Git hooks

Committed git hooks live in [`hooks/`](hooks/) and are activated through git's
native `core.hooksPath` (no extra dependency). `./scripts/setup.sh` (and
`setup.cmd`) turns them on with `git config core.hooksPath scripts/hooks`; to
enable them in an existing clone without a full setup, run that one command
yourself. They are a per-clone setting, so they stay opt-in.

| Hook         | When         | What it does                                                                                      |
| ------------ | ------------ | ------------------------------------------------------------------------------------------------- |
| `pre-commit` | `git commit` | Prettier `--check` + ESLint on **staged** `app/src/`/`docs/` files only — fast, seconds               |
| `commit-msg` | `git commit` | Runs commitlint on the message (catches bad type/case and over-long headers before they reach CI) |
| `pre-push`   | `git push`   | Runs `./scripts/ci-local.sh --quick` (the quality-only CI subset)                                 |

Bypass a single git action with `--no-verify` (e.g. `git commit --no-verify`), or
disable every hook for a shell session with `export TERMIHUB_SKIP_HOOKS=1`.

## Internal helpers

The `internal/` subdirectory contains scripts that are **not** intended for direct use. They are invoked by other scripts, by CI or by tooling. [`internal/README.md`](internal/README.md) states the convention: each helper's header comment names its caller and its purpose.
