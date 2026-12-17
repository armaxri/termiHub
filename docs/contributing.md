# Contributing to termiHub

This guide covers everything you need to build, develop, and contribute to termiHub — from setting up your environment to submitting a pull request.

For the full architecture documentation (building blocks, runtime views, data flows, ADRs), see [Architecture Documentation](architecture.md).

---

## Development Setup

### Prerequisites (All Platforms)

#### Node.js

Install [Node.js](https://nodejs.org/) v20.19 or later (v22 recommended — CI uses Node 22).

```bash
node --version   # v20.19 or later
```

#### pnpm

Install [pnpm](https://pnpm.io/installation) (the package manager used by this project):

```bash
npm install -g pnpm
```

#### Rust

Install Rust via [rustup](https://www.rust-lang.org/tools/install):

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

Verify your installation:

```bash
rustc --version
cargo --version
```

You need Rust **1.98.0 or newer** — the minimum supported Rust version declared as
`rust-version` in the manifests (see [Rust toolchain version](#rust-toolchain-version)). Any newer
stable works locally; `rustup update stable` if Cargo reports the package requires a newer rustc.

#### Tauri Prerequisites

Follow the [Tauri v2 prerequisites guide](https://v2.tauri.app/start/prerequisites/) for your platform. The platform-specific sections below summarize the key requirements.

### macOS

1. **Xcode Command Line Tools** (required for C/C++ compilation):

   ```bash
   xcode-select --install
   ```

2. No additional system libraries are needed on macOS — the required frameworks (WebKit, Security) are included with the OS.

### Linux

#### Ubuntu / Debian

```bash
sudo apt update
sudo apt install -y \
  libwebkit2gtk-4.1-dev \
  build-essential \
  curl \
  wget \
  file \
  libxdo-dev \
  libssl-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  libasound2-dev \
  pkg-config
```

#### Fedora

```bash
sudo dnf install -y \
  webkit2gtk4.1-devel \
  openssl-devel \
  curl \
  wget \
  file \
  libxdo-devel \
  libappindicator-gtk3-devel \
  librsvg2-devel \
  alsa-lib-devel \
  pkg-config
```

#### Arch Linux

```bash
sudo pacman -S --needed \
  webkit2gtk-4.1 \
  base-devel \
  curl \
  wget \
  file \
  openssl \
  xdotool \
  libappindicator-gtk3 \
  librsvg \
  alsa-lib \
  pkg-config
```

`libasound2-dev` (ALSA) is needed only for the RDP sidecar's audio output, which
`./scripts/build.sh` builds for bundling.

### Windows

1. **Visual Studio Build Tools** — Install the "Desktop development with C++" workload from [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/).

2. **WebView2** — Comes pre-installed on Windows 10 (version 1809+) and Windows 11. If missing, download from [Microsoft](https://developer.microsoft.com/en-us/microsoft-edge/webview2/).

3. **ConPTY** — Required for local terminal support. Available on Windows 10 version 1809 and later.

### Quick Start

```bash
git clone https://github.com/armaxri/termiHub.git
cd termiHub
./scripts/setup.sh     # install dependencies, enable the git hooks, initial build
./scripts/dev.sh       # start the app with hot reload
```

Start the app with `./scripts/dev.sh` (Windows: `scripts\dev.cmd`) rather than a bare
`pnpm tauri dev`; see [Dev Server with Hot Reload](#dev-server-with-hot-reload).

---

## Repository Layout

| Folder                  | What it holds                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `app/src/`              | React frontend (TypeScript)                                                               |
| `app/src-tauri/`        | Tauri desktop app: Rust backend, IPC commands, bundling config                            |
| `crates/core/`          | Shared Rust core (`termihub-core`): connection types, protocol, files, monitoring         |
| `crates/agent/`         | Remote agent (`termihub-agent`), its cross-compile setup and signing keys                 |
| `crates/plugin-api/`    | Plugin ABI crate that plugins build against                                               |
| `crates/plugin-runner/` | Out-of-process host that runs plugins in a sandbox                                        |
| `crates/rdp-sidecar/`   | RDP helper sidecar; a separate crate outside the workspace, with its own `crates/vendor/` |
| `crates/win-security/`  | Small Windows-only security helpers shared by the Rust crates                             |
| `crates/vendor/`        | In-tree forks of third-party crates and their register (see its README)                   |
| `docs/plugin-index/`    | The signed plugin index and trusted public keys, not plugin code (see its README)         |
| `examples/`             | Example plugins and a virtual serial loopback                                             |
| `tests/`                | System harness, visual checks, Docker fixtures, test data and a crash probe               |
| `scripts/`              | Developer entry points (`.sh` + `.cmd`); helpers in `scripts/internal/`                   |
| `docs/`                 | User and contributor documentation; see [the docs index](README.md)                       |
| `app/public/`           | Static frontend assets: terminal fonts and the app icon                                   |
| `licenses/`             | License texts of bundled third-party fonts and programs                                   |
| `.github/`              | CI workflows and composite actions                                                        |
| `.config/`              | nextest config and the templates for local config files                                   |
| `.cargo/`               | Workspace Cargo config and the `cargo audit` ignore list                                  |
| `.claude/`              | Shared Claude Code instructions, settings and agents                                      |

---

## Development Workflow

### Helper Scripts

The `scripts/` directory has cross-platform helpers (`.sh` + `.cmd`) for all common tasks:

```bash
./scripts/setup.sh     # First-time setup: install deps + initial build
./scripts/dev.sh       # Start dev mode with hot-reload
./scripts/build.sh     # Build for production
./scripts/test.sh      # Run all unit tests (frontend + backend + agent)
./scripts/check.sh     # Pre-push quality checks (mirrors CI)
./scripts/ci-local.sh  # Reproduce the per-PR CI gate in one command
./scripts/format.sh    # Auto-fix formatting (Prettier + cargo fmt)
./scripts/clean.sh     # Remove all build artifacts
```

See [scripts/README.md](../scripts/README.md) for the full list. On Windows, use the `.cmd` variants (e.g., `scripts\dev.cmd`).

On Windows, `scripts\build.cmd` bundles Microsoft's ConPTY host (`conpty.dll` +
`OpenConsole.exe`, downloaded and checksum-verified at build time) next to
`termihub.exe`, so local terminals show inline images. `scripts\dev.cmd` uses
it too once you have run `scripts\internal\fetch-conpty.cmd`; until then, dev builds
run on the ConPTY built into Windows, which drops SIXEL images.

### Reproducing CI locally

`./scripts/ci-local.sh` reproduces the per-PR **Code Quality** workflow
([`.github/workflows/code-quality.yml`](../.github/workflows/code-quality.yml)) job by job in
one command — formatting, ESLint, `tsc`, markdownlint, `cargo fmt`, Clippy (incl. every core
feature in isolation, read from `cargo metadata` like CI), the ts-rs and IPC wire-fixture
staleness checks, cargo-machete, the rdp-sidecar and plugin fuzz-crate checks, bundle size,
rustdoc, ShellCheck with the script parity and headless checks, actionlint, `cargo test`, the
frontend coverage floors, the Python machinery suite, the testid drift guard,
`cargo audit`/`cargo deny`, the production `pnpm audit` gate, plugin packaging, and commitlint.
What it cannot run (the Windows-only jobs, the other OS test legs) is listed in the closing
summary; `scripts/internal/ci-local.mjs` maps every workflow job to its local gates, and a
unit test fails when the two drift. Use `./scripts/ci-local.sh --quick` for the quality-only
subset (skips the slow test/audit/build gates); this is what the pre-push hook runs. Missing
optional tools (`cargo-audit`, `cargo-deny`, `cargo-machete`, `uv`, `shellcheck`,
`actionlint`) are skipped with a warning, not a failure.

### CI lanes: what a green PR proves (and what it does not)

CI runner time is the project's throughput bottleneck, so CI is split into a **lean
per-PR lane** and a **full post-merge lane**. A PR job must catch a broken build, a
compile error, a lint or format failure or a fast unit-level regression. Everything else
runs after the merge or nightly, and a `develop` it breaks is fixed forward right away.
A PR runs no macOS and no Windows job.

**Per-PR lane.** A `Detect Changed Areas` job classifies the PR's changed files
([`scripts/internal/ci-changes.mjs`](../scripts/internal/ci-changes.mjs)) and
each job runs only if the PR can affect it:

| Check                                                     | Runs on a PR when…                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Rust Code Quality (fmt, clippy, feature iso, rustdoc)     | Rust or `crates/rdp-sidecar/` changed; comment-only Rust: fmt + rustdoc only                |
| Frontend Code Quality (lint, tsc, prettier, IPC contract) | frontend, Rust, or docs/Markdown changed                                                    |
| … its Test-ID drift guard step                            | frontend or `tests/system/` changed (harness-only: this step only)                          |
| Run Tests (ubuntu-latest, 1/2) and (ubuntu-latest, 2/2)   | Rust changed — each shard runs half of the Rust tests                                       |
| Frontend Tests (1/2, 2/2)                                 | frontend changed — vitest in 2 shards, no coverage on a PR                                  |
| RDP Sidecar Quality                                       | `crates/rdp-sidecar/` changed                                                               |
| Shell Script Quality                                      | a shell/cmd script changed                                                                  |
| Workflow Lint (actionlint)                                | a `.github/` file changed                                                                   |
| Plugin IPC Fuzz Crate (stable check)                      | `crates/plugin-runner/`, `crates/plugin-api/`, `crates/win-security/` or Cargo.toml changed |
| System-Test Harness (machinery)                           | `tests/system/` or files it reads                                                           |
| Security Audit                                            | a dependency manifest/lockfile changed                                                      |
| Vendored Forks Consistency                                | `crates/vendor/**`, a lockfile or `docs/supply-chain.md` changed                            |
| Lint Commit Messages                                      | always                                                                                      |

The test rows (Run Tests, Frontend Tests, System-Test Harness) also skip when the PR head
commit carries `[skip-tests]`; see below.

**Test shards.** The Linux Rust tests run as two `Run Tests (ubuntu-latest, k/2)` legs.
Each compiles the workspace and runs one nextest hash partition of the bulk phase
(`CI_RUST_TESTS_SHARD=k/2` in [`ci-rust-tests.sh`](../scripts/internal/ci-rust-tests.sh)).
Shard 1 also runs the once-only steps: the doc-tests, the heavy (capped-thread) phase, the
real-keychain tests and a check that the partitions are disjoint and list every bulk test.
The vitest suite runs as two `Frontend Tests (k/2)` legs, each a `--shard` with blob
reports. Post-merge only, the legs collect coverage and **Frontend Tests (coverage)**
merges them and checks the coverage floors once, over the whole suite. The shard counts
live in [`ci-changes.mjs`](../scripts/internal/ci-changes.mjs) (`LINUX_TEST_SHARDS`) and
in the Frontend Tests matrix; `ci-changes.test.mjs` fails if the workflow copies drift.

A skipped check reports as **skipped**, which is a pass. The classifier is
**fail-open**: an unrecognised path, any `.github/` change, or a failure of the
detection job itself runs every per-PR job. A PR that touches only editor and agent
config (`.claude/`, `.vscode/`) runs only commit-lint; a
docs-only PR runs commit-lint plus the Markdown checks.

**Comment-only Rust changes.** A workspace `.rs` file whose changed lines (added and
removed) are **all** whole-line `//`, `///` or `//!` comments counts as a docs change, not
a Rust change: Rust Code Quality runs only its policy checks, `cargo fmt --check` and the
rustdoc build (`-D warnings`), and the PR skips Clippy and the Rust tests. Code with a
trailing comment, a `//` line inside a string or block comment, a doctest line (inside a
doc code fence), a file that uses ts-rs (its docs flow into `app/src/types/generated`), and an
added, deleted or renamed file all keep the full Rust lane. Clippy's doc lints on a
comment-only change surface post-merge.

**The `[skip-tests]` commit tag.** If the **head commit** of a PR (the newest commit on
the PR branch) has `[skip-tests]` anywhere in its message, that PR run skips the test
lanes: Run Tests (the Linux shards), Frontend Tests and the System-Test Harness
(machinery). Detect Changed Areas, Lint Commit Messages, Rust and Frontend Code Quality
(fmt, clippy, rustdoc, eslint, tsc, prettier, the Test-ID drift guard), actionlint, the
shell and Markdown lints and the PR Gate still run. The skipped jobs pass the gate. The
job summary of `Detect Changed Areas` shows `tests skipped by [skip-tests] on <sha>`.

- Only the head commit counts. A tag on an older commit in the PR does nothing,
  and pushing a later untagged commit turns every lane back on.
- Pushes to `develop` and `main`, schedules and manual dispatches ignore the tag.
  They always run everything, so a wrongly-tagged change is caught after merge.
- **Use it only when the change cannot alter compiled or runtime behaviour:**
  formatting, renames with no logic change, comments, docs, and text that is
  never executed. Authors and agents alike may use it under that rule.
- **Never use it** for test changes, behaviour fixes or dependency bumps. When in
  doubt, leave it off.
- **CI changes are enforced, not just forbidden:** if the PR changes any
  `.github/` file or the change-detection and gate scripts
  (`scripts/internal/ci-changes*`, `rust-comment-diff*`, `ci-rust-tests.sh`,
  `pr-gate*`), the classifier ignores the tag, prints a notice saying so and
  runs every lane.

**Required checks.** The intended branch protection is committed in
[`.github/branch-protection.json`](../.github/branch-protection.json); see
[Required checks per branch](#required-checks-per-branch).

**So a green PR proves:** formatting, lint and Clippy (Linux) are clean; TypeScript
type-checks; the PR's Rust tests and the vitest suite pass on Linux. The Windows-only Rust
of `termihub-core` and `termihub-agent` also compiles and passes Clippy: Rust Code Quality
lints both crates for `x86_64-pc-windows-gnu` on its Linux runner
(`scripts/internal/windows-target-clippy.sh`; run it locally with that target and a
mingw-w64 compiler installed).

**It does NOT prove** (these run only post-merge): the Linux release compile and Vite
production bundle (Build on ubuntu-latest); the rendered visual checks; the Windows `.cmd`
smoke and the `release-check.cmd` gates; plugin package-then-load and the sandbox escape
probe (Plugin Packaging) and the example plugin packaging step of Rust Code Quality; the
RDP sidecar's RUSTSEC advisory check for PRs that do not touch its lockfile; the
per-feature rustdoc builds; Rust tests and vitest on **macOS** and **Windows**; Windows
clippy of the desktop crate and of MSVC-only code (Rust Code Quality (Windows)); the
Windows live-agent TCP tests (Agent Live Tests (Windows, serial)); release compiles and
installers on macOS, Windows and Linux arm64 (Dev Build); the agent builds and
crash-symbol probes (Agent); the workspace `cargo audit`/`cargo deny`/`pnpm audit` gate
for PRs that do not touch dependencies; unified coverage; bundle size; the Docker fixture
suites (Integration); the live WSL suite (WSL Live) and the Windows SSH host
deploy/connect suite (Windows SSH Host). To try one of the workflow-level lanes (Agent,
Integration, WSL Live, Windows SSH Host, Build, Plugin Packaging, Release Check) on a PR
branch before merging, dispatch it by hand (`gh workflow run <file> --ref <branch>`).

**Post-merge lane.** Every push to `develop` or `main` runs Code Quality with the full
three-OS test matrix plus **Rust Code Quality (Windows)** and **Agent Live Tests (Windows,
serial)**, Security Audit (also daily), Bundle Size, the per-feature rustdoc builds,
Plugin Packaging, Build on ubuntu-latest and Dev Build. **Terminal Glyph Checks**
(Windows + macOS), **Frontend Tests (coverage)**, **Rendered Visual Checks**, **Windows
cmd Script Smoke**, **Build on ubuntu-latest** and **Plugin Packaging** run only here,
never on a PR into `develop`. A push to `develop` also runs Agent, Integration (Docker
fixtures), WSL Live (Windows), Windows SSH Host and Release Check (Windows .cmd) when it
touches their path filters (the `paths:` lists in each workflow). **Coverage** (the
blocking unit-coverage ratchet) runs nightly on `develop` (dispatched, see
[Scheduled lanes](#scheduled-lanes-stay-dark-until-they-reach-main)), on every push to
`main` and on demand, not per merge (see [Testing → Coverage](testing/coverage.md)).

On `develop` a run is never cancelled; pushes that arrive while it runs collapse into one
pending run on the newest commit (see the concurrency rule below), so **a develop run
grades a batch of merges**: the newest completed run is the one to read (it covers all
earlier merges), and when it fails, the culprit is any PR merged since the last green run
on `develop`. Read the commit range, not just the head PR. **Watch `develop`'s own runs
after merging**: a failure there is a real regression (or a new advisory) and needs a
follow-up fix, since the PR that caused it was not gated on it.

The nightly lanes grade `develop` beyond that: System Integration and the Docker fixture
lane (a release also requires them green on the exact release commit, see
[Release integration gate](#release-integration-gate)); **WSL Live (Windows)**
([`wsl-live.yml`](../.github/workflows/wsl-live.yml)) against a real WSL distribution;
and **Plugin Sandbox Hardening**
([`plugin-sandbox-nightly.yml`](../.github/workflows/plugin-sandbox-nightly.yml)), which
fuzzes the plugin IPC protocol and runs the plugin sandbox performance gate (see
[Plugin sandbox hardening](testing/performance.md#plugin-sandbox-hardening-nightly)). The weekly
**Vendored Forks** upstream-drift job keeps one `supply-chain` tracking issue current (see
[Vendored forks](supply-chain.md#vendored-forks)).

**Concurrency rule.** Every workflow sets a per-ref `concurrency` group, but whether a
newer run cancels an in-progress one depends on what the run is for:

- **Correctness gates** — Code Quality, Security Audit, Agent, Plugin Packaging and
  Vendored Forks — use the group `<name>-${{ github.event_name }}-${{ github.ref }}`
  with `cancel-in-progress` true only for a `pull_request`. A superseded PR run is
  cancelled. A `develop` push run is **never** cancelled: GitHub keeps at most one
  running and one pending run per group and a newer push replaces the pending one, so
  develop is **debounced**: the running run finishes, then one run grades the newest
  tip, which contains every earlier merge. Pushes to `main`, tag/release pushes,
  schedules and `workflow_dispatch` are never cancelled either, and because the event
  name is part of the group a push can never cancel a scheduled or dispatched run.
  Because the running develop run is never cancelled, a stuck job would leave the
  pending run waiting up to GitHub's 6 h job limit, so every Code Quality job sets
  `timeout-minutes` (enforced by `scripts/internal/workflow-timeouts.test.mjs`); the
  longest is 120 minutes.
- **Coverage** runs only on `main` pushes, the nightly develop dispatch and manual
  dispatch, so it never cancels in progress.
- **Build** and **Release Check (Windows .cmd)** follow the correctness-gate form too:
  a PR run (Build on a release PR into `main`) is cancelled by a newer commit, a push
  run never.
- **Advisory, heavy or publish-only workflows** — Dev Build and the scheduled/manual
  lanes — keep `cancel-in-progress: true`. Only the newest commit's result matters for
  them. The post-merge live lanes (Integration, WSL Live, Windows SSH Host) and the
  Scheduled Lanes catch-up check follow the debounced rule for `develop` pushes (never
  cancelled, newest push waits as the one pending run) and put the event name in their
  group, so a push never touches the nightly dispatch on `develop`.

A new workflow that gates correctness post-merge must use the correctness-gate form
above (never cancel a push, a schedule or a dispatch; cancel only superseded PR runs).

### Scheduled lanes stay dark until they reach main

GitHub fires `schedule:` and `workflow_run:` triggers **only from the workflow
file on the default branch** (`main`). `main` trails `develop` between releases,
so **a new scheduled lane does not run on its cron until its file reaches
`main`**. A schedule-only file that has never run is not even registered with
GitHub, so `gh workflow run <file> --ref develop` answers 404 until its first run.

How the lanes that grade `develop` fire anyway:

- [`scheduled-dispatch.yml`](../.github/workflows/scheduled-dispatch.yml) owns
  their crons. Once it is on `main`, each cron dispatches its lanes on `develop`
  (`gh workflow run <file> --ref develop`). Every lane is dispatched this way,
  even once its file is on `main` (`ownSchedule: false`).
- **A scheduled run executes `main`'s copy of the YAML**, even when it checks out
  `develop`, so steps added on `develop` would silently never run. That is why every
  lane is registered with `ownSchedule: false`: the dispatcher starts its `develop`
  run (develop's YAML), and a lane's own `schedule:` never grades `develop`. Where
  `main` needs a cadence it keeps a main-only cron: weekly on Wednesday for the test
  lanes (`system-integration.yml`, `integration-fixtures.yml`, `wsl-live.yml`,
  `windows-ssh-host.yml`, `plugin-sandbox-nightly.yml`) and daily for
  `security-audit.yml` (advisories are time-based). The lanes that only act on
  `develop` (`dependency-report.yml`, `vendored-forks.yml`, `branch-protection.yml`),
  `coverage.yml` and `code-quality.yml` have no schedule of their own; neither do the
  weekly `update-rehearsal.yml` and the release dry run (`release.yml -f
dry_run=true`). The dry run is also dispatched when a `develop` push changed a file
  matching its `dispatchPaths` (the release workflows, `app/src-tauri/tauri*.conf.json`,
  `scripts/internal/release-*`) since the head of its newest run: `release.yml` itself
  must not run on a plain `develop` push. Code Quality is dispatched nightly on
  `develop`, so `develop` is graded every night on Windows and macOS, including the
  Windows jobs no PR runs. Never check out `develop` on `schedule`
  (`ref: ${{ github.event_name == 'schedule' && 'develop' || '' }}`): that pairs
  main's YAML with develop's tree, and the drift guard rejects it.
- A manual run of the dispatcher (`gh workflow run scheduled-dispatch.yml --ref
<branch> -f cron="5 5 * * *"`) dispatches that cron's lanes now; from a branch
  other than `main` it reads that branch's lane list.
- Until the dispatcher is on `main`, **every push to `develop`** runs it too. It
  dispatches each lane whose newest `develop` run is older than 28 h (daily) or
  7 d + 4 h (weekly). A day with no merges dispatches nothing.
- Its **heartbeat** (`scripts/internal/scheduled-lanes-heartbeat.mjs`) fails the
  run when a lane has no successful `develop` run within 36 h (daily) or 8 days
  (weekly). A red "Scheduled Lanes" run means a nightly gate is dark or failing.
  Its report lists what is **newly red** (the lane's run before was green) apart
  from what is **still red**, each with the commit range since the lane's last
  green run.
- The **red tracker** (`scripts/internal/develop-red-tracker.mjs`) reports what
  is red on `develop` job by job: newly red, still red and recovered jobs, each
  with the failed step and the commit range since the job's last green run. Code
  Quality's last job writes it to its summary for its own jobs; the dispatcher
  does so for the other lanes. It is **report only**. It can also keep one
  `ci-red` issue per failing job (opened when the job turns red, closed when it
  is green again), but that is off: no bot files issues without the maintainer's
  decision. The switch is the repository variable `CI_RED_TRACKER_ISSUES`, unset
  by default; only the value `true` turns the issues on.
- The **drift guard** (`scripts/internal/check-scheduled-lane-drift.mjs`)
  annotates every scheduled workflow that is missing from `main` or whose `on:`
  block differs there (`on-differs`), and a lane whose own schedule grades
  `develop` while its jobs differ on `main` (`jobs-differ`).

**Adding a scheduled lane:** register it in
[`scripts/internal/scheduled-lanes.mjs`](../scripts/internal/scheduled-lanes.mjs)
(cadence, cron, which runs count, `ownSchedule: false`) and add its cron to
`scheduled-dispatch.yml` if it is new. Give it `workflow_dispatch`; its own
`schedule:`, if any, grades `main` only. If it has no other trigger, also give
it a self-path `push: develop` trigger so its first merge registers it. The
per-PR vitest suite fails when a workflow with `schedule:`/`workflow_run:` is not
registered. A `workflow_run:` lane can only be dispatched, so add a cron for it.
Getting the whole set onto `main` takes either the next develop→main release
merge or a one-file PR that adds `scheduled-dispatch.yml` to `main`.

### Required checks per branch

Branch protection is kept as code. The source of truth is
[`.github/branch-protection.json`](../.github/branch-protection.json): the
required checks, the "up to date" (`strict`) rule, admin enforcement,
pull-request, force-push and deletion rules for each long-lived branch.

| Branch           | Status in the file                                                               | Required checks                                                                                                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main`           | enforced (mirrors the live settings)                                             | Rust Code Quality, Frontend Code Quality, Lint Commit Messages, RDP Sidecar Quality, Shell Script Quality, Windows cmd Script Smoke, System-Test Harness (machinery), Test-ID Drift Guard, **PR Gate**                                             |
| `main` (pending) | **pending** — an admin applies it when the next release PR into `main` is opened | Same as `develop` (the live set without Windows cmd Script Smoke and Test-ID Drift Guard): Lint Commit Messages, Rust Code Quality, Frontend Code Quality, RDP Sidecar Quality, Shell Script Quality, System-Test Harness (machinery), **PR Gate** |
| `develop`        | **proposed** — the maintainer applies it                                         | Lint Commit Messages, Rust Code Quality, Frontend Code Quality, RDP Sidecar Quality, Shell Script Quality, System-Test Harness (machinery), **PR Gate**                                                                                            |

**Renaming or removing a required job.** A required name that no job reports
any more blocks every PR (GitHub waits for it forever). Update the file and re-apply
the branch's set (`scripts/internal/apply-branch-protection.sh --branch develop --apply`)
before or together with merging the rename.

Other rules: `main` enforces the rules for admins and requires a pull request
(0 approvals); `develop` lets an admin override (for example to land a fix past
a known flake) and requires no pull request review. Neither allows force pushes
or deletion, and neither uses `strict` (an up-to-date requirement would force a
re-run after every merge). Every required check is pinned to the GitHub Actions
app (`app_id` 15368), so only an Actions run can satisfy it.

**Which checks are safe to require.** GitHub waits for every required check
name to report. Only require a name that reports on **every** PR:

- A job skipped by its own job-level `if` (the changed-area gates) reports
  **skipped**, which counts as a pass. All of `develop`'s checks are this kind.
- A **matrix** job that is skipped reports under its bare name (`Run Tests`,
  `Build on ${{ matrix.platform }}`), and a leg that is not in the PR's matrix
  never reports. Requiring `Run Tests (ubuntu-latest)` would block every
  docs-only PR forever, so no matrix leg is required on `develop`; the
  **PR Gate** below gates them instead.
- A workflow with a workflow-level `paths` filter (Security Audit, Vendored
  Forks) reports **nothing** on a PR outside its paths; never require it on a
  branch whose PRs do not always touch those paths.

**PR Gate.** The last job of
[`code-quality.yml`](../.github/workflows/code-quality.yml) is an aggregate
that `needs:` every correctness job of the workflow (including the `Run Tests`
matrix and the Frontend Tests shards and coverage merge) and runs with `if: always()`,
so it reports under the one fixed name `PR Gate` on every PR. It fails when any
needed job **failed** or was **cancelled**; **success** and **skipped** (an area
the PR does not touch) pass, so a docs-only PR still goes green. The evaluation
is [`scripts/internal/pr-gate.mjs`](../scripts/internal/pr-gate.mjs); its test
fails when a job is added to the workflow but not to the gate's `needs:`. A job
that must not gate (advisory or push-only) goes in `GATE_EXCLUDED` in that
script, with its reason: Bundle Size, the two post-merge Windows jobs (Rust
Code Quality (Windows), Agent Live Tests (Windows, serial)), Terminal Glyph
Checks, Frontend Tests (coverage), Rendered Visual Checks and Windows cmd Script
Smoke. Those still
fail the post-merge push run, which the release gate reads. `main` adopts
`PR Gate` with its pending set (below).

`main`'s live set requires two checks that a PR from `develop` can never report:
no job reports **Test-ID Drift Guard** (it is a step of Frontend Code Quality),
and **Windows cmd Script Smoke** runs post-merge only. The replacement is
committed ahead of time as `branches.main.pending` in the file: the same
always-reporting set as `develop`, with every other `main` rule unchanged.

**When to apply `main`'s pending set (admin step, never automated).** A PR's
checks run from the PR's own workflow files, so the release PR `develop` → `main`
waits forever on those two names. With `enforce_admins` on, not even an admin
could merge it. Changing branch protection is a repository setting, so it stays a
manual action of the maintainer: no script, workflow or agent applies it, and
`release-cut.sh prepare` only prints the line. The maintainer applies the pending
set **right after opening the release PR into `main`, before it needs to go
green** (step in [Pre-Release Checklist](#pre-release-checklist)):

```bash
scripts/internal/apply-branch-protection.sh --branch main --target pending          # dry run
scripts/internal/apply-branch-protection.sh --branch main --target pending --apply  # write
```

Then, in a follow-up PR, move `branches.main.pending.protection` to
`branches.main.protection` and delete `branches.main.pending`; the weekly check
reports `OK main` again.

**Drift detection.** The weekly **Branch Protection Drift** workflow
([`branch-protection.yml`](../.github/workflows/branch-protection.yml), Mondays
and on demand) runs
[`scripts/internal/check-branch-protection.mjs`](../scripts/internal/check-branch-protection.mjs),
which compares the live protection with the file and prints every difference.
A branch marked `enforced` that drifts fails the run; a `proposed` branch is
reported as "not applied yet" only. A branch with a `pending` block reports it as
`PENDING CHANGE` while live still matches `protection`, and as `PENDING LIVE`
(promote it) once it is applied; neither fails the run. Run it locally with
`node scripts/internal/check-branch-protection.mjs` (uses your `gh` login).

The report also names every **dead check**: a required name that no job in
`.github/workflows/` reports, in the live settings (`DEAD CHECK main (live)`) and in
the file's own sets. It does not fail the run, because only an admin can fix the
live settings; the per-PR unit test `check-branch-protection.test.mjs` fails when
`develop`'s set, or the set `main` is about to get, names a job that does not exist.
A job that exists but never runs on a PR (post-merge only) is not detected: check
the job's `if` when you add a name.

Reading branch protection needs repository **admin read**, which the workflow's
`GITHUB_TOKEN` cannot be granted. Create a fine-grained personal access token
limited to this repository with **Administration: Read-only** (no other
permission) and store it as the `BRANCH_PROTECTION_TOKEN` Actions secret.
Without the secret nothing is compared: the checker reports each branch as
`NOT CHECKED` with a warning, never as a match, and a secret that cannot read fails
the run. While the secret is not set, the weekly run does not detect drift;
run the checker locally before a release.

**Applying.** A repository admin applies the file with
[`scripts/internal/apply-branch-protection.sh`](../scripts/internal/apply-branch-protection.sh).
It is a dry run by default (drift report plus the exact PUT body); `--apply`
writes it with `gh api -X PUT`; `--target pending` uses the branch's `pending`
protection instead of `protection`. CI never runs it.

```bash
scripts/internal/apply-branch-protection.sh --branch develop           # dry run
scripts/internal/apply-branch-protection.sh --branch develop --apply   # write
```

After applying a `proposed` branch, change its status to `enforced` in the file
(in a PR). To change protection, edit the file in a PR first, then apply it.

### Rust toolchain version

CI compiles, tests, lints and releases with **one** exact Rust version, stored in a single file:
[`.github/rust-version`](../.github/rust-version). Every workflow installs it through the
[`setup-rust`](../.github/actions/setup-rust/action.yml) composite action — no job floats on
`stable`, so a new Rust release can neither red PRs with new clippy lints nor silently
change the compiler that builds the shipped binaries. The same version is the declared minimum
supported Rust version (`rust-version`): in `[workspace.package]` of the root `Cargo.toml`
(inherited by every first-party member via `rust-version.workspace = true`) and in
`crates/rdp-sidecar/Cargo.toml` (workspace-excluded, so declared literally). Vendored crates under
`crates/vendor/` keep their upstream `rust-version`.

This pins **CI only**. There is deliberately no repo-root `rust-toolchain.toml`: local development keeps whatever stable you have installed, as long as it is at least the
declared `rust-version`.

[`scripts/internal/check-rust-version.mjs`](../scripts/internal/check-rust-version.mjs) (run by
Rust Code Quality and `./scripts/check.sh`) fails if the three values disagree, or if any workflow
calls `dtolnay/rust-toolchain` directly instead of the `setup-rust` action.

**Bumping the toolchain** is a deliberate chore PR (`build: bump rust toolchain to X.Y.Z`), done
periodically so new lints are adopted on purpose rather than by surprise:

1. Write the new exact version (e.g. `1.99.0`) to `.github/rust-version`.
2. Set the same value as `rust-version` in the root `Cargo.toml` `[workspace.package]` and in
   `crates/rdp-sidecar/Cargo.toml`.
3. Run `node scripts/internal/check-rust-version.mjs` — it must pass.
4. Install that version locally (`rustup toolchain install X.Y.Z`) and fix what it surfaces:
   `cargo +X.Y.Z clippy --workspace --all-targets --all-features -- -D warnings` (and the same in
   `crates/rdp-sidecar/`). Fix new lints in the same PR; the PR's CI then proves build, tests and lints on
   the new version.

### uv version

CI installs [uv](https://docs.astral.sh/uv/) (the Python system-test harness runner) at **one**
exact version stored in [`.github/uv-version`](../.github/uv-version). Every workflow installs it
through the [`setup-uv`](../.github/actions/setup-uv/action.yml) composite action. uv is pinned
because `astral-sh/setup-uv` without an explicit version resolves "latest" through the GitHub
Releases API, which flakes and fails jobs unrelated to the PR.

[`scripts/internal/check-uv-version.mjs`](../scripts/internal/check-uv-version.mjs) (run by the
System-Test Harness job and `./scripts/check.sh`) fails if the file is not an exact `X.Y.Z` or if
any workflow or other composite action calls `astral-sh/setup-uv` directly — a direct call would
reintroduce a duplicated pin that drifts.

**Bumping uv** is part of the same periodic toolchain chore as the Rust bump: write the new version
to `.github/uv-version`, run `node scripts/internal/check-uv-version.mjs`, and let the harness jobs
prove it. The harness's Python dependencies stay pinned separately in `tests/system/uv.lock`.

### cross-rs version

CI builds the static-musl Linux agents with [cross-rs](https://github.com/cross-rs/cross) at
**one** release stored in [`.github/cross-version`](../.github/cross-version): a `version=X.Y.Z`
line and the `sha256=` of that release's `cross-x86_64-unknown-linux-gnu.tar.gz`. Every workflow
installs it through the [`setup-cross`](../.github/actions/setup-cross/action.yml) composite
action, which verifies the hash before extracting; `scripts/internal/build-system-test-agent.sh
--install-cross` reads the same file. So do the local setup scripts `scripts/setup-agent-cross.sh` /
`.cmd`, so local agent builds use the same cross-rs as CI. On x86_64 Linux they install the
SHA256-verified tarball; on other hosts they run
`cargo install cross --locked --git https://github.com/cross-rs/cross --tag v<version>`. If a
`cross` is already installed they leave it alone and warn when its version differs from the pin.
Run either script with `--dry-run` to see the pinned version and the install method without
changing anything.

[`scripts/internal/check-cross-version.mjs`](../scripts/internal/check-cross-version.mjs) (run by
the Workflow Lint job and `./scripts/check.sh`) fails if the file is malformed or if any workflow,
composite action or script downloads cross-rs or hard-codes a `CROSS_VERSION`/`CROSS_SHA256`
itself. It also fails if a reader stops reading the pin file, or if any script runs
`cargo install cross` without `--tag`, `--rev` or `--version`.

**Bumping cross-rs**: write the new version and the SHA256 of its x86_64 Linux tarball to
`.github/cross-version`, run `node scripts/internal/check-cross-version.mjs`, and let the Agent
workflow's Linux legs (which run on any change to the pin file) prove it. Developers with an older
`cross` installed see a warning from `setup-agent-cross` until they reinstall it.

### Cargo tool versions

CI installs its cargo tools (cargo-deny, cargo-audit, cargo-about, cargo-cyclonedx, cargo-llvm-cov,
cargo-machete, cargo-fuzz, cargo-nextest) with `taiki-e/install-action`. The action is SHA-pinned like every other
action, but a bare `tool: cargo-deny` would install whatever release is newest on the day, so an
upstream release could change a gate with no commit here. Every step therefore names an exact
version, `tool: cargo-deny@X.Y.Z`, and the **one** source of truth for those versions is
[`.github/cargo-tools.json`](../.github/cargo-tools.json). The post-merge Security Audit and the
release workflow's `verify-supply-chain` gate thus always run the same cargo-deny and cargo-audit.

[`scripts/internal/check-cargo-tool-pins.mjs`](../scripts/internal/check-cargo-tool-pins.mjs) (run
by the Workflow Lint job and `./scripts/check.sh`) fails on an install-action step without a
literal `tool:`, on a tool without an exact `@X.Y.Z`, on a version that differs from the pin file,
on a tool missing from the pin file, and on a pin no workflow installs.

**Bumping a cargo tool** is a manual chore PR (`ci: bump cargo-deny to X.Y.Z`); no bot opens
dependency-update PRs. Do it alongside the periodic toolchain
chore, or sooner when an advisory or a fix needs a newer tool:

1. Check the release on crates.io (`cargo search <tool>` or the crate page) and its changelog for
   behaviour changes, such as new cargo-deny lints.
2. Write the new version to `.github/cargo-tools.json`.
3. Replace the old `<tool>@<old>` with `<tool>@<new>` in every workflow:
   `grep -rn '<tool>@' .github/workflows`.
4. Run `node scripts/internal/check-cargo-tool-pins.mjs`. It must pass.
5. Dispatch the affected `workflow_dispatch` workflows on the PR branch (for example
   `gh workflow run security-audit.yml --ref <branch>`) and confirm the install step logs the new
   version. Gate changes such as new cargo-deny findings are fixed in the same PR.

### GitHub Actions pins

Every third-party action is pinned to a full commit SHA with a `# vX.Y.Z` comment. Pins are bumped
by hand, SHA and comment together, in the workflows and in the composite actions under
`.github/actions/`: no bot opens dependency-update PRs. Keep one SHA per action across the repo; `check-action-pins.mjs` (run by the
Workflow Lint job and `./scripts/check.sh`) fails when the same action is pinned to two different
SHAs or to a tag/branch instead of a SHA.

### GitHub Actions caches

The repo's Actions caches share GitHub's 10 GB budget, and LRU eviction drops the oldest entries
when it is full. So every ref restores, but only `develop` and `main` save: a
feature-branch, PR or tag entry is dead weight after merge and evicts develop's own. Gate every
cache save with `github.ref == 'refs/heads/develop' || github.ref == 'refs/heads/main'`, written
exactly like that and only ever ANDed with other conditions. A gate on
`github.event_name != 'pull_request'` is not enough: a `workflow_dispatch` proof run on a branch
has that branch as `github.ref`.

- `Swatinem/rust-cache`: `save-if:` set to the gate, or to `false`.
- `actions/cache`: split it into `actions/cache/restore` and an `actions/cache/save` step whose
  `if:` carries the gate (or guard the combined action with the gate and add a restore step for
  the other refs, as `.github/actions/setup-pnpm` does).
- pnpm store: `uses: ./.github/actions/setup-pnpm` with `cache: "true"`, never
  `actions/setup-node`'s `cache:` input, which saves on every ref.
- uv: `./.github/actions/setup-uv` already sets `save-cache` to the gate.

`check-cache-save-gates.mjs` (run by the Workflow Lint job and `./scripts/check.sh`) fails on a
cache save without the gate.

**The Linux Rust test cache is saved by its own workflow.** rust-cache saves only at the end
of a job, and a debounced `develop` Code Quality run finishes long after the merge, so PRs would
often find no Linux `rust-tests` cache and compile cold. [`rust-cache-warm.yml`](../.github/workflows/rust-cache-warm.yml) runs on every push
to `develop` in a concurrency group that never cancels a running run. It does a compile-only build
and saves the key the `Run Tests (ubuntu-latest, k/N)` shards restore. Both sides spell the key out
(`key: tests`, `add-job-id-key: 'false'`) and run only checkout and Setup Rust before the cache
step, so the rust-cache key (`v0-rust-tests-<OS>-<arch>-<env hash>-<lock hash>`) comes out the
same. `ci-changes.test.mjs` fails if they drift. On an exact hit the warm job only looks the key
up and finishes in under a minute.

### Path references

A moved or deleted file can leave references behind that fail without any error.
`check-path-refs.mjs` (run by Frontend Code Quality and `./scripts/check.sh`) fails when:

- a workflow `paths:` / `paths-ignore:` pattern, or a path rule in `ci-changes.mjs`, matches no
  tracked file. Such a filter quietly stops the workflow from starting.
- a relative Markdown link in a tracked `*.md` file points at a file or folder that does not
  exist. `CHANGELOG.md` and `docs/changes/` are history and are skipped.

A pattern that is meant to match nothing yet (a future-proof trigger) goes in the check's
`ALLOWED_UNMATCHED` list, with the reason.

### apt download retries

apt does not retry a failed download, so every apt download in CI is set to retry. A
runner job adds a `uses: ./.github/actions/apt-retries` step before its first `sudo apt-get`. A
Dockerfile writes `Acquire::Retries` into `/etc/apt/apt.conf.d/80-ci-retries` in each stage
before its first apt call; a stage built `FROM` an earlier stage inherits it. An apt call inside
`docker run`, or in a shell script, passes `-o Acquire::Retries=5`. `check-apt-retries.mjs` (run by
the Workflow Lint job and `./scripts/check.sh`) fails on an apt call that is not covered.

The same action also makes the package-list refresh robust (scripts in
[`.github/actions/apt-retries/`](../.github/actions/apt-retries/)): `mirror-fallback.sh` rewrites
the mirror list to reachable mirrors (apt still verifies the signed `InRelease` files),
`third-party-sources.sh` disables the runner image's non-Ubuntu sources (a job that needs one adds
it after the action), and `update-with-retry.sh` refreshes the lists with retries.

### Git hooks

Committed git hooks (in [`scripts/hooks/`](../scripts/hooks/)) are enabled by `./scripts/setup.sh`
via git's native `core.hooksPath` — no extra dependency, and opt-in per clone. To enable them in
an existing clone, run `git config core.hooksPath scripts/hooks`.

- **pre-commit** — Prettier + ESLint on staged `app/src/`/`docs/` files (fast).
- **commit-msg** — commitlint on your message, so a bad type/case or an over-long header fails
  locally instead of in the Lint Commit Messages CI job.
- **pre-push** — `./scripts/ci-local.sh --quick`.

Bypass one action with `--no-verify` (e.g. `git commit --no-verify`), or disable all hooks for a
shell with `export TERMIHUB_SKIP_HOOKS=1`.

### Dev Server with Hot Reload

```bash
./scripts/dev.sh          # Windows: scripts\dev.cmd
```

This starts:

- The Vite development server for the frontend (with hot module replacement)
- The Rust backend compiled in debug mode

- This checkout's dev-agent `sshd`, when `dev_agent_port` is set

The dev port comes from the gitignored `dev.local.json` (`dev_port`, default `1420`), so
several checkouts can run the app at once without competing for the port. `dev.sh` also
frees a stale port and accepts a one-off override (`./scripts/dev.sh 1499`). A bare
`pnpm tauri dev` reads the same port but starts no dev agent. See [Testing → Parallel test isolation](testing/parallel-isolation.md) for
running tests in several checkouts in parallel.

Frontend changes appear instantly. Rust backend changes trigger a recompile and restart.

### Individual Commands

```bash
# Frontend
pnpm run lint            # ESLint (fails on any warning)
pnpm run format:check    # Prettier check (format to auto-fix)
pnpm run markdownlint    # Markdown lint (markdownlint:fix to auto-fix)
pnpm test                # Vitest single run
pnpm test:watch          # Vitest watch mode
pnpm test:coverage       # Vitest with coverage
pnpm build               # TypeScript check of the app (no tests) + Vite build
pnpm exec tsc -p app/tsconfig.json --noEmit   # TypeScript check of app/src/ including the tests

# Rust workspace (all crates)
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test --workspace --all-features
```

`pnpm run lint` runs with `--max-warnings 0`, and `react-hooks/exhaustive-deps` is an
error. A deliberate dependency omission (a mount-once effect, an effect keyed on an id)
takes an `eslint-disable-next-line` with a one-line justification comment directly above
it; `app/src/hooks/exhaustiveDepsSuppressions.test.ts` enforces that and caps the count.
Depend on a stable value (`useDeepStable`, `useZodEditorForm`'s `draft`) instead of a
`JSON.stringify` dependency key.

`#[cfg(windows)]` code is compiled out on Linux and macOS. To lint it from there before
pushing, run the same Windows-target clippy that Rust Code Quality runs on every Rust PR
(`termihub-core` and `termihub-agent` for `x86_64-pc-windows-gnu`):

```bash
rustup target add x86_64-pc-windows-gnu
brew install mingw-w64                      # Ubuntu: sudo apt-get install -y gcc-mingw-w64-x86-64
scripts/internal/windows-target-clippy.sh
```

The desktop crate and MSVC-only code are linted on `windows-latest` after the merge
(**Rust Code Quality (Windows)**).

### Test Environment

Launch the app with `./scripts/dev.sh` (it applies this checkout's `dev.local.json` ports). For
virtual serial ports without hardware, see [examples/serial/README.md](../examples/serial/README.md).

**System testing** — The `tests/docker/` directory provides purpose-built Docker containers for SSH, Telnet, serial, SFTP and more:

```bash
docker compose -f tests/docker/docker-compose.yml up -d             # Core containers
docker compose -f tests/docker/docker-compose.yml --profile all up -d  # Everything
docker compose -f tests/docker/docker-compose.yml down              # Tear down
```

See [tests/docker/README.md](../tests/docker/README.md) for details on:

- SSH variants (password, legacy, key-only, jump host chain, restricted shell, banner, tunnel, X11)
- Telnet, virtual serial ports, SFTP stress testing
- Network fault injection (latency, packet loss, throttling, disconnect)
- Pre-generated SSH test keys in `tests/fixtures/ssh-keys/`

---

## Task Management

All work is tracked in **GitHub Issues**.

### Issue Labels

Issues use these workflow labels:

- **`Ready2Implement`** — Ready for implementation work
- **`Concept`** — Design-only: the design is written in the issue itself (body or a
  comment; Mermaid diagrams are fine), no code and no separate design file

### Finding Work

```bash
# List issues ready for implementation
gh issue list --label Ready2Implement

# List concept/design tasks
gh issue list --label Concept
```

Pick the next task from `Ready2Implement` for implementation work or `Concept` for design tasks.

### Creating Issues

When you discover work during development, create a new issue:

```bash
gh issue create --title "Brief description" --label "Ready2Implement"
```

---

## Git Workflow

### Branch Strategy

- **`main`** — released code; it only receives release PRs from `develop` and hotfixes
- **`develop`** — the integration branch and the base of every PR
- **`feature/<description>`** — new features (e.g., `feature/1234-serial-backend`)
- **`bugfix/<description>`** — bug fixes (e.g., `bugfix/1235-terminal-resize-crash`)

**Never commit or push directly to `main` or `develop`.** Every change, docs included, goes
through a pull request into `develop`.

If your checkout's `dev.local.json` sets a `dev_name`, put it in front of the branch name
(`dev0/feature/1234-new-thing`), so parallel checkouts' branches stay apart.

### Creating a Feature Branch

```bash
git fetch origin
git checkout -b feature/my-feature origin/develop
```

### Commit Messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<scope>): <subject>

<body>

<footer>
```

**Types**: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `chore`, `ci`, `revert`

This list is enforced by `.config/commitlint.config.js` — a subject using any other type fails the
Lint Commit Messages check.

**Subject**: must be **lowercase**. The `subject-case` rule inherited from
`@commitlint/config-conventional` rejects sentence-case, start-case, PascalCase and
UPPER-CASE subjects, so start the `<subject>` with a lowercase word — otherwise Lint Commit
Messages fails. Use `fix(config): resolve the dev port collision`, not
`fix(config): Resolve the dev port collision`.

**Length**: the header and every body line must be at most 100 characters; wrap the body.

**Merge commits** keep git's own `Merge branch …` message. commitlint skips messages that
start with `Merge`; a hand-written `merge branch …` subject in lowercase fails.

**Scopes** (not enforced): `terminal`, `ssh`, `serial`, `ui`, `backend`, `sftp`, `config`,
`agent`, `credential`, `tunnel`, `workspace`, `network`, `embedded-servers`, etc.

**Examples:**

```text
feat(terminal): add horizontal scrolling option

Add per-connection horizontal scroll toggle with runtime
switching via tab context menu.

Closes #42
```

```text
fix(ssh): handle connection timeout gracefully

Show an error message in the terminal when the
connection times out instead of crashing the app.

Fixes #34
```

### Pull Requests

1. Bring the branch up to date by merging, never rebasing: `git fetch origin && git merge origin/develop`
2. Push your branch: `git push -u origin feature/my-feature` (the pre-push hook runs
   `./scripts/ci-local.sh --quick`)
3. Create a PR into `develop`: `gh pr create --base develop`
4. Include in the PR description:
   - What changed and why
   - How to test
   - Screenshots for UI changes
5. Reference issues in the PR **body**: `Closes #N` or `Fixes #N`
6. Add a [change fragment](#changelog) for a user-facing change
7. **Always merge with a merge commit** (`gh pr merge --merge`) — never squash or rebase

### Automatic Issue Closing

GitHub only auto-closes a `Closes #N` / `Fixes #N` / `Resolves #N` issue when the
PR merges into the **default branch** (`main`). Because day-to-day work merges
into **`develop`**, the [Auto-Close Referenced Issues workflow](../.github/workflows/auto-close-issues.yml)
reproduces that behaviour: when a `develop`-targeted PR is merged, it parses the
PR title and body for the standard closing keywords and closes those issues with
a comment linking the PR. PRs targeting `main` are left to GitHub's native
handling. The keyword parser lives in
[`scripts/internal/parse-issue-refs.mjs`](../scripts/internal/parse-issue-refs.mjs)
(unit-tested in `parse-issue-refs.test.mjs`). Just keep using `Closes #N` in your
PR descriptions — no manual close needed.

The workflow runs on the `pull_request: closed` event, so it fires **a short
while after** the merge, not instantly. An issue still showing as open seconds
after you merge is normal — give it a minute before assuming the workflow failed.

#### Mentioning an issue you do **not** want closed

The parser only counts a keyword that is genuinely instructing a close. It
ignores keywords that appear:

- inside an inline code span (`` `Closes #123` ``) or a fenced code block;
- inside a blockquote line (`> Closes #123`), e.g. when quoting another PR;
- directly negated by the words in front of them ("this PR does not close #123").

**Wrap the reference in backticks whenever a PR body needs to discuss a
reference rather than act on it.** That is the reliable escape hatch. The
negation handling is a convenience for the obvious phrasings — a regex cannot
truly parse English negation, so it only looks a few words back and stops at the
nearest sentence or line boundary. Do not lean on it for anything subtler than
"does not close #N"; reach for backticks instead.

To link an issue without closing it at all, use a non-keyword phrasing such as
"Part of #123", "Follow-up to #123", or "See #123" — these have never closed
anything.

---

## Coding Standards

### TypeScript / React

- **No `any` types** — Use proper type definitions
- **One component per file** — Named exports
- **Hooks first** in component body, then event handlers, then render
- **`PascalCase`** for components, **`camelCase`** for functions/hooks, **`UPPER_SNAKE_CASE`** for constants
- **Props interfaces** always defined (e.g., `interface MyComponentProps { ... }`)
- **JSDoc** for public functions

### User-facing copy

Dialog titles, buttons, menu items, Settings labels and messages follow the
[copy style guide](copy-style.md): sentence case, one primary button per footer with Cancel on
the left, "Close" to acknowledge, "Discard changes" to discard, Delete vs Remove, `…` only and
US spelling. ESLint enforces the checkable parts; existing violations sit in a baseline that only
shrinks (see [Enforcement](copy-style.md#enforcement)). Colors, spacing, type and the shared UI
components follow the [design system](design-system.md).

### Rust

- **No `.unwrap()` in production code** — Use `?` with `anyhow::Result`. Every first-party crate
  root (`src/lib.rs`, `src/main.rs`, each `[[bin]]`) must carry
  `#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used, clippy::panic))]` so
  clippy enforces it; a new crate needs it too.
  [`scripts/internal/check-crate-policy.mjs`](../scripts/internal/check-crate-policy.mjs) (run by
  Rust Code Quality and `./scripts/check.sh`) fails if a root lacks it, or if the
  workspace-excluded `rdp-sidecar`'s `[profile.release]` `overflow-checks`/`strip` drift from the
  root profile.
- **No `cfg!(test)` in production code** — make the choice a constructor argument, a flag or a
  trait and test both arms; `#[cfg(test)]` on test-only items is fine.
  `scripts/internal/check-no-cfg-test.mjs` (run by `./scripts/check.sh`) enforces it.
- **Gate platform-specific code** with `#[cfg(windows)]`, `#[cfg(unix)]`, etc. on functions,
  imports and tests; termiHub builds on Windows, macOS and Linux.
- **Add context** to errors: `.context("description")`
- **`PascalCase`** for types/traits, **`snake_case`** for functions/modules, **`UPPER_SNAKE_CASE`** for constants
- **Doc comments** (`///`) for public APIs
- **`tokio`** for async, channels for communication

### General

- Maximum ~500 lines per file
- Maximum ~50 lines per function
- Clear, descriptive naming
- Single Responsibility Principle

See [Architecture Documentation](architecture.md) for detailed diagrams and patterns.

---

## Adding a New Connection Type

To add a new connection type (e.g., a new protocol), follow the steps below; [Architecture → Adding a connection type](architecture/core.md#adding-a-connection-type) describes the building blocks around them. Every connection backend implements the unified `ConnectionType` trait from `termihub-core`; the desktop and the agent share the same implementations.

### 1. Implement `ConnectionType` (Rust, core)

Create a new module in `crates/core/src/backends/` (e.g., `my_protocol.rs`, or a `my_protocol/` directory for larger backends):

- Implement the `ConnectionType` trait (`crates/core/src/connection/mod.rs`): metadata (`type_id`, `display_name`), `settings_schema()`, `capabilities()`, the lifecycle (`connect` / `disconnect`), and terminal I/O (`write`, `resize`, `subscribe_output`)
- Describe the settings with a `SettingsSchema` (`crates/core/src/connection/schema.rs`) — this is what the frontend renders
- Use `OUTPUT_CHANNEL_CAPACITY` (`crates/core/src/output/mod.rs`) for the output channel instead of a hard-coded bound

### 2. Add a Cargo Feature

Gate the module behind a new feature in `crates/core/Cargo.toml` (like `serial`, `telnet`, `ssh`, `docker`) and add a `#[cfg(feature = "...")]` `pub mod` line in `crates/core/src/backends/mod.rs`. Enable the feature in the `termihub-core` dependency of `app/src-tauri/Cargo.toml` and/or `crates/agent/Cargo.toml`.

### 3. Register the Factory

- **Shared by desktop and agent**: add a `registry.register(...)` call to `register_core_backends()` in `crates/core/src/connection/registry.rs`
- **Desktop only**: register it in `app/src-tauri/src/session/registry.rs`
- **Agent only**: register it in `crates/agent/src/registry.rs`

### 4. Frontend — No Changes Needed

The frontend discovers connection types from the registry and renders the settings form from the schema (`app/src/components/DynamicForm/`). The generic `{type, config}` `ConnectionConfig` stores the settings, so no new TypeScript types, settings components, or dropdown entries are needed.

### 5. Test

- Add unit tests next to the backend in `crates/core/src/backends/`
- Use the test containers in `tests/docker/` for system testing
- Test on your target platform
- Run `cargo clippy` and `pnpm build` to check for errors

---

## Testing

For the full testing strategy — including unit, integration, E2E, visual regression testing, and manual test procedures — see [Testing](testing.md).

### Preferred Workflow: Test-Driven Development (TDD)

The preferred approach for all bug fixes and feature work is **test-driven development**:

1. **Write the test first** — design and implement a test that checks the correct behavior before touching production code.
2. **Verify the test fails** — confirm the test fails without the fix or feature in place (red phase).
3. **Implement the fix or feature** — make the test pass (green phase).
4. **Commit in order** — the test commit must come **before** the implementation commit so reviewers can see the intended behavior independently of the solution.

**Example commit sequence for a bug fix:**

```text
test(scope): add regression test for <bug description>
fix(scope): fix <bug description> (Closes #N)
```

**Example commit sequence for a new feature:**

```text
test(scope): add tests for <feature name>
feat(scope): implement <feature name> (Closes #N)
```

### Running Tests

The quickest way to run all tests is via the helper scripts:

```bash
./scripts/test.sh      # Run all unit tests (frontend + backend + agent)
./scripts/check.sh     # Read-only quality checks mirroring CI
```

Individual commands if you only need one tool:

```bash
# Frontend unit tests (Vitest)
pnpm test              # single run
pnpm test:watch        # watch mode
pnpm test:coverage     # with coverage report

# Rust workspace tests (core + agent + desktop)
cargo test --workspace

# Individual crate tests
cargo test -p termihub-core
cargo test -p termihub-agent

# TypeScript type checking
pnpm build

# Rust linting (workspace-wide)
cargo clippy --workspace --all-targets --all-features -- -D warnings

# System / E2E tests (Python bridge harness — see docs/testing/system-harness.md for setup)
./scripts/test-system-py.sh -m integration
```

### Manual Testing

Manual tests are guided-manual pytests (`@pytest.mark.manual` in `tests/system/tests/`). Adding or deleting one needs no doc update: counts are deliberately not committed anywhere, so test-automation PRs never conflict on them. List them with `./pytest.sh --collect-only -q -m manual` from `tests/system/`. See [Manual testing](testing/manual.md) for how to run them.

For UI changes, test at minimum:

- Create, edit, duplicate, and delete connections
- Connect to each terminal type
- Drag-and-drop tabs between panels
- Split views (horizontal and vertical)
- File browser (local and SFTP)
- Keyboard shortcuts

---

## Agent Development

The remote agent (`termihub-agent`) is a standalone Rust binary in `crates/agent/` that runs on remote hosts (build servers, ARM devices, NAS boxes, etc.). It provides background terminal sessions that survive desktop disconnects and agent restarts.

### Operating Modes

| Mode   | Flag              | Use Case                                                           |
| ------ | ----------------- | ------------------------------------------------------------------ |
| Stdio  | `--stdio`         | Production — NDJSON over stdin/stdout, launched by desktop via SSH |
| TCP    | `--listen [addr]` | Development/test — TCP listener (default `127.0.0.1:7685`)         |
| Daemon | `--daemon <id>`   | Internal — session daemon process, not invoked directly            |

### Key Architecture Concepts

- **Session daemon architecture** — Each shell session runs as an independent daemon process (`termihub-agent --daemon <session-id>`) that manages a PTY, a 1 MiB ring buffer, and a local IPC endpoint (a Unix domain socket; a named pipe on Windows). Daemons survive agent restarts.
- **State persistence** — Active sessions are tracked in `termihub-agent/state.json` under the user's config directory (`~/.config` on Linux, `~/Library/Application Support` on macOS, `%APPDATA%` on Windows; `XDG_CONFIG_HOME` overrides it). On restart, the agent reconnects to living daemons and recovers sessions.

### Running and Testing

```bash
# Run agent in dev mode (TCP listener)
cd crates/agent && cargo run -- --listen

# Run agent tests
cd crates/agent && cargo test

# Clippy
cd crates/agent && cargo clippy --all-targets --all-features -- -D warnings

# Format check
cd crates/agent && cargo fmt --check
```

See [Architecture → Remote Agent](architecture/agent.md#modules) for the module breakdown and [Remote Protocol](remote-protocol.md) for the JSON-RPC protocol specification.

---

## Agent Cross-Compilation

You can cross-compile the remote agent (`termihub-agent`) for Linux from any host OS. The Linux binaries are statically linked with musl, so they run on any Linux distribution with zero runtime dependencies. macOS and Windows agents are built natively on their own OS (`build-agents --native --targets <triple>`).

### Targets

| Triple                           | Arch  | libc | Use Case                                           |
| -------------------------------- | ----- | ---- | -------------------------------------------------- |
| `x86_64-unknown-linux-musl`      | x64   | musl | Standard servers, static portable binary           |
| `aarch64-unknown-linux-musl`     | ARM64 | musl | ARM64 servers, Raspberry Pi 3/4/5, static binary   |
| `armv7-unknown-linux-musleabihf` | ARMv7 | musl | ARMv7 devices, older Raspberry Pi (Pi 2 / Pi 1 B+) |

### Quick Start

```bash
# 1. Install cross-compilation toolchains (one-time)
./scripts/setup-agent-cross.sh    # Linux/macOS
scripts\setup-agent-cross.cmd     # Windows

# 2. Build all targets
./scripts/build-agents.sh         # Linux/macOS
scripts\build-agents.cmd          # Windows
```

### Platform-Specific Notes

**All platforms:**

- `setup-agent-cross` installs cross-rs at the version pinned in `.github/cross-version`, the same
  one CI uses (see [cross-rs version](#cross-rs-version)); `--dry-run` prints the plan
- All Linux targets use `cross-rs` (Docker/Podman-based), which builds inside local images with the musl toolchain (`crates/agent/Cross.toml`; `setup-agent-cross` builds the images)
- Docker Desktop or Podman Desktop must be running before building

### Build Options

`build-agents.sh` and `build-agents.cmd` accept the same flags (`--targets`, `--sequential`,
`--native`, `--dev`, `--features`, `--sign-key`; run either with `--help`), and both write a
`<binary>.sha256` checksum sidecar next to every built binary, failing the build if they cannot.
The script-parity CI gate (`scripts/internal/check-script-parity.sh`) fails when the flags the two
halves of a `.sh`/`.cmd` pair accept drift apart.

```bash
# Build specific target only
./scripts/build-agents.sh --targets aarch64-unknown-linux-musl
scripts\build-agents.cmd --targets aarch64-unknown-linux-musl
```

Windows (`*-pc-windows-msvc`) targets link the Visual C++ runtime statically
(`-C target-feature=+crt-static`, appended to any `RUSTFLAGS` you set), like the released agent,
so the agent runs on a remote host without the VC++ Redistributable.

On Windows, `--sign-key` runs the same `scripts/internal/agent-update-signing.sh` pipeline as
release CI, so it needs Git Bash with OpenSSL 3 (both ship with Git for Windows).

### Output

Binaries are placed in:

```text
target/<triple>/release/termihub-agent
```

For example: `target/aarch64-unknown-linux-musl/release/termihub-agent`

### Deploying the Remote Agent

**From the desktop app (the normal path).** The app installs the agent itself: with
**Allow experimental features** on, add the server under **Remote agents → New remote agent** and
run **Set up agent** (see [Set up a remote agent](user-guide.md#set-up-a-remote-agent)). To try a
build of your own, pick **Use local file** as the binary source (and confirm that you trust it:
termiHub does not verify it), or **Branch build** for a branch's CI build. Branch builds are
unsigned, so only a development build of the desktop offers them; a release build refuses them.
The desktop then talks to the agent over an SSH exec channel running
`termihub-agent --stdio`; it never connects to the agent's TCP listener.

**Agent modes:**

- **`--stdio`** — Stdio mode (NDJSON over stdin/stdout). This is how the desktop app runs the
  agent over SSH.
- **`--listen [addr]`** — TCP listener mode (default: `127.0.0.1:7685`), for development and the
  system tests. Sessions persist across client reconnects; monitoring subscriptions persist for a
  grace period after the last client disconnects (`TERMIHUB_AGENT_MONITORING_ORPHAN_GRACE_SECS`,
  default 300).

**Manual systemd install (development and test hosts).** The desktop never installs a service; this
script is for development hosts only. `crates/agent/install.sh` copies a binary to
`/usr/local/bin/`, installs the systemd service from `crates/agent/systemd/` (which runs the agent with
`--listen 127.0.0.1:7685`) and enables it. Pass the binary path explicitly, which is the simplest
choice for a cross-compiled build:

```bash
cd crates/agent
sudo ./install.sh ../target/aarch64-unknown-linux-musl/release/termihub-agent
# same as: sudo ./install.sh --binary <path>
```

Without a path, the script uses the first of these that exists:

1. `<target_directory>/release/termihub-agent`, where `cargo metadata` reports the workspace
   target directory (honours `CARGO_TARGET_DIR` and `.cargo/config.toml`), when cargo is on the
   `PATH`
2. `target/release/termihub-agent` at the repository root, where a native
   `cargo build --release -p termihub-agent` writes it
3. `crates/agent/target/release/termihub-agent`, for a copied-out `crates/agent/` directory built on its own

A cross-compiled binary under `target/<triple>/release/` is never found automatically; pass its
path. `--dry-run` prints every step without changing anything, and `--destdir DIR` stages the
files under `DIR/usr/local/bin` and `DIR/etc/systemd/system` without root and without running
`systemctl`. Run `./install.sh --help` for the full usage.

Start and check the service:

```bash
sudo systemctl start termihub-agent
sudo systemctl status termihub-agent
journalctl -u termihub-agent -f
```

To change the listen address, run `sudo systemctl edit termihub-agent` and override `ExecStart`.

**Security note:** The TCP listener does not implement authentication or encryption. Always bind
to `127.0.0.1` (default) and reach it through an SSH tunnel, or run it on a trusted local network
only.

---

## Building for Production

```bash
./scripts/build.sh     # Windows: scripts\build.cmd
```

The script builds and stages the RDP sidecar and the plugin runner, generates the bundled
third-party notices when `cargo-about` is installed, and runs `pnpm tauri build` with the
bundle config fragments. A bare `pnpm tauri build` produces bundles without the sidecars.
Bundles land in `target/release/bundle/` (the workspace `target/`):

| Platform | Output                                                                             |
| -------- | ---------------------------------------------------------------------------------- |
| macOS    | `dmg/termiHub_<version>_aarch64.dmg` (or `_x64.dmg`) and the `.app` in `macos/`    |
| Linux    | `deb/`, `rpm/` and `appimage/` packages                                            |
| Windows  | `msi/termiHub_<version>_x64_en-US.msi` and `nsis/termiHub_<version>_x64-setup.exe` |

On Windows, release builds link the Visual C++ runtime statically, so the installers run on
machines without the VC++ Redistributable; debug builds (`scripts/dev.cmd`, `cargo test`)
link it dynamically, which the Visual Studio Build Tools provide. See
[Architecture → Build, Packaging and CI](architecture/build-and-ci.md#artifacts) for why.

### Raspberry Pi / ARM64 Linux

termiHub builds for ARM64 Linux, covering Raspberry Pi 3 (64-bit OS), Pi 4, Pi 5, and other
ARM64 SBCs. You need a 64-bit OS (`uname -m` prints `aarch64`) whose glibc is new enough
(Raspberry Pi OS Bookworm or newer, see
[Installation → System requirements](installation.md#system-requirements)) and at least 2 GB RAM
(4 GB+ recommended). To install a release package instead, see
[Installation → Linux ARM64](installation.md#linux-arm64-raspberry-pi).

**Building from source on the Pi:** install Rust, Node.js and pnpm as in
[Prerequisites](#prerequisites-all-platforms) and the
[Ubuntu / Debian packages](#ubuntu--debian), then:

```bash
git clone https://github.com/armaxri/termiHub.git
cd termiHub
./scripts/setup.sh
./scripts/build.sh
```

The first build takes 20–30 minutes on a Pi 4, less on a Pi 5. On a Pi 3/4, close other
applications and increase swap if the build runs out of memory. For serial port access, add
your user to the `dialout` group (`sudo usermod -a -G dialout $USER`) and log in again.

### App icons

`app/public/termihub.svg` is the master for every app icon. It also serves as the favicon. Every file
in `app/src-tauri/icons/` is generated from it, so never edit those files by hand. After changing
the SVG, regenerate them and commit the result:

```bash
node scripts/internal/generate-app-icons.mjs
```

- The Windows and Linux icons are full-bleed.
- `icon.icns` follows the macOS icon grid: an 824/1024 body with a soft shadow.
- At 32 px and below, the face gets a thicker outline so it stays legible.
- `icon.icon/` is the layered macOS 26 icon in Icon Composer format: the SVG's `#frame`,
  `#background` and `#face` as separate layers plus an `icon.json`. The face is the glass
  foreground; the background group sits on a fill in the background colour, which macOS replaces
  in the tinted and clear appearances. `app/src-tauri/tauri.macos.conf.json` bundles it on macOS
  only (a directory in `bundle.icon` breaks the Linux and Windows bundlers). The Tauri bundler
  compiles it with `actool` (Xcode 26 or later) into `Assets.car` and sets `CFBundleIconName`;
  `icon.icns` stays the icon of older macOS. To preview the appearances, open it in Icon Composer
  (bundled with Xcode) or render it with its `ictool`.

`node scripts/internal/generate-app-icons.mjs --check` (part of `scripts/check.sh`, and a vitest
test) fails when the committed icons no longer match the SVG, or when `icon.icon/` holds a file
the generator does not make. `release.yml` fails a macOS build whose app has no `Assets.car`.

---

## Changelog

Day-to-day branches **do not edit `CHANGELOG.md`**, so PRs never conflict on it. Instead,
each `develop`-targeted branch records its user-facing notes in a **change fragment**
under `docs/changes/`, and the fragments are consolidated into `CHANGELOG.md` at release
time.

For a user-facing change, add a fragment named after the issue and a short slug. The
folder is flat, with no subfolders:

```bash
$EDITOR docs/changes/1234-new-thing.md   # docs/changes/<issue>-<slug>.md
```

Use [Keep a Changelog](https://keepachangelog.com/) categories (`Added`, `Changed`,
`Deprecated`, `Removed`, `Fixed`, `Security`) and write user-facing descriptions:

```markdown
### Added

- Added support for Git Bash on Windows.
```

**Good**: "Added support for Git Bash on Windows"
**Bad**: "Implemented GitBashDetector class in shell_detect.rs"

> **Security releases**: put security-relevant notes under a `### Security` category. At
> release time the release workflow detects that section and injects the `<!-- security -->`
> marker into the GitHub release body, which is what makes the desktop app's update check
> flag the release as a security update (a non-suppressible, red-dot notification — see
> [`app/src-tauri/src/commands/update.rs`](../app/src-tauri/src/commands/update.rs)). A maintainer
> can also force the marker on a release by setting the `TERMIHUB_SECURITY_RELEASE`
> repository variable. The marker is emitted by
> [`scripts/internal/emit-release-notes.mjs`](../scripts/internal/emit-release-notes.mjs).

Skip the fragment for changes that are not user-facing (refactors, CI, internal docs,
test-only work). See [`docs/changes/README.md`](changes/README.md) for the full mechanism,
template, and rationale (including why intermediate `develop` fixes are curated out of the
released changelog). Hotfix branches cut directly from a `main` tag are the one exception —
they edit `CHANGELOG.md` directly (see [Hotfix Process](#hotfix-process)).

---

## Code Review Checklist

Before submitting a PR, run the quality scripts:

```bash
./scripts/format.sh    # Auto-fix formatting (Prettier + cargo fmt)
./scripts/test.sh      # Run all unit tests
./scripts/check.sh     # Read-only quality checks mirroring CI
```

Then verify:

- [ ] All scripts pass without errors
- [ ] No `.unwrap()` calls in Rust production code
- [ ] No `any` types in TypeScript
- [ ] Commit messages follow Conventional Commits
- [ ] Change fragment `docs/changes/<issue>-<slug>.md` added for user-facing changes (not `CHANGELOG.md`)
- [ ] Tested on your primary platform
- [ ] PR description explains what changed and how to test

---

## Troubleshooting

### `./scripts/dev.sh` fails to compile Rust

- Ensure all system dependencies are installed (see [Development Setup](#development-setup) above)
- Run `rustup update` to get the latest Rust toolchain (at least the version in
  [Rust toolchain version](#rust-toolchain-version))
- On Linux, verify `pkg-config` finds WebKitGTK: `pkg-config --modversion webkit2gtk-4.1`

### WebKitGTK not found (Linux)

```text
error: could not find system library 'webkit2gtk-4.1'
```

Install the WebKitGTK development package for your distribution (see [Linux](#linux) section above).

### ConPTY errors (Windows)

- Ensure you are running Windows 10 version 1809 or later
- Update Windows to the latest version

### Frontend build errors

```bash
# Clear node_modules and reinstall
rm -rf node_modules
pnpm install

# Check TypeScript errors
pnpm build
```

### Rust build takes too long

The first build compiles all Rust dependencies and can take several minutes. Subsequent builds are incremental and much faster. The workspace dev profile already skips debug info (`debug = 0` in the root `Cargo.toml`) to keep builds and `target/` small.

### Process exit codes

| Exit code | Meaning                                                                                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`       | Normal shutdown                                                                                                                                                                                  |
| `1`       | Generic error (e.g. failed Tauri plugin initialisation)                                                                                                                                          |
| `101`     | Rust panic — the backend thread aborted. Run with `RUST_BACKTRACE=1` to get a stack trace. Common causes: re-entrant `RefCell` borrow inside a Tauri event handler, or an unwrap on `None`/`Err` |

The `pnpm tauri dev` process that `./scripts/dev.sh` runs surfaces the backend exit code as its own exit code, which is why you may see `ELIFECYCLE Command failed with exit code 101` in the terminal when the Rust side panics.

---

## Release Process

### Cutting a release in three commands

[`scripts/internal/release-cut.sh`](../scripts/internal/release-cut.sh) drives the cut.
Every phase is safe to re-run, refuses with the fix when something is not ready, and prints
the next command. Add `--dry-run` to any phase to run its read-only checks and print each
change instead of making it.

```bash
scripts/internal/release-cut.sh prepare X.Y.Z   # preflight, date CHANGELOG, open the PR into main
# merge the PR with a merge commit: gh pr merge <PR> --merge
scripts/internal/release-cut.sh gate X.Y.Z      # push runs + rehearsal + Release Candidate + gate, prints tag commands
# run the two printed tag commands (git tag -a vX.Y.Z <sha> ... / git push origin vX.Y.Z)
scripts/internal/release-cut.sh watch X.Y.Z     # follow the Release run, summarise its key jobs
scripts/internal/release-cut.sh verify X.Y.Z    # first-hour checks of the published release (read-only)
scripts/internal/release-cut.sh backmerge X.Y.Z # after the release: open the PR that merges main back into develop
```

- **`prepare`** needs a clean `develop` equal to `origin/develop`. It refuses when
  `origin/main` is not an ancestor of `develop` (merge main back first), when a
  `docs/changes` fragment is left ([Finalize Changelog](#finalize-changelog)), when
  `release-check.sh --versions-only --expect-version X.Y.Z` fails
  ([Version Bump](#version-bump)) or when `CHANGELOG.md` has no `## [X.Y.Z]` section. It
  also refuses unless develop is ready to be released
  ([`release-cut-readiness.mjs`](../scripts/internal/release-cut-readiness.mjs), read-only):

  | Entry condition                                    | What counts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Fix                                                                                         |
  | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
  | A fresh, green [release dry run](#release-dry-run) | The newest dry run on develop whose commit contains the last change to `.github/workflows/release*.yml`, `app/src-tauri/tauri*.conf.json` (the updater public key), `scripts/internal/release-*` (the stable-channel rule) or `scripts/internal/updater-*`. It must have started after the `TAURI_SIGNING_PRIVATE_KEY` secrets and the `TERMIHUB_STABLE_RELEASE` variable last changed, and **Sign Updater Bundles**, **Updater Manifest**, **Check Release Assets** and the five dry-run install smokes must be `success` (a skipped job does not count) | `gh workflow run release.yml --ref develop -f dry_run=true`                                 |
  | A green nightly System Integration                 | The newest finished dispatched `system-integration.yml` run on develop, at most 48 hours old. The Release Candidate runs the same lanes, so a red nightly means `gate` would stall on a commit that is already on `main`                                                                                                                                                                                                                                                                                                                                  | fix it on develop; `gh workflow run system-integration.yml --ref develop -f branch=develop` |
  | A green [Update Rehearsal](#in-app-updater)        | The newest `update-rehearsal.yml` run on develop (dispatch or push), finished, at most eight days old                                                                                                                                                                                                                                                                                                                                                                                                                                                     | fix it on develop; `gh workflow run update-rehearsal.yml --ref develop`                     |

  Why the dry run must be fresh: the publishing half of `release.yml` (create-release, the
  uploads, agent signing, verify-release, publish, mark-latest) only ever runs on a real
  tag, which cannot be taken back. A dry run is the only rehearsal of everything before
  it, and one that predates the updater key or the channel rule rehearsed a different
  workflow. The driver's own files (`release-cut*`) and unit tests do not make a dry run
  stale.

  **Emergency override.** When a release cannot wait for
  these three entry conditions (a security fix while the nightly is red on an unrelated
  flake, say), `prepare X.Y.Z --override "<reason>"` cuts anyway:
  - It prints every entry condition it overrides (`release-cut: OVERRIDE: ...`).
  - It adds an **Override** section to the release PR body with the reason, the list of
    overridden conditions and an unticked reviewer box, so the merge review sees them. If
    the PR is already open, it prints the section for you to add with `gh pr edit`.
  - The reason is required: `--override` with no argument, an empty or blank reason, or an
    option in its place is refused. `--override` applies only to `prepare`.
  - It overrides **only** the three entry conditions above. A dirty tree, `develop` not
    equal to `origin/develop`, missing `main` ancestry, leftover fragments, inconsistent
    version sources, a missing `CHANGELOG.md` section and a readiness check that could not
    be read still refuse. The push still runs the pre-push hook (commitlint and the quick
    checks), and `gate` still requires all six lanes on the merge commit.

  It reports every failed check at once. Then it dates the `## [X.Y.Z] - Unreleased`
  heading, commits `chore: release vX.Y.Z` on `chore/release-X.Y.Z`, pushes it, checks the
  push with `git ls-remote` and opens the PR into `main`. The push runs the pre-push hook
  (`ci-local.sh --quick`, a few minutes) and shows its output. If the push fails, `prepare`
  switches back to `develop` and deletes the local release branch, so nothing is left
  half-done: fix the cause and run `prepare` again. A release branch left behind by an
  interrupted run is cut again as long as it holds nothing but the release commit. While
  `.github/branch-protection.json` still has a `pending` block for `main`, it prints the
  `apply-branch-protection.sh --branch main --target pending --apply` line for the admin.
  It never runs that line itself.

- **`gate`** needs the release PR to be `MERGED` (`--pr <N>` picks a PR by number). It
  waits for all six lanes the [release integration gate](#release-integration-gate)
  requires on the merge commit: the Code Quality, Build, Dev Build and Security Audit push
  runs (re-running a `cancelled` one once), the Update Rehearsal and the Release
  Candidate. The two dispatched lanes have no push trigger on `main`: when no run exists on
  the commit, it dispatches `update-rehearsal.yml --ref main` at the start (it runs
  alongside the push runs) and `release-candidate.yml --ref main` once the push runs are
  green (the candidate installs the commit's Dev Build). It refuses to dispatch when
  `main` has moved past the merge commit. Then it runs the gate and prints the tag
  commands. A red run stops it with the `gh run rerun <id> --failed` line.
- **`watch`** follows the tag's Release run and summarises Verify Integration Lanes,
  Verify Release Assets, Publish Release, the five install smokes and Mark Latest Release.
  For a failed smoke it prints `gh run rerun <id> --failed`. After a green run it prints
  the after-release steps, the back-merge first.
- **`backmerge`** runs after the release, on a clean `develop` equal to `origin/develop`.
  The dated changelog commit and the release merge commit exist only on `main`; until they
  are on `develop`, the next `prepare` refuses on ancestry. It
  merges `origin/main` into `chore/back-merge-X.Y.Z` with a merge commit (git's own
  `Merge …` message), pushes it and opens the PR into `develop`. You merge that PR with
  `gh pr merge <PR> --merge`. If `main` does not merge cleanly, or the push fails, it
  aborts, switches back to `develop`, deletes the local branch and prints the manual steps.
  When `origin/main` is already an ancestor of `develop` it does nothing.

The script **never** tags, merges a PR, creates or edits a release, or changes repository
settings. The sections below are the manual reference for what it automates.

### Pre-Release Checklist

Before creating a release, run the quality scripts and verify:

```bash
./scripts/test.sh      # All unit tests (frontend + backend + agent)
./scripts/check.sh     # Formatting, linting, clippy (mirrors CI)
```

- [ ] All scripts pass without errors
- [ ] `./scripts/release-check.sh` (Windows: `scripts\release-check.cmd`) reports
      **READY** on the exact commit you will tag, on `main` or `release/*` (see
      [What release-check gates on](#what-release-check-gates-on))
- [ ] **Admin step, right after opening the release PR into `main`** (before it has to go
      green): the maintainer applies `main`'s pending required checks, if
      `.github/branch-protection.json` still has a `branches.main.pending` block. Look at the
      dry run first, then write it:
      `scripts/internal/apply-branch-protection.sh --branch main --target pending` and
      `scripts/internal/apply-branch-protection.sh --branch main --target pending --apply`.
      Without it the release PR waits forever: live `main` requires `Test-ID Drift Guard`,
      which no job reports any more, and `Windows cmd Script Smoke`, which no PR runs.
      Nothing applies it automatically; then tick its box in the release PR body
      (see [Required checks per branch](#required-checks-per-branch))
- [ ] **X11 licensing sign-off.** The maintainer runs the
      [compliance checklist](licensing.md#compliance-checklist-run-before-any-release-that-installsinvokes-an-x-server)
      and records the sign-off by ticking the `X11 licensing: maintainer sign-off` line in the
      release PR body before merging (`release-cut.sh prepare` writes the line; exact wording
      in [Licensing → Maintainer sign-off](licensing.md#maintainer-sign-off))
- [ ] The [agent update signing key](#agent-update-signing-key) is configured (the release workflow refuses to run otherwise)
- [ ] The [in-app updater signing key](#updater-signing-key) is set up, or you accept that this
      release ships without `latest.json` (installed copies then keep "Open downloads page";
      the Release run logs a notice). Once it is set up, release.yml fails if the secret is missing
- [ ] The [macOS signing identity](#macos-signing-identity) is set up, or you accept that this
      release is ad-hoc signed (macOS keychain access then does not survive the update; the
      Release run logs a notice). Once it is pinned, release.yml fails if the secret is missing
- [ ] All `docs/changes/*.md` fragments have been consolidated into `CHANGELOG.md` and deleted (see [Finalize Changelog](#finalize-changelog))
- [ ] The README screenshots show the release: run `scripts/internal/readme-screenshots.sh`
      (needs Python with Pillow), look at each PNG and GIF in `docs/images/readme/`, and commit them
      if the UI changed. They are taken in the visual harness from fixture data only
      (`tests/visual/readmeScreenshots.spec.ts`), so no real host, name or key can show up
- [ ] No known release-blocking issues remain
- [ ] Before `release-cut.sh prepare`: a green [release dry run](#release-dry-run) newer than
      the last change to the release workflows, the Tauri bundle configs, the release and
      updater scripts and the updater signing secrets; a green nightly System Integration on
      `develop`; and a green Update Rehearsal on `develop`. `prepare` checks all three and
      refuses otherwise (see [Cutting a release](#cutting-a-release-in-three-commands)).
      Only in an emergency: `prepare X.Y.Z --override "<reason>"`, which records the reason
      and the overridden conditions in the release PR
- [ ] The [release integration gate](#release-integration-gate) is satisfied on the exact
      commit you will tag: green **Release Candidate: Full Integration** and **Update
      Rehearsal** runs dispatched on it and green post-merge **Code Quality**, **Build**,
      **Dev Build** and **Security Audit** push runs (the Release workflow refuses to publish
      otherwise; `release-cut.sh gate` waits for all six)
- [ ] Every crate on the [untrusted-input parser watchlist](supply-chain.md#untrusted-input-parser-watchlist)
      is on its latest compatible release, and its advisories and changelog since the last
      release were reviewed (a watchlist advisory outranks any general dependency bump)
- [ ] No open `supply-chain` issue from the [vendored-fork drift job](supply-chain.md#vendored-forks):
      upstream fixes and advisories for `vnc-rs` and `ironrdp-rdpdr` were ported or acknowledged
      (run the **Vendored Forks** workflow manually first for a fresh result)

#### What release-check gates on

A full run (no flags) of `release-check.sh` / `release-check.cmd` is slow: it runs the
unit tests, coverage and a production build. Every check below is blocking unless marked as
a warning:

| Check                         | What it requires                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Versions                      | All seven version files agree and the Tauri npm packages match their Rust crates (`--versions-only` runs just this)                                                                                                                                                                                                                                                      |
| Changelog                     | A dated `## [X.Y.Z] - YYYY-MM-DD` section; stale `[Unreleased]` items and leftover `docs/changes/` fragments are warnings                                                                                                                                                                                                                                                |
| Unit tests, coverage, quality | `pnpm test`, `cargo test --workspace`, the [coverage ratchet](testing/coverage.md#coverage-ratchet) and `scripts/check.sh`                                                                                                                                                                                                                                               |
| Git state                     | A clean tree on `main` or `release/*` that contains `origin/main` (`scripts/internal/release-main-ancestry.mjs`; otherwise the release PR into `main` conflicts, so merge `main` back into `develop` first)                                                                                                                                                              |
| Integration / system tests    | The [release integration gate](#release-integration-gate), run locally: green Release Candidate, Update Rehearsal, Code Quality, Build, Dev Build and Security Audit runs on `HEAD`. Needs `gh`, logged in, and `HEAD` pushed. On failure it prints the exact `gh workflow run … --ref …` commands                                                                       |
| TODO/FIXME/HACK markers       | No comment marker in shipped source (`src`, `app/src-tauri/src`, `crates/core/src`, `crates/agent/src`, `crates/plugin-api/src`, `crates/rdp-sidecar/src`) unless it is listed, with a reason, in [`scripts/internal/release-marker-allowlist.json`](../scripts/internal/release-marker-allowlist.json). An allowlist entry that no longer matches any marker also fails |
| Bundle build + smoke test     | `scripts/build.sh` (`build.cmd`) builds the real installer, which must exist, and `scripts/smoke-test.sh` (`smoke-test.cmd`) launches the built app from it. Needs a desktop session (headless Linux uses `xvfb-run` if installed), and no other termiHub instance may be running, because the smoke test refuses to share one                                           |

**Why integration tests are checked in CI, not run locally.** The integration lanes need
the Docker fixtures, a real display and a quiet machine. On macOS the container VMs pin the
CPU and stall the WKWebView, so a local run is flaky and would make the release gate flaky
too. The Release Candidate run covers all three platforms on one exact commit, and the
Release workflow enforces the same gate at tag time. release-check reuses
[`release-integration-gate.mjs`](../scripts/internal/release-integration-gate.mjs), so the
two cannot disagree. Running release-check first means you learn about a missing or red
lane before you tag, not after.

**Re-running one gate.** `--only integration`, `--only markers` or `--only bundle` runs just
that gate and prints the summary, which is quicker than a full run after you fix one thing.
The Windows half of these gates is executed in CI by
[Release Check (Windows .cmd)](../.github/workflows/release-check-cmd.yml) whenever
a push to `develop` changes `scripts/release-check*`, `scripts/internal/release-*` or the
harness: it drives
`release-check.cmd --only <section>` through each pass and fail case. That push run uses stub
`build.cmd` / `smoke-test.cmd`; dispatch the workflow on your branch to grade it before merging,
or to run the real bundle build + smoke test.

### Version Bump

Update the version number in all seven locations:

1. **`package.json`** — `"version": "X.Y.Z"`
2. **`app/src-tauri/Cargo.toml`** — `version = "X.Y.Z"`
3. **`app/src-tauri/tauri.conf.json`** — `"version": "X.Y.Z"`
4. **`crates/agent/Cargo.toml`** — `version = "X.Y.Z"`
5. **`crates/core/Cargo.toml`** — `version = "X.Y.Z"`
6. **`crates/plugin-runner/Cargo.toml`** — `version = "X.Y.Z"` (bundled as a sidecar; reports its
   version to the host at runtime)
7. **`crates/rdp-sidecar/Cargo.toml`** — `version = "X.Y.Z"` (bundled as a sidecar)

Then refresh both lockfiles so the release builds (which pass `--locked`) accept the new
versions. The RDP sidecar is outside the workspace and has its own `crates/rdp-sidecar/Cargo.lock`,
which also records `termihub-core`:

```bash
cargo update --workspace
cargo update --workspace --manifest-path crates/rdp-sidecar/Cargo.toml
```

**`crates/plugin-api/Cargo.toml` is not bumped.** It is the native-plugin ABI crate and is
independently versioned on purpose: its compatibility promise is
`CURRENT_PLUGIN_ABI_VERSION`, not the app version (see the comment in its manifest). The version check prints its
version for the record but never compares it.

Check them before tagging with `./scripts/release-check.sh --versions-only --expect-version X.Y.Z`
— the same check the Release workflow runs as its first gate.

The version check runs in two places:

- **On every PR** that touches a version file or lockfile, `release-check.sh --versions-only`
  runs. The frontend and Rust areas (all version files except `crates/rdp-sidecar/Cargo.toml`,
  plus `Cargo.lock` and `pnpm-lock.yaml`) run it in the `Frontend Code Quality` job. The
  sidecar area (`crates/rdp-sidecar/Cargo.toml` and `crates/rdp-sidecar/Cargo.lock`) runs it in the
  `RDP Sidecar Quality` job, without the npm install. A PR whose version sources
  disagree, or whose `@tauri-apps/*` npm packages drift from their Rust crates on
  major/minor, fails there and blocks the PR Gate. That PR check has no tag, so it cannot
  compare against one.
- **On the tag push**, the Release workflow's `Verify Version` job runs the same script with
  `--expect-version <tag>`. Every build job lists it in its `needs:`, so a tag that disagrees
  with the in-repo version fails before anything is built or published.
  [`release-version-gate.test.mjs`](../scripts/internal/release-version-gate.test.mjs)
  checks this wiring.

Use [Semantic Versioning](https://semver.org/):

- **MAJOR** (X): Breaking changes
- **MINOR** (Y): New features, backwards-compatible
- **PATCH** (Z): Bug fixes, backwards-compatible

### Finalize Changelog

Releases are where the change fragments in `docs/changes/` (see
[`docs/changes/README.md`](changes/README.md)) become the user-facing changelog. This is a
**curation** step, not a mechanical concatenation — the released changelog should describe
the _net_ user-facing change, not the development path:

1. **Review every fragment** under `docs/changes/` (`docs/changes/*.md`, excluding
   `README.md`).
2. **Curate.** Collapse intermediate `develop`-only churn: if a feature and the fixes made
   against it before it ever shipped all land in this release, write the single net entry
   ("X added"), not the feature plus each fix. Keep a `Fixed` entry only when it fixes
   something **already released on `main`**.
3. **Write the consolidated section** into `CHANGELOG.md`, moving `[Unreleased]` down and
   adding a dated version section grouped by Keep a Changelog category:

   ```markdown
   ## [Unreleased]

   ## [X.Y.Z] - YYYY-MM-DD

   ### Added

   - ...

   ### Fixed

   - ...
   ```

   For v0.1.0, `CHANGELOG.md` already holds a `## [0.1.0] - Unreleased` section: merge the
   curated entries into it and replace `Unreleased` with the tag date. `release-check.sh`
   fails until the heading carries a real `YYYY-MM-DD` date.

4. **Delete the consumed fragments** so `docs/changes/` holds only `README.md`:

   ```bash
   git rm -r -q -- "docs/changes" ":(exclude)docs/changes/README.md"
   ```

   The quoted pathspecs reach git unexpanded in every shell (bash, zsh, fish, PowerShell),
   so the README survives. Do not use a `docs/changes/**/*.md` glob: zsh expands it to
   include `docs/changes/README.md`. `release-cut.sh prepare` refuses a develop without
   the README.

   `./scripts/release-check.sh` warns if any unconsolidated fragments remain.

### Commit, Tag, and Push

```bash
# Commit the version bump and changelog (all seven version files + CHANGELOG)
git add package.json app/src-tauri/Cargo.toml app/src-tauri/tauri.conf.json crates/agent/Cargo.toml \
  crates/core/Cargo.toml crates/plugin-runner/Cargo.toml crates/rdp-sidecar/Cargo.toml crates/rdp-sidecar/Cargo.lock \
  Cargo.lock CHANGELOG.md
git commit -m "chore: release vX.Y.Z"

# Push the release branch, open the PR into main and merge it with a merge commit
git push -u origin chore/release-X.Y.Z
gh pr create --base main
gh pr merge <PR> --merge

# Tag the merge commit on main and push only the tag
git tag -a vX.Y.Z <merge-sha> -m "Release vX.Y.Z"
git push origin vX.Y.Z
```

Pushing the `vX.Y.Z` tag triggers the [Release workflow](../.github/workflows/release.yml), which will:

1. Refuse to start if the tag does not match every version source above or the Tauri
   npm packages have drifted from their Rust crates (`release-check.sh --versions-only`),
   if the full integration lanes have not passed on the tagged commit (the
   [release integration gate](#release-integration-gate)), if the
   [agent update signing key](#agent-update-signing-key) is not configured, or if the tag
   cannot be mapped to a [Windows MSI version](#prerelease-tags-and-the-windows-msi-version)
2. Create a **draft** GitHub Release with notes extracted from `CHANGELOG.md`
   (`scripts/internal/release-draft.sh`); nobody sees it until step 7
3. Build platform-specific installers (macOS .dmg, Windows .msi, Linux .AppImage + .deb).
   The macOS legs re-sign the app with the [macOS signing identity](#macos-signing-identity)
   (ad hoc until it is set up) and swap it back into Tauri's own DMG, so the
   drag-to-install `Applications` link and volume layout are kept
   (`scripts/internal/macos-dmg-layout.sh`). The build jobs hold a read-only token and
   hand their outputs on as workflow artifacts; `check-release-assets` checks the full set
4. Upload all artifacts to the draft release from small write-scoped jobs that check
   nothing out and run no dependency code, each agent binary with a `.sha256`
   checksum and a `.sig` update signature. Every upload replaces an existing asset of the
   same name (`--clobber`), so `gh run rerun <run-id> --failed` can finish a leg that
   failed after uploading
5. Attest build provenance for every installer, agent binary and SBOM, and publish
   CycloneDX SBOMs (see [Verifying release artifacts](#verifying-release-artifacts))
   plus the generated third-party license notices, which every installer also bundles
   (see [Licensing](licensing.md#generated-third-party-notices))
6. Verify the complete asset set, including SBOMs and a valid attestation on every artifact
   (`verify-release`) — a release missing either fails here and stays a draft
7. Publish the draft (`publish-release`), still not marked latest
8. Install and launch the published artifacts on every platform (the
   [install smokes](#release-install-smokes)) — a release that does not install or launch
   fails here
9. Mark a stable release as GitHub's **Latest release** (`mark-latest`), only after
   `verify-release` and every install smoke pass

#### Release dry run

To exercise the release build without publishing anything, dispatch the workflow on a
branch:

```bash
gh workflow run release.yml --ref <branch> -f dry_run=true
```

A dispatched run is always a dry run. It runs the version and supply-chain gates, builds
every installer and agent binary and the license notices under the stand-in version
`0.0.0-dryrun`, and checks the full asset set (`check-release-assets`, with a table of
names, sizes and SHA-256 digests in the job summary). It creates no tag or release:
`create-release` runs only on a tag push and every job that holds a write token needs
it, so none of them starts. The integration-lane gate and the coverage summary are
skipped, and the Windows MSI version is mapped from the in-repo version.
After `check-release-assets`, the dry run also installs and launches its own artifacts
through all five [install smokes](#release-install-smokes), including the nested
per-machine LPAC check (the `Install smoke - … (dry run)` jobs). They run in
artifact mode: each takes its installers and agent binaries from the run's
`release-app-*` / `release-agent-*` workflow artifacts instead of a published release,
checks the binaries report the in-repo version (the asset names carry `0.0.0-dryrun`),
and skips only `gh attestation verify` with a notice, since a dry run attests nothing.
Their tokens are read-only and nothing that publishes needs them, so `mark-latest` stays
tag-only.
The macOS bundles go through the same four signing phases as a tag build
([macOS Signing Identity](#macos-signing-identity)), so `sign-macos-helpers` and `sign-macos-app`
run in the `macos-signing` environment: a deployment-branch rule there must allow the dispatched
branch.
`workflow-token-hygiene.test.mjs` pins this.

There is no `latest` git tag. The desktop update check, the in-app updater
(`releases/latest/download/latest.json`) and the agent self-updater follow GitHub's own
"Latest release" marker through the `releases/latest` API, as do
`releases/latest/download/…` links. GitHub never points that marker at a prerelease, and
while a repository has no stable release at all, `releases/latest` answers 404 and every
update check fails. So **a plain `vX.Y.Z` tag is a stable release**: `mark-latest`
promotes it to "Latest" once `verify-release` and the install smokes pass, and update
checks and the updaters then offer it. v0.x ships
this way, titled "termiHub vX.Y.Z — Public Beta". A tag with a semver prerelease suffix
(`vX.Y.Z-beta.1`, `vX.Y.Z-rc.1`) is always a prerelease, never offered as an update. To
publish a plain tag as a prerelease after all, set the `TERMIHUB_STABLE_RELEASE`
repository variable to `false` before pushing the tag (and delete it afterwards); any value
other than `true`, `false` or unset fails the release. The rule lives in
[`release-channel.sh`](../scripts/internal/release-channel.sh), which both release.yml and
`release-cut.sh` call; `release-cut.sh prepare` and `gate` print the channel and warn when
the tag would be a prerelease. `release-channel.test.mjs` pins it.

### Prerelease tags and the Windows MSI version

The only supported tag shapes are `vX.Y.Z`, `vX.Y.Z-beta.N` and `vX.Y.Z-rc.N`. A Windows
MSI version must be numeric (`major.minor.patch.revision`, with major and minor at most
255 and patch and revision at most 65535), and Tauri's WiX bundler rejects a semver
prerelease such as `0.2.0-beta.1`. So the Windows leg of the Release workflow maps every
tag to a numeric MSI version with
[`scripts/internal/msi-version.mjs`](../scripts/internal/msi-version.mjs) and passes it as
`bundle.windows.wix.version` in a generated `--config` fragment:

| Tag             | MSI version         | Range of `N` |
| --------------- | ------------------- | ------------ |
| `vX.Y.Z-beta.N` | `X.Y.Z.(10000 + N)` | 0–9999       |
| `vX.Y.Z-rc.N`   | `X.Y.Z.(20000 + N)` | 0–9999       |
| `vX.Y.Z`        | `X.Y.Z.30000`       | —            |

The mapping is unique and orders beta < rc < final < the next patch. The final release
gets a revision too: without one, its MSI version would be `X.Y.Z.0`, below its own
prereleases. Windows Installer ignores the fourth field when it looks for an installed
copy to upgrade, but Tauri's `MajorUpgrade` either allows downgrades (`allowDowngrades`,
the default) or same-version upgrades, so installing an rc over a beta, or the final
release over an rc, replaces the earlier install rather than adding a second one. The
installer file name and the app's own version still use the tag version. The NSIS
`-setup.exe` accepts semver prereleases and is not affected.

**Verify Version** runs `msi-version.mjs --check` on the tag, so an unsupported tag
(`-alpha.1`, a numeric-only `-1`, build metadata, `beta.N` above 9999, or a version over
the WiX limits) fails before the GitHub release is created. Check a tag locally first:

```bash
node scripts/internal/msi-version.mjs 0.2.0-beta.1   # prints 0.2.0.10001
node scripts/internal/msi-version.mjs --check v0.2.0-alpha.1 || echo "unsupported tag"
```

#### Prerelease MSI dry run

The [release dry run](#release-dry-run) maps the in-repo `X.Y.Z`, so it never builds an MSI
from a prerelease version. The **Release MSI Prerelease Dry Run** workflow
(`release-msi-prerelease.yml`) does, on `windows-latest`:

```bash
gh workflow run release-msi-prerelease.yml --ref <branch>                        # 0.0.0-beta.1
gh workflow run release-msi-prerelease.yml --ref <branch> -f version=0.2.0-rc.3
```

It sets all seven version sources to the given `-beta.N` or `-rc.N` version on a scratch
tree and confirms them with `release-check.sh --versions-only --expect-version`. It then
generates the `wix.version` fragment through the same composite action that the Release
workflow's Windows leg uses (`.github/actions/msi-version-fragment`), runs
`tauri build --bundles msi`, and fails unless the MSI's `ProductVersion` equals the mapped
version (`scripts/internal/msi-product-version.ps1`). The job summary shows the version
pair and the MSI name.

It publishes nothing. The token is read-only and the workflow uses no secrets, creates no
tag or release, and uploads no artifact. It skips the sidecar and license-notices bundle
fragments, which do not affect the MSI version. Besides manual dispatch, the workflow runs
on every push to `develop` that changes the mapping script, the composite action, the
assertion script or the workflow itself. Before tagging the first `-beta.N` or `-rc.N`,
check that its most recent run passed.

### Release integration gate

Per-PR CI is the [lean lane](#ci-lanes-what-a-green-pr-proves-and-what-it-does-not): it
never runs the bridge integration lane, the agent Docker suites or the Docker fixture lane.
The full lanes run nightly, but a nightly grades a branch _tip_, not the commit you tag. So
**a release is never cut on per-PR green alone**: the Release workflow's first job, **Verify
Integration Lanes**, runs
[`scripts/internal/release-integration-gate.mjs`](../scripts/internal/release-integration-gate.mjs)
and refuses to publish unless the **newest** run of each of these is green on the tag's
exact commit:

| Required run                                                                                   | Event               | What it covers                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Release Candidate: Full Integration](../.github/workflows/release-candidate.yml)              | `workflow_dispatch` | `system-integration.yml` (bridge integration lane on Linux/macOS/Windows, display-critical grades, agent Docker suites, linux-arm64 core + agent tests) + `integration-fixtures.yml` (no path filter) + the linux-arm64 install smoke against arm64 packages built from the commit in the same run + `product-run-windows.yml` (the unattended Windows product run, built from the commit) |
| [Code Quality](../.github/workflows/code-quality.yml) (post-merge push run on that commit)     | `push`              | the full three-OS test matrix, **Rust Code Quality (Windows)** and **Agent Live Tests (Windows, serial)**                                                                                                                                                                                                                                                                                  |
| [Dev Build](../.github/workflows/dev-build.yml) (post-merge push run on that commit)           | `push`              | the full app build on all five platforms plus all seven agent binaries, incl. Windows x64 and ARM64                                                                                                                                                                                                                                                                                        |
| [Security Audit](../.github/workflows/security-audit.yml) (post-merge push run on that commit) | `push`              | cargo audit/deny, the pnpm production and full-tree audits, the pnpm-overrides check and the third-party notices gate                                                                                                                                                                                                                                                                      |
| [Build](../.github/workflows/build.yml) (post-merge push run on that commit)                   | `push`              | the Linux release compile and Vite production bundle plus its release-binary guards: plugin-runner digest, no test-bridge code, shell-integration CLI smoke                                                                                                                                                                                                                                |
| [Update Rehearsal](../.github/workflows/update-rehearsal.yml)                                  | `workflow_dispatch` | the in-app updater end to end with a throw-away key: a tampered update is refused and a signed one installs in place (AppImage, macOS `.app`, Windows MSI). It has no push trigger on `main`, so it is dispatched on the release ref like the candidate                                                                                                                                    |

The newest run decides, so a later red re-run outranks an earlier green one. A run that is
still in progress fails the gate too.

Dev Build is `cancel-in-progress`, so when a newer push lands on the branch before it
finishes, the release commit's run concludes `cancelled` and blocks the gate. Code Quality,
Security Audit and Build never cancel a running push run, but a pending one that a newer
push replaces concludes `cancelled` too. Re-run a
cancelled run (`gh run rerun <run id>`) and wait for green. A _failed_ Dev Build is a broken
full build on the release commit: fix it and re-tag.

On `develop`, Dev Build also builds the app with the test bridge (job **Test App**,
`test-app-build`) when a push changed app or test code, and stages it as the workflow
artifact `test-app-linux-x64` for the
[post-merge smoke](testing/ci.md#post-merge-smoke) and the
[product run](testing/product-run.md#product-run-in-ci). It is never a release asset:
Publish Dev Release does not wait for it, downloads only the `app-*` and `agent-*`
artifacts, and `dev-release-publish.sh` refuses any file that is not a dev installer or an
agent binary. A failed Test App job still fails the Dev Build run.

Only Dev Build's last job, **Publish Dev Release**, touches the rolling `dev-latest` /
`dev-develop-latest` release, and only after every build job succeeded and every required
artifact is present. It stages the new assets in a draft release, verifies the
upload, then swaps the draft in for the old release, so a failed build or a failed upload
leaves the previous dev binaries downloadable (see `scripts/internal/dev-release-publish.sh`).

**Rust supply chain at tag time.** Next to the integration gate, the Release
workflow's **Verify Rust Supply Chain** job re-runs `cargo audit` and
`cargo deny check advisories bans licenses sources` (workspace and RDP sidecar, pinned tool
versions) on the tagged commit. Advisories are time-based, so an advisory published after the
Security Audit push run still blocks the release. Every build job needs it, and every release
cargo build passes `--locked`. See [Supply chain](supply-chain.md#audit-gates).

**Before tagging** (the release commit is already on `main`, so its Code Quality push run
exists), dispatch the candidate run on it and wait for it to go green:

```bash
gh workflow run release-candidate.yml --ref main
gh run watch "$(gh run list --workflow=release-candidate.yml --limit 1 --json databaseId -q '.[0].databaseId')"
```

**Rehearse it on develop.** The workflow file is on `main`, so it can be dispatched on any
branch, and a dispatch runs that branch's copy of it and of the lanes it calls. Run it on
`develop` before the release cut, so a broken lane shows up there and not inside
`release-cut.sh gate`:

```bash
gh workflow run release-candidate.yml --ref develop
```

The run grades the dispatched commit only, so `develop` may keep moving while it runs. A
develop run does not count for the release, because the release commit on `main` is a
different commit.

`./scripts/release-check.sh` runs this same gate against your checkout's `HEAD`
(`RELEASE_GATE_LOCAL=1`) and prints the dispatch command when a run is missing.

If you pushed the tag first, the release fails at **Verify Integration Lanes** with the
exact commands to run: dispatch the candidate on the tag
(`gh workflow run release-candidate.yml --ref vX.Y.Z`), then, once it is green, re-run the
release's failed jobs (`gh run rerun <run-id> --failed`). A red candidate lane is a release
blocker: fix it on a branch and re-tag. There is no bypass.

**Release coverage (advisory).** The Release Candidate run and the Release run each have
an advisory coverage job. Its job summary shows the unified coverage (unit +
integration) and the integration coverage gap for the release commit, and it uploads
a `release-coverage` artifact. It uses the release commit's Coverage push run for the
unit numbers, so when that run is missing the summary says so and prints the
`gh workflow run coverage.yml` command. It never blocks the release. See
[Testing → Release coverage summary](testing/coverage.md#release-coverage-summary-advisory).

**Integration-fixtures push path filter.** The fixture lane never runs on a PR. It runs on
pushes to `develop` that touch the code its suites drive (the `paths:` list in
[`integration-fixtures.yml`](../.github/workflows/integration-fixtures.yml), which explains
each entry); the nightly run and this gate catch everything else before it ships.

The candidate run also installs the **linux-arm64** packages before the tag ships:
its `linux-arm64-build` job builds the arm64 `.deb` and `.rpm` from the candidate commit
on `ubuntu-22.04-arm`, the same way Dev Build's linux-arm64 leg does (a `-dev.<run>`
version), and passes them as a workflow artifact to
[Release Linux arm64 Smoke](../.github/workflows/release-linux-arm64-smoke.yml) (artifact
mode, stand-in tag `dev-candidate`). It does not use a Dev Build pre-release, so a Dev Build
cancelled by a newer push does not affect it. The Release workflow runs the same smoke again
on the published tag.

### Release evidence pack

Before a release, develop is frozen on one candidate commit and twelve gates (G1–G12) are
proven on it: CI and `ci-red`, integration, the dry run's installers, the Update
Rehearsal, the product run and its UI review, supply chain, changelog, the three hands-on
sessions, the X11 sign-off and the published release.
[`release-evidence.mjs`](../scripts/internal/release-evidence.mjs) puts that proof on one
page. It is read-only:

```bash
node scripts/internal/release-evidence.mjs <sha> \
  --grades tests/system/artifacts/product-run/<run> --format html --out evidence.html
```

- Each gate lists its newest counting run with its conclusion, date and link. Runs that
  grade the commit itself (the push runs, the Release Candidate, the dry run, the Update
  Rehearsal) must be on that commit. Path-filtered or occasional lanes (Product Run,
  Vendored Forks, Coverage) may be on an earlier develop commit, and the page says how
  many commits earlier.
- For every lane the newest counting run decides, so a later red run outranks an earlier
  green one. The nightly needs its last two finished runs green on the first attempt
  (#6353).
- `--grades` takes a product run after `product-run-review.py merge`. Every graded
  surface must be at least 4. Surfaces the reviewers were not sent are counted, not failed.
- A hands-on gate (Mac, Windows, Pi and serial) passes when its session issue is closed.
  G11 reads the X11 box in the newest `chore: release v…` PR. G12 shows as waiting until
  the tag run exists.
- `--format` is `md` (the default), `html` or `json`, and output goes to stdout or
  `--out`. The exit code is 0 when no gate is red, 1 when one is, and 2 on a usage, `git`
  or `gh` error. A source `gh` cannot read, such as a workflow that is not on the default
  branch yet, shows as missing.

### Release Install Smokes

After `verify-release` and `publish-release`, the Release workflow calls five reusable workflows that install
and launch (or, for the Windows arm64 agent, execute) the just-published artifacts on
hosted runners, prereleases included. `mark-latest` needs every one of them, so a
release whose installer fails is never promoted to GitHub's **Latest release**: it stays
published but not latest (or a prerelease), and the previous latest release keeps serving
update checks. A pinned structural test,
[`release-smoke-gate.test.mjs`](../scripts/internal/release-smoke-gate.test.mjs), fails if
a smoke drops out of that gate. After fixing a flaky smoke, `gh run rerun <run-id> --failed`
re-runs it and then `mark-latest`; a real installer failure needs a fix and a new tag.
Each smoke can also be run against any published release from the Actions tab
(`workflow_dispatch` with the tag, e.g. `v0.1.0`), and each uploads its logs as a run
artifact. A dispatched [release dry run](#release-dry-run) runs all five against its own
build artifacts before any tag exists: a `workflow_call` with `artifacts: true` downloads
the calling run's workflow artifacts instead of the release assets and skips only the
attestation check. Artifact mode accepts only the dry-run tag `v0.0.0-dryrun`, plus, for
the Linux arm64 smoke, the stand-in tag `dev-candidate` that the
[Release Candidate](#release-integration-gate) passes with its own build of the candidate
commit. A tag run keeps every check:

| Workflow                                                                            | Runner(s)                                                  | What it asserts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Release Linux Smoke](../.github/workflows/release-linux-smoke.yml)                 | `ubuntu-22.04` and `ubuntu-24.04`; a `fedora:44` container | AppImage extracts and `.deb` installs; both ship a plugin runner that starts and matches the app's embedded digest (`verify-plugin-runner-bundle.sh`) and run `--version` and `scripts/smoke-test.sh` headless under Xvfb. The x64 `.rpm` installs with `dnf` on Fedora, its dependencies cover every library the app links, its sidecars match, its package metadata is termiHub's, `--version` prints the release version, and `dnf remove` leaves no packaged file behind                                                                                                                                               |
| [Release Linux arm64 Smoke](../.github/workflows/release-linux-arm64-smoke.yml)     | `ubuntu-22.04-arm` and `ubuntu-24.04-arm`                  | arm64 `.deb` installs and the `.rpm` payload extracts to an aarch64 binary; both ship a plugin runner that starts and matches the app's embedded digest and print the same `--version`; the `.deb` also runs `scripts/smoke-test.sh` and the app-log / single-instance lifecycle headless under Xvfb                                                                                                                                                                                                                                                                                                                       |
| [Release macOS Smoke](../.github/workflows/release-macos-smoke.yml)                 | `macos-latest` (arm64), `macos-15-intel` (x64)             | Both DMGs carry valid provenance, mount, and hold a consistently ad-hoc-signed `termiHub.app` (`codesign --verify --deep --strict`; `spctl` is advisory for the unsigned beta) of the release version and the runner's native architecture, whose bundled plugin runner starts and matches the app's embedded digest; `--version` prints the release version; the launched app's frontend reaches the backend over IPC and the app stays alive; the matching agent binary passes its checksum and `--version`                                                                                                              |
| [Release Windows Smoke](../.github/workflows/release-windows-smoke.yml)             | `windows-latest`                                           | The MSI carries valid provenance, installs silently, registers its uninstall entry with exactly the MSI version `msi-version.mjs` maps the tag to (the MSI's ProductVersion is checked against it first), and installs `termihub.exe` + the RDP helper + a plugin runner that starts without the VC++ redistributable and matches the app's embedded digest; `--version` prints the release version; the launched app's frontend reaches the backend over IPC and the app stays alive; the agent binary passes its checksum and `--version`; a silent uninstall removes the entry and binaries (msiexec logs are uploaded) |
| [Release Windows arm64 Smoke](../.github/workflows/release-windows-arm64-smoke.yml) | `windows-11-arm`                                           | The cross-compiled `termihub-agent-windows-arm64.exe` passes its `.sha256` checksum and provenance, is a native ARM64 binary (PE machine `0xAA64`) on an ARM64 runner, and `--version` prints the release version                                                                                                                                                                                                                                                                                                                                                                                                          |

The Linux x64, macOS and Windows x64 smokes also grade these on the shipped artifacts:

- **App icon.** The bundle's icons are byte-identical to `app/src-tauri/icons`:
  the macOS `.icns`, the Linux hicolor PNGs and AppImage `.DirIcon`
  ([`release-smoke-bundle-icon.sh`](../scripts/internal/release-smoke-bundle-icon.sh)),
  and every image of `icon.ico` embedded in `termihub.exe`
  ([`release-smoke-exe-icon.ps1`](../scripts/internal/release-smoke-exe-icon.ps1)); the
  running window carries an icon (X11 `_NET_WM_ICON`, Windows `WM_GETICON`).
- **Single instance.** In the lifecycle smoke, a bare relaunch exits and
  leaves the first instance running, and on macOS and Windows it restores the minimised
  window; a portable copy launched twice is refused with its "already running" dialog
  naming the data folder, exits 1 once the dialog is dismissed, and leaves the first copy
  running.
- **Production CSP.** The log of both lifecycle runs holds no
  `[csp] violation:` line (the frontend's CSP reporter logs each blocked resource at WARN).
- **Gatekeeper (macOS).** [`release-smoke-gatekeeper.sh`](../scripts/internal/release-smoke-gatekeeper.sh)
  quarantines the DMG like a browser download, checks the drag-installed app stays
  quarantined, is not "damaged" and is rejected by `spctl`, clears it with the install guide's
  `xattr -dr com.apple.quarantine`, then starts it through LaunchServices.
- **Uninstall (Windows).** The Start menu shortcut points at the installed exe and is
  gone after the silent uninstall, with the uninstall entry and the binaries.
- **Real input.** [`release-smoke-scenario.py`](../scripts/internal/release-smoke-scenario.py)
  launches the installed app (the `.deb` on both Linux arches, the MSI's exe, the DMG's
  app) with a scratch profile and drives it with real OS input aimed at its pid
  (`os_input`: xdotool under Xvfb + openbox, SendInput, CGEventPostToPid). It opens a
  local terminal by its shortcut, types an `echo` of a nonce into a file and reads the
  file back, opens Settings by its shortcut (seen through the
  `[settings] settings view shown` log line), and closes the app. Any `[csp] violation:`
  or `[unhandled]` frontend-error line in the run's log fails it. A macOS runner without
  the Accessibility grant skips with a `::notice::` that names the reason. Linux and
  Windows always require the scenario to run.
- **Uninstall (Linux `.deb`).** [`release-smoke-deb-uninstall.sh`](../scripts/internal/release-smoke-deb-uninstall.sh)
  removes and then purges the `.deb`. Every file `dpkg -L` listed must be gone,
  `termihub` must be off `PATH`, and dpkg must no longer know the package. Sentinels
  seeded in the user's config and data directories, and the app log, must survive. The
  arm64 `.rpm` is only extracted, never installed, so there is nothing to remove. The x64
  `.rpm` is installed on Fedora and removed with `dnf remove`, which must leave none of
  the files `rpm -ql` listed.

These checks act only on processes the smoke launched (by pid or window handle), never
on an app by name. The smokes still belong on CI runners: on a machine where termiHub is
running, its single-instance lock would hand a release launch to that app.

The Intel macOS leg is the only place the cross-compiled `macos-x64` DMG is ever
executed, so treat a red Release macOS Smoke as a broken release, not a flake. Likewise,
Release Windows arm64 Smoke is the only place the cross-compiled Windows arm64 agent
is ever executed.

Release Windows Smoke also calls
[Plugin LPAC (per-machine install)](../.github/workflows/plugin-lpac-per-machine.yml):
on its own runner it installs the same MSI per-machine, creates a throw-away
standard user and, as that user, loads the echo-backend example through the installed
plugin runner in its Less-Privileged AppContainer. A standard user cannot re-ACL
`C:\Program Files\termiHub`, so this is the only place the runner is proven to start
through the install folder's inherited "ALL RESTRICTED APPLICATION PACKAGES" entry.

### Post-Release Verification

After the workflow completes, run the first-hour checks:

```bash
scripts/internal/release-cut.sh verify X.Y.Z
```

It is read-only
([`release-verify.mjs`](../scripts/internal/release-verify.mjs)) and checks everything users
and installed copies get. It confirms that:

- the Release run is green;
- `vX.Y.Z` is published, is not a prerelease and has notes;
- every asset that Verify Release Assets expects is attached;
- each agent binary matches its `.sha256`;
- `latest.json` covers every updater target, and each signature verifies against the updater
  key and is bound to `X.Y.Z`;
- every asset passes `gh attestation verify` for `release.yml` at `refs/tags/vX.Y.Z`;
- `releases/latest` is `vX.Y.Z`, and the updater endpoint serves the release's `latest.json`.

The attestation check downloads every asset, about 600 MB. Use `--attestations installers` to
check only the installers and agents.

Then:

- [ ] `release-cut.sh verify X.Y.Z` passes
- [ ] Read the release notes on the [Releases page](https://github.com/armaxri/termiHub/releases)
- [ ] Download and smoke-test at least one artifact on your platform
- [ ] Let one installed older copy update itself through
      **Settings ▸ Updates ▸ Download and install**
- [ ] **Merge `main` back into `develop`**: `scripts/internal/release-cut.sh backmerge X.Y.Z`
      opens the PR; merge it with a merge commit (`gh pr merge <PR> --merge`), never squash
      or rebase. Without it `develop` keeps `## [X.Y.Z] - Unreleased`, and the next
      `release-cut.sh prepare` (a security fix, say) refuses on ancestry when speed matters
- [ ] After the back-merge, `CHANGELOG.md` on `develop` shows `## [X.Y.Z] - YYYY-MM-DD` under an
      empty `## [Unreleased]` heading: that is the open state of the next cycle. New work
      keeps going into `docs/changes/` fragments, never into `CHANGELOG.md`
- [ ] If `main`'s pending required checks were applied for this release, promote them in
      `.github/branch-protection.json` (see [Required checks per branch](#required-checks-per-branch))

### Verifying Release Artifacts

The release workflow adds these supply-chain records to every release:

- **Build provenance attestations.** `actions/attest-build-provenance` signs (keyless,
  Sigstore) a SLSA provenance statement for every published installer (`.dmg`, `.msi`,
  `.AppImage`, `.deb`, `.rpm`), every agent binary, every SBOM and every debug-symbols
  archive, binding its SHA-256 to the
  release workflow run, commit and tag. The agent `.sha256` / `.sig` sidecars are not
  attested — both derive from the binary's digest, which the attestation already covers.
  Anyone can verify a download with the GitHub CLI:

  ```bash
  gh attestation verify <file> --repo armaxri/termiHub
  # stricter: pin the signing workflow and the release tag
  gh attestation verify <file> --repo armaxri/termiHub \
    --signer-workflow armaxri/termiHub/.github/workflows/release.yml \
    --source-ref refs/tags/vX.Y.Z
  ```

  The `verify-release` job runs the stricter form against every published artifact, so a
  release is never marked complete with an unattested asset.

- **SBOMs (CycloneDX JSON).** Attached to each release as:

  | Asset                                      | Covers                                           | Generator                                 |
  | ------------------------------------------ | ------------------------------------------------ | ----------------------------------------- |
  | `termiHub-X.Y.Z-sbom-desktop.cdx.json`     | Desktop app (`src-tauri` + its workspace crates) | `cargo-cyclonedx` (`--target all`)        |
  | `termiHub-X.Y.Z-sbom-agent.cdx.json`       | Remote agent                                     | `cargo-cyclonedx` (`--target all`)        |
  | `termiHub-X.Y.Z-sbom-rdp-sidecar.cdx.json` | RDP sidecar (own `Cargo.lock`)                   | `cargo-cyclonedx` (`--target all`)        |
  | `termiHub-X.Y.Z-sbom-frontend.cdx.json`    | Production npm dependencies bundled by Vite      | `@cyclonedx/cyclonedx-npm` (`--omit dev`) |

  Feed them to a scanner (e.g. `grype sbom:termiHub-X.Y.Z-sbom-desktop.cdx.json`) for
  vulnerability response. The frontend SBOM is generated from a `node-linker=hoisted` install
  of the frozen lockfile because `cyclonedx-npm` cannot read pnpm's symlinked store; the job
  fails if any direct production dependency is missing from it. Both generators are pinned
  (`cargo-cyclonedx` by version, `@cyclonedx/cyclonedx-npm` as an exact devDependency in
  `pnpm-lock.yaml`, run with `pnpm exec`, never `npx`) and run in a read-only job; a separate
  job with no checkout and no third-party code attests and uploads them
  .

- **Third-party license notices.** `termiHub-X.Y.Z-THIRD_PARTY_NOTICES.txt` holds the full
  license text of every Rust crate and npm production package shipped in the desktop app,
  the agent and the RDP sidecar (the same file every installer bundles for **About →
  Third-party licenses**). Regenerate it with `pnpm notices:generate`; see
  [Licensing → Generated third-party notices](licensing.md#generated-third-party-notices).

To reproduce the SBOMs locally (no build needed; generated files land next to each crate):

```bash
cargo cyclonedx --format json --spec-version 1.5 --target all --override-filename sbom
cargo cyclonedx --manifest-path crates/rdp-sidecar/Cargo.toml --format json --spec-version 1.5 \
  --target all --override-filename sbom
# frontend, in a scratch copy of package.json + pnpm-lock.yaml (needs a hoisted tree)
pnpm install --frozen-lockfile --ignore-scripts --config.node-linker=hoisted
pnpm exec cyclonedx-npm --ignore-npm-errors --omit dev --spec-version 1.6 \
  --output-format JSON --output-file sbom-frontend.cdx.json
```

### Symbolizing a Crash Report

Release binaries keep their symbol table (so a crash report names functions) but
ship **no** debug info: the source-line tables live in separate release assets, so the
installers do not grow. Every
release carries one archive per desktop platform and per agent binary:

| Asset                                                    | Contains                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------- |
| `termiHub-X.Y.Z-debug-symbols-desktop-<platform>.tar.gz` | `termihub`, `termihub-rdp-helper`, `termihub-plugin-runner`   |
| `termiHub-X.Y.Z-debug-symbols-agent-<platform>.tar.gz`   | `termihub-agent` (`linux-x64`, `macos-arm64`, `windows-x64`…) |

Each archive holds the symbol files (`.dSYM` on macOS, `.debug` on Linux, `.pdb` on
Windows) and a `SYMBOLS.txt` manifest with the release version, the git commit and each
binary's **build id**. The release workflow verifies every symbol file against the binary
actually shipped (inside the installer for the desktop) before anything is published, and
`check-release-assets` re-checks every archive.

A crash report (`crash-reports/crash-*.txt`) gives you four things to symbolize it:

```text
version:   0.2.0
commit:    663465d52
image:     base 0x0000000102b40000, uuid 4C4C44A3-5555-3144-A1B2-0123456789AB
backtrace:
   1:        0x102b59a84 - <termihub_core[…]::diagnostics::crash_report::CrashDetails>::capture
  14:        0x18300af14 - <unknown>
modules:   412 loaded (base, size, name, build id; * = holds a backtrace frame)
* 0x0000000102b40000 0x0018c000 termihub uuid 4C4C44A3-5555-3144-A1B2-0123456789AB
  0x0000000182fa9000 0x0003c2b0 libsystem_kernel.dylib uuid FCA53B98-…
* 0x0000000182fe6000 0x0002d5a0 libsystem_pthread.dylib uuid 1F8B2C3D-…
```

- `image:` is where the module was loaded (ASLR) and its build id: `uuid …` (macOS,
  `dwarfdump --uuid`), `build-id …` (Linux, `readelf -n`; the hex is grouped by 8 so the
  report's redaction keeps it, drop the spaces to compare) or `pdb <GUID> age <N>`
  (Windows).
- Every backtrace frame starts with its instruction address.
- `modules:` lists every image loaded into the process
  , sorted by base: base (same
  meaning as on the `image:` line), size, file name (never a directory, so no home path)
  and build id. An address belongs to the module whose `base <= address < base + size`;
  `address - base` is its offset into that module. Modules holding at least one backtrace
  frame are marked `*`. The section is capped (1024 modules, 64 KiB); when a process has
  more, the `*` modules are kept first and a final line counts the omitted ones. The size
  is the `__TEXT` segment on macOS, the end of the last loaded segment on Linux and
  `SizeOfImage` on Windows.

Download the archive for the report's version, platform and app, unpack it, and confirm
the build id with `node scripts/internal/debug-symbols.mjs id <symbol file>` (or the
platform tool) before trusting any line number. Then resolve an address:

```bash
# macOS: atos takes the load address directly
tar -xzf termiHub-0.2.0-debug-symbols-desktop-macos-arm64.tar.gz -C syms
atos -o syms/termihub.dSYM/Contents/Resources/DWARF/* -l 0x0000000102b40000 0x102b59a84

# Linux: subtract the base (the load bias) and look the offset up in the .debug file
tar -xzf termiHub-0.2.0-debug-symbols-desktop-linux-x64.tar.gz -C syms
addr2line -f -C -i -e syms/termihub.debug $(printf '0x%x' $((0x7f1a2b459a84 - 0x7f1a2b400000)))

# Windows: the frame's RVA is address - base; resolve it against the PDB, e.g. with
# llvm-symbolizer (put termihub.exe from the installer next to termihub.pdb) at the
# image's preferred base (0x140000000 for x64):
llvm-symbolizer --obj=termihub.exe $(printf '0x%x' $((0x140000000 + 0x7ff6a1b39a84 - 0x7ff6a1b20000)))
```

A frame outside termiHub's own binary (`<unknown>`, or a system function name without a
line) belongs to whichever `modules:` entry contains its address. Symbolize it the same way,
with that module's base, against **that** module's symbols once its build id matches: the
OS vendor's (on macOS, `atos` against the library on a machine with the same OS build; on
Linux, the distribution's `-dbgsym` / debuginfod package for the listed `build-id`; on
Windows, the Microsoft symbol server for the listed `pdb … age …`) or a native plugin's own
debug files. Even without symbols, module plus offset says which library a crash happened
in:

```bash
# 0x18300af14 lies in libsystem_pthread.dylib (base 0x0000000182fe6000)
atos -o /usr/lib/system/libsystem_pthread.dylib -l 0x0000000182fe6000 0x18300af14
```

A frame's address is a return address, so subtract 1 when a line looks one statement too
late. `scripts/internal/check-release-crash-symbols.sh` runs exactly this flow on a
forced panic (Linux `addr2line`, macOS `atos`, Windows `llvm-symbolizer` against the
`.pdb`) in the Agent workflow (agent.yml), on every push to `develop` or `main` that
touches its path filter.

How the symbols are produced (release.yml, `debug = "line-tables-only"` in the root
`Cargo.toml`): macOS builds use `split-debuginfo = "packed"` (rustc runs `dsymutil`);
Windows builds use `strip = "none"` so the MSVC linker writes the `.pdb`; Linux builds use
`strip = "none"` and `scripts/internal/debug-symbols.mjs stage` splits the DWARF into a
`.debug` file with `objcopy` before anything is bundled (via Tauri's
`build.beforeBundleCommand` for the desktop binary).

### Agent Update Signing Key

A release-built agent only applies a self-update (GitHub-fetched or desktop-pushed via
`agent.request_update`) whose binary carries a valid Ed25519 signature from the termiHub
release key, and a
release desktop deploys an agent binary on **any** path — immediate install over SSH, the
Windows fallback, and the coordinated push — only when that signature verifies. The public half is compiled into
the agent and the desktop (via `termihub-core`) from
[`crates/agent/keys/update-signing.pub.pem`](../crates/agent/keys/update-signing.pub.pem); the private
half exists **only** as a GitHub Actions secret (`AGENT_UPDATE_SIGNING_KEY`, or
`AGENT_UPDATE_SIGNING_KEY_NEXT` after a [rotation](#agent-update-signing-key)).

Dev builds use a **separate dev key** so that a develop build can never pass for a release:

| Channel     | Builds                                            | Signed with (secret)           | Trusts                  |
| ----------- | ------------------------------------------------- | ------------------------------ | ----------------------- |
| **Release** | `release.yml` tags; local release-profile builds  | `AGENT_UPDATE_SIGNING_KEY`     | release key only        |
| **Dev**     | `dev-build.yml` (`X.Y.Z-dev.<run>`); debug builds | `AGENT_UPDATE_DEV_SIGNING_KEY` | dev key and release key |

The dev public key lives in
[`crates/agent/keys/update-signing-dev.pub.pem`](../crates/agent/keys/update-signing-dev.pub.pem).
`dev-build.yml` stamps `-dev.<run>` into the agent and desktop crate versions
(`scripts/internal/dev-build-version.mjs`) before it compiles them, and signs the dev agents
with the dev key. A build picks its channel from its profile and that version suffix. The
desktop caches agent binaries per channel (`agent-binaries/release/<version>/` and
`agent-binaries/dev-<branch>-latest/<version>/`), so a dev desktop never feeds a release
desktop's cache on the same machine.

```mermaid
flowchart LR
    K["setup-agent-signing-key.sh<br/>(maintainer, once)"] -->|public key| P[crates/agent/keys/update-signing.pub.pem]
    K -->|private key, stdin| S[(secret AGENT_UPDATE_SIGNING_KEY)]
    P -->|include_str! via termihub-core| A[agent binary]
    P -->|include_str! via termihub-core| D[desktop]
    S --> R[release.yml sign-agent-binaries]
    R -->|"&lt;asset&gt;.sig"| G[GitHub Release]
    G -->|binary + .sha256 + .sig| D2[desktop verifies before deploy]
    G -->|binary + .sha256 + .sig| A2[running agent verifies before apply]
```

- **What is signed:** `Ed25519(b"termihub-agent-update-v1\0" || SHA-256(binary))`. The
  `<asset>.sig` sidecar holds the 64-byte signature, base64, one line. See
  `crates/core/src/agent_update_signature.rs` (shared by the agent and the desktop, feature
  `agent-update-signing`) and `scripts/internal/agent-update-signing.sh`.
- **Desktop side:** every agent-binary resolution (cache, bundle, download) is checked for the
  `.sha256` checksum and then the `.sig` signature before it is deployed; the coordinated
  and immediate paths re-check the signature over the exact bytes they upload
  (`app/src-tauri/src/terminal/agent_binary.rs`). A release desktop fails closed, like the
  checksum rule and trusts the release key only. Dev/branch desktop builds (debug, CI dev
  build, or a `-dev.N` version) also trust the dev key and tolerate a _missing_ signature,
  but a present one must verify.
- **Placeholder:** until the key is generated, the committed file is a marked
  **placeholder**. Release-built agents then refuse every update, a release desktop refuses
  to deploy any agent binary (both fail closed), and
  `release.yml` fails in its first job. The dev key file is a placeholder of its own until the
  dev key is generated; while it is, `dev-build.yml` fails at "Sign agent binaries".
- **Debug builds** (`cargo test`, `scripts/dev.sh`) accept a _missing_ signature with a loud
  warning so the dev loop can push locally built agents; a present-but-invalid signature is
  still refused. Release builds, including the `test-hooks` system-test build, never skip.
- **Beyond the signature:** the update RPCs also require the agent
  instance's update auth token, and an older binary is applied only as a _matched
  downgrade_ (pinned to the desktop's own version). The version is read from a
  build-version record every agent binary embeds (`crates/agent/src/update/build_version.rs`), so
  the signature is what makes it trustworthy. See
  [remote-protocol → Update authorization and downgrade policy](remote-protocol.md#update-authorization-and-downgrade-policy).

**One-time setup (maintainer):**

```bash
./scripts/internal/setup-agent-signing-key.sh --dry-run   # optional trial: uploads nothing
./scripts/internal/setup-agent-signing-key.sh             # generates + stores the secret
```

It writes the public key into `crates/agent/keys/update-signing.pub.pem`, stores the private key
via `gh secret set AGENT_UPDATE_SIGNING_KEY` (stdin, never echoed, shredded locally), and
self-tests the pair. Then commit the `.pub.pem` through a normal PR into `develop`. There is
deliberately no backup of the private key.

**Dev key (one-time, maintainer):** the same script with `--dev` works on the dev key file and
the `AGENT_UPDATE_DEV_SIGNING_KEY` / `_NEXT` slots instead:

```bash
./scripts/internal/setup-agent-signing-key.sh --dev --dry-run   # optional trial
./scripts/internal/setup-agent-signing-key.sh --dev             # generates + stores the secret
git checkout -b chore/agent-update-dev-signing-key origin/develop
git add crates/agent/keys/update-signing-dev.pub.pem
git commit -m 'build(agent): add the agent update dev signing public key'
```

Rotation and compromise work exactly as below, each command with `--dev` added.

**Rotation (planned, overlap):**
agents only trust the keys compiled into them, but they trust **every** `PUBLIC KEY` block
in `update-signing.pub.pem`. Release CI reads two secret slots, `AGENT_UPDATE_SIGNING_KEY`
and `AGENT_UPDATE_SIGNING_KEY_NEXT`, and signs with whichever holds the private half of the
**first** block (`agent-update-signing.sh select-key`, logged as `Selected signing key: …`).
So a rotation is: append the new key, ship it, then drop the old block — the private key is
never copied out of GitHub, and the release fails before building if neither slot matches.

```mermaid
sequenceDiagram
    participant M as Maintainer
    participant R as Repo key file
    participant S as Secret slots
    participant CI as release.yml
    M->>R: --rotate appends new key (old stays first)
    M->>S: --rotate stages new private key in the free slot
    CI->>CI: overlap release: signs with OLD key, ships both keys
    M->>R: --switch-over drops the old block
    CI->>CI: next release: signs with the staged key
    M->>S: gh secret delete the retired slot
```

1. **Stage the next key** (generates it, appends its public block, stores the private key
   in the free slot — `AGENT_UPDATE_SIGNING_KEY_NEXT` the first time):

   ```bash
   ./scripts/internal/setup-agent-signing-key.sh --rotate --dry-run   # trial on a temp copy
   ./scripts/internal/setup-agent-signing-key.sh --rotate
   git checkout -b build/agent-signing-key-rotation origin/develop
   git add crates/agent/keys/update-signing.pub.pem
   git commit -m 'build(agent): add the next agent update signing public key'
   ```

   Open a PR into `develop`. CI keeps signing with the current key.

2. **Ship the overlap:** release at least one version carrying both keys, and give deployed
   agents time to update to it. An agent that never runs a two-key build refuses updates
   signed by the new key after step 3 and has to be redeployed from a desktop (as in the
   compromise case below).
3. **Switch over** (drops the first, old block; touches no secret):

   ```bash
   ./scripts/internal/setup-agent-signing-key.sh --switch-over --dry-run   # trial
   ./scripts/internal/setup-agent-signing-key.sh --switch-over
   git checkout -b build/agent-signing-key-switch-over origin/develop
   git add crates/agent/keys/update-signing.pub.pem
   git commit -m 'build(agent): switch agent update signing to the rotated key'
   ```

   From the first release built after this PR lands, CI signs with the staged slot.

4. **Retire the old private key** once that release is published (the script prints the slot
   name; the release log warns about a secret that matches no trusted key):

   ```bash
   gh secret delete AGENT_UPDATE_SIGNING_KEY --repo armaxri/termiHub   # the retired slot
   ```

   The next rotation then stages into the freed slot, so the two slots alternate.

`--rotate` refuses while a rotation is already in progress (two keys in the file), and
`--switch-over` refuses unless exactly two keys are present. The `Shell Script Quality` CI
job runs the whole cycle in `--dry-run` with throwaway keys
(`scripts/internal/check-script-headless.sh`).

**Compromise:** replace the secret and the public key immediately (`--force`), then delete the
other slot (`gh secret delete AGENT_UPDATE_SIGNING_KEY_NEXT`) if it holds a key. Agents that
still embed only the leaked key can no longer be updated automatically — redeploy them from
a desktop built with the new key (the immediate-deploy path installs over SSH and does not
depend on the old agent's check; the desktop verifies against its own compiled-in key).

### Plugin Index Signing Key

Release desktops only accept the default plugin index
([`docs/plugin-index/index.json`](plugin-index/index.json) on `main`) when
`docs/plugin-index/index.json.sig` is a valid Ed25519 signature from the termiHub plugin-index key
(see [architecture.md](architecture.md)). It reuses the agent update signing scheme and PEM format,
with a **separate** key: the public half is compiled into the desktop from
[`crates/core/keys/index-signing.pub.pem`](../crates/core/keys/index-signing.pub.pem); the private half
exists **only** as the `PLUGIN_INDEX_SIGNING_KEY` GitHub Actions secret.

```mermaid
flowchart LR
    K["setup-plugin-index-signing-key.sh<br/>(maintainer, once)"] -->|public key| P[crates/core/keys/index-signing.pub.pem]
    K -->|signs current index| G[docs/plugin-index/index.json.sig]
    K -->|private key, stdin| S[(secret PLUGIN_INDEX_SIGNING_KEY)]
    S --> W[Plugin Index Signature workflow]
    W -->|fresh .sig on index change| G
    P -->|include_str! via termihub-core| D[desktop verifies before parsing]
    G --> D
```

- **What is signed:** `Ed25519(b"termihub-plugin-index-v1\0" || SHA-256(index bytes))`, base64,
  one line. See `crates/core/src/plugin/index_signature.rs` and
  `scripts/internal/plugin-index-signing.sh` (`status`, `check-key`, `sign`, `verify`).
- **Placeholder:** until the key is generated, the committed key file is a marked placeholder.
  Desktops then load the index without checking and Browse says "Signature not checked"
  (deliberately not fail-closed, unlike the agent key: the index is a discovery aid and every
  package still passes its own trust gates). The workflow reports a notice and passes.
- **Activation (maintainer, once):** run

  ```bash
  ./scripts/internal/setup-plugin-index-signing-key.sh
  ```

  It generates the keypair with OpenSSL 3, writes the public key, signs the current
  `docs/plugin-index/index.json` into `docs/plugin-index/index.json.sig`, and pipes the private key to
  `gh secret set PLUGIN_INDEX_SIGNING_KEY` (never echoed; shredded on exit; no backup). Then commit
  both files in one PR into `develop`, as the script prints. Release desktops built after that
  require the signature; dev/branch builds tolerate a missing one until it reaches `main`.
  `--dry-run` does everything except the `gh` call, on temp copies (the `Shell Script Quality`
  job runs it via `scripts/internal/check-script-headless.sh`).

- **Changing the index:** every PR that touches `docs/plugin-index/index.json` must also carry a fresh
  `docs/plugin-index/index.json.sig`. The `Plugin Index Signature` check fails on a stale one and, when
  the secret is available (not on fork PRs), puts the fresh signature in its job summary and in
  the `plugin-index-signature` artifact
  (`gh run download <run-id> -n plugin-index-signature -D docs/plugin-index/`). Commit it to the PR. For a
  fork PR, run the workflow on a maintainer branch via `workflow_dispatch`. CI never commits the
  signature itself because `main` and `develop` require PRs.
- **Loss or compromise:** re-run the setup script with `--force` and commit the new key and
  signature. Desktops built with the old key reject the newly signed default index until they
  update, so prefer a rotation (two public-key blocks are accepted; the verifier trusts any).

### First-Party Plugin Publisher Key

First-party plugins are signed with the termiHub first-party publisher key, whose public half is
compiled into every desktop as an immutable **bundled** publisher
(see [architecture.md](architecture.md)). Same scheme and PEM format as the two keys above, with a
**separate** key: the public half lives in
[`crates/core/keys/first-party-publisher.pub.pem`](../crates/core/keys/first-party-publisher.pub.pem);
the private half exists **only** as the `FIRST_PARTY_PLUGIN_SIGNING_KEY` GitHub Actions secret.

```mermaid
flowchart LR
    K["setup-plugin-publisher-key.sh<br/>(maintainer, once)"] -->|public key| P[crates/core/keys/first-party-publisher.pub.pem]
    K -->|private key file, stdin| S[(secret FIRST_PARTY_PLUGIN_SIGNING_KEY)]
    S --> W[Plugin Packaging workflow]
    W -->|signs| F[multi-platform first-party package]
    P -->|include_str! via termihub-core| D[desktop: bundled publisher, no TOFU]
    F --> D
```

- **What it does:** a package signed with this key verifies as **Verified** without any user
  pin. The bundled entry cannot be revoked, a `trust-store.json` entry claiming its key id is
  ignored, and pinning a different key under that id is refused.
- **Placeholder:** until the key is generated, the committed file is a marked placeholder. No
  bundled publisher is compiled in, so trust stays TOFU-only; the host logs this,
  and the Plugin Packaging workflow reports a notice and leaves the package unsigned.
- **Activation (maintainer, once):** run

  ```bash
  ./scripts/internal/setup-plugin-publisher-key.sh
  ```

  It generates the keypair with OpenSSL 3, writes the public key file, and pipes the private key
  (as a `termihub-plugin-keygen` JSON key file) to `gh secret set FIRST_PARTY_PLUGIN_SIGNING_KEY`
  (never echoed; shredded on exit; no backup). Then commit the key file in one PR into `develop`,
  as the script prints. `--dry-run` does everything except the `gh` call and writes to a temp dir
  (the `Shell Script Quality` job runs it via `scripts/internal/check-script-headless.sh`).

- **CI signing:** the Plugin Packaging merge job signs the multi-platform package when the key
  file holds a key and the secret is available (not on fork PRs), and fails if the secret's key
  id is not one of the compiled-in keys.
- **Loss or compromise:** re-run the setup script with `--force` and commit the new key file.
  Prefer a rotation (two public-key blocks are accepted) so desktops that still carry only the
  old key keep verifying plugins signed with it until they update.

### In-App Updater

termiHub updates itself in place where it can, with Tauri's updater plugin. No paid account is involved: there is
no Windows Authenticode certificate and no Apple notarization. What makes an update trustworthy
is a **self-held minisign key**: release CI signs every updater bundle with it, and the app
verifies the signature against the public key compiled into it before installing anything. The
approach follows [browsitory](https://github.com/rene-langer/browsitory) (MIT), reimplemented for
termiHub's release layout.

**Per platform** (the targets in
[`scripts/internal/updater-platforms.json`](../scripts/internal/updater-platforms.json)):

| Install                                      | Updates in place?                                      | Bundle the updater installs | Warnings that remain                                                                                                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows x64 MSI                              | Yes (installer runs in passive mode, restarts the app) | `…-windows-x64.msi`         | SmartScreen may warn on the first download of an unsigned installer from the browser; the in-app update starts the MSI itself. The installer's UAC prompt stays                                                           |
| macOS `.app` (arm64 and x64)                 | Yes (the `.app` is replaced, then the app relaunches)  | `…-macos-<arch>.app.tar.gz` | Gatekeeper's "unverified developer" step on the first install from the DMG (the steps are in the release notes). Keychain access survives the update once the [macOS signing identity](#macos-signing-identity) is set up |
| Linux x64 AppImage                           | Yes (the AppImage file is replaced, then relaunched)   | `…-linux-x64.AppImage`      | None                                                                                                                                                                                                                      |
| Linux `.deb` / `.rpm` (x64, ARM64)           | No: the package manager owns the files                 | —                           | "Open downloads page", with a hint                                                                                                                                                                                        |
| Portable copy, develop build, dev/test build | No                                                     | —                           | "Open downloads page"                                                                                                                                                                                                     |

**How an update runs.** The update check has release/develop channels, "Skip this
version" and an explicit check outcome. For an available stable release it also reports
how this install can take it (`installMethod`, and `releasePageReason` when it cannot). Where
the update applies in place, **Settings ▸ Updates** and the update popup offer **Download and
install**, which reads `latest.json`, downloads this install's bundle and verifies its signature
(and the version it was signed for, `requireSignedVersion`); then **Restart to update** installs
it and restarts. Each step is its own click; nothing installs on its own. A manifest offering
any version other than the newer one the check showed is refused: termiHub never downgrades in
place. macOS and Linux relaunch through `app/src-tauri/src/utils/relaunch.rs`, which keeps a dev or
test instance's `TERMIHUB_*` environment; on Windows the installer restarts the app without it,
so an isolated instance there keeps the downloads page.

```mermaid
flowchart LR
    T[tag push] --> B[build-app: no key]
    B -->|unsigned bundle + SHA-256 per platform| S[sign-updater: only job with the key]
    S -->|.sig per bundle| M[updater-manifest: write + check latest.json]
    M --> U[upload-app: attest + upload]
    U --> R[(release vX.Y.Z)]
    R -->|releases/latest/download/latest.json| A[installed termiHub]
    A -->|verify minisign signature with the compiled-in key| I[install + restart]
```

**Release mechanics** (`release.yml`): the public key lives only in
[`app/src-tauri/tauri.updater.conf.json`](../app/src-tauri/tauri.updater.conf.json), which only the
release workflow merges, so `main`/`develop` builds never offer an in-place update. The fragment
has no `createUpdaterArtifacts`: the bundler does not sign, so `tauri build` never needs the
private key. `build-app` stages each
updater bundle **unsigned** next to the installer (macOS: `sign-macos-app` builds the
`.app.tar.gz` from the signed app in the DMG and checks its designated requirement there, see
[macOS Signing Identity](#macos-signing-identity)) and hands its SHA-256 on as a
`release-updater-digest-<platform>` artifact. The `sign-updater` job then signs them (see
[Updater Signing Key](#updater-signing-key)); the read-only
`updater-manifest` job writes `latest.json` with
[`updater-manifest.mjs`](../scripts/internal/updater-manifest.mjs) and checks every published
target, every URL and every signature against the configured key and the app version before
`upload-app` attests and uploads it. Installed copies read it only once the release is
GitHub's latest. Until the key exists, every step skips with a `::notice::` and the release
ships as before.

**Rehearsal.** [`update-rehearsal.yml`](../.github/workflows/update-rehearsal.yml) rehearses
the whole path on CI with a throw-away key and a loopback feed: an AppImage, a macOS `.app` and
a Windows MSI update from `N` to `N+1` in place and a tampered `latest.json` is refused (the MSI
leg relies on a test-bridge-only seam that carries the test identity across the installer
restart; release builds keep refusing isolated instances) (see
[Testing → In-app update rehearsal](testing/native-lanes.md#in-app-update-rehearsal)). It runs after a
`develop` push on the updater path and weekly as a scheduled lane; dispatch it on your
branch after changing anything on the updater path.

#### Updater Signing Key

The updater key is a minisign key pair in Tauri's format. The public half goes into
`plugins.updater.pubkey` of `app/src-tauri/tauri.updater.conf.json`; the private half and its
password exist as the GitHub Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

- **One-time setup (maintainer):**

  ```bash
  pnpm install
  ./scripts/internal/setup-updater-signing-key.sh --backup-dir ~/updater-key-backup
  ```

  It generates the key pair with `tauri signer generate` and a random password, self-tests a
  signature round-trip, writes the public key into the config, and pipes the private key and
  password to `gh secret set` (never echoed; shredded on exit). Then commit
  `app/src-tauri/tauri.updater.conf.json` in a PR into `develop`, as the script prints. The first
  release built after that ships `latest.json`; copies installed from it update in place from
  the next release on. `--dry-run` does everything except the `gh` calls and writes to a temp
  copy (the `Shell Script Quality` job runs it where the Tauri CLI is installed).

- **Keep the backup.** Unlike the agent key, this key cannot be rotated in place: every
  installed copy trusts exactly one public key. Move the two files from `--backup-dir` into your
  password manager and delete them from disk. If the key is lost, installed copies can never
  update in-app again and have to be reinstalled from the downloads page.
- **Compromise:** re-run with `--force`, commit the new public key and ship a release. Copies
  built with the old key then fail the signature check on **Download and install** (nothing is
  installed; "Open downloads page" still works); announce a manual reinstall.
- **Exposure:** only the
  `sign-updater` job of `release.yml` receives the two secrets, and only in its signing step.
  That job runs no third-party build code: it sparse-checks-out `scripts/internal` and
  `src-tauri` (first-party, dependency-free helpers and configs), installs no project
  dependencies and compiles nothing. The signer is the standalone Tauri CLI release binary
  pinned by version and SHA-256 in
  [`updater-signer.json`](../scripts/internal/updater-signer.json) and installed by
  [`updater-signing.sh`](../scripts/internal/updater-signing.sh) `install-signer`, which refuses
  any other bytes. `updater-signing.sh sign` signs only bundles matching the digests `build-app`
  staged, binds each signature to the app version (`--app-version`, what `requireSignedVersion`
  checks) and verifies every `.sig` against the configured public key. The job is read-only
  (`contents: read`) and runs in a dry run too, so a dispatched dry run proves the whole chain
  up to a `latest.json` that passes the checker. `workflow-token-hygiene.test.mjs` pins that no
  other job, and no job that installs dependencies or compiles, references the key. To bump the
  signer, change `version` and every `sha256` in `updater-signer.json` together (the file says
  how to read the digests).
- **Environment (recommended, maintainer):** `sign-updater` runs in the `updater-signing`
  GitHub environment (GitHub creates it on the first run if it does not exist). Repository
  secrets reach it too, so nothing breaks before this step. To harden it: in **Settings ▸
  Environments ▸ updater-signing**, add `TAURI_SIGNING_PRIVATE_KEY` and
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as environment secrets, delete the repository-level
  copies, and limit **Deployment branches and tags** to the tag pattern `v*` plus the branches
  you dispatch release dry runs from (`develop`, `main`). Then no other job and no other ref can
  read the key at all. A required reviewer would also pause every dry run, so leave that off
  unless you want to approve each run.

### macOS Signing Identity

There is no Apple Developer account yet, so releases are not notarized. Once the one-time setup below is done, release builds are signed with a **self-signed
code-signing certificate** that the project holds itself. It changes nothing for Gatekeeper (the
"unverified developer" step on first install stays, see the release notes); what it fixes is
the **keychain**. A **Developer ID mode with notarization** is built into the same pipeline and
stays off until the maintainer provides an Apple Developer ID
([Developer ID signing and notarization](#developer-id-signing-and-notarization)).

macOS ties a keychain item to the _designated requirement_ (DR) of the app that saved it, and
only an app satisfying that DR reads it without a prompt:

| Signature            | Designated requirement                                                                                      | After an update                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Ad hoc               | `cdhash H"<build hash>"`, new for every build                                                               | The new build is a stranger: access prompt or `errSecAuthFailed` for every saved item |
| Self-signed identity | `identifier "com.termihub.app" and certificate root = H"<cert SHA-1>"`                                      | Same DR as the build that saved the item: read silently                               |
| Developer ID         | `identifier "com.termihub.app" and anchor apple generic and … and certificate leaf[subject.OU] = <Team ID>` | Same DR for every build of the team, across certificate renewals: read silently       |

(A self-signed certificate is its own root, so codesign writes `certificate root`; it is the
same certificate as the leaf.)

**Per-platform signing status:**

| Platform | Code signature                                                                                    | First-launch warning                      | Keychain / credential access after an update |
| -------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------- |
| macOS    | Self-signed identity (ad hoc until the identity is set up)                                        | Gatekeeper "unverified developer", once   | Kept (with the identity)                     |
| Windows  | Unsigned (no Authenticode certificate)                                                            | SmartScreen on the first browser download | Kept (Credential Manager is per user)        |
| Linux    | Unsigned (packages and AppImage; the in-app updater checks its own minisign signature everywhere) | None                                      | Kept (Secret Service is per user)            |

**How release.yml uses it:** the
identity never shares a runner with dependency or build code. The RDP helper and plugin runner
must be signed **before** the app is compiled (`crates/core/build.rs` embeds their SHA-256, and a
certificate signature carries its signing time, so signing them later would change their
bytes), so the macOS build runs in four phases:

```mermaid
flowchart LR
    A["build-macos-helpers<br/>(compiles, no identity)"] -->|unsigned helpers + .dSYMs| B["sign-macos-helpers<br/>(identity, compiles nothing)"]
    B -->|signed helpers; SHA-256s as job output| C["build-app-macos<br/>(compiles, no identity)"]
    C -->|unsigned DMG + debug symbols| D["sign-macos-app<br/>(identity, compiles nothing)"]
    D -->|signed DMG + .app.tar.gz + digest| E["sign-updater / upload-app"]
```

1. `build-macos-helpers` builds both helpers (ad-hoc signed under their installed names by their
   build scripts) and stages their `.dSYM`s.
2. `sign-macos-helpers` signs them with the identity
   ([`macos-release-signing.sh`](../scripts/internal/macos-release-signing.sh) `sign-helpers`)
   and publishes their SHA-256s as a **job output**.
3. `build-app-macos` stages exactly those bytes (`stage-helpers` checks them against the job
   output, not against an artifact any job of the run could replace), so the app embeds the
   digests of the signed helpers, and hands the unsigned DMG on. It is a separate job from
   `build-app` (Windows/Linux) because a job's `needs` cannot differ per matrix leg: only the
   macOS legs wait for `sign-macos-helpers`, and a macOS signing failure does not skip the other
   platforms. The steps both jobs
   share are kept identical; `workflow-token-hygiene.test.mjs` compares them.
4. `sign-macos-app` (`sign-app`) checks that the DMG's helpers are the signed ones, re-signs the
   app inside-out with [`macos-codesign.sh`](../scripts/internal/macos-codesign.sh) `resign-app`
   (the helpers' signatures are kept, only verified), proves `codesign --verify --deep
--strict`, that [`macos-signing.mjs`](../scripts/internal/macos-signing.mjs) finds the pinned
   certificate in the app's and both helpers' DRs, that the helpers still match the digests the
   app embeds (`verify-*-bundle.sh --no-run`) and the debug symbols, swaps the app into Tauri's
   DMG and builds the updater's `.app.tar.gz` from it (checked again) for `sign-updater`.

Only the two `sign-macos-*` jobs receive the secrets, in their
[`macos-signing-keychain.sh`](../scripts/internal/macos-signing-keychain.sh) `ci-import` step,
which puts the `.p12` into a temporary keychain (never the search list or the default keychain)
that is deleted at the end of the job. They check out only first-party, dependency-free scripts,
use only pinned `actions/*` actions, install nothing, compile nothing and execute nothing that
was built (`workflow-token-hygiene.test.mjs` pins all of this). What they sign is still what the
build jobs produced: the isolation keeps the private key away from build code (it cannot be
exported or used to sign anything else), it does not vouch for the build itself. The SHA-1 is
pinned in
[`macos-signing-identity.json`](../scripts/internal/macos-signing-identity.json):

- nothing pinned: ad-hoc signing, with a `::notice::`;
- pinned, but the `MACOS_SIGNING_P12_BASE64` / `MACOS_SIGNING_P12_PASSWORD` secrets missing, or
  holding another certificate: the build fails, because an ad-hoc or differently signed release
  would cost every user their keychain access;
- only one of the two secrets set, or both `certificateSha1` and `teamId` pinned: the build fails;
- `teamId` pinned instead of a SHA-1: the Developer ID mode below.

**Environment (recommended, maintainer):** both `sign-macos-*` jobs run in the
`macos-signing` GitHub environment (GitHub creates it on the first run if it does not exist), the
same way `sign-updater` uses `updater-signing`. Repository secrets reach it too, so nothing breaks
before this step. To harden it: in **Settings ▸ Environments ▸ macos-signing**, add
`MACOS_SIGNING_P12_BASE64` and `MACOS_SIGNING_P12_PASSWORD` as environment secrets, delete the
repository-level copies, and limit **Deployment branches and tags** to the tag pattern `v*` plus
the branches you dispatch release dry runs from (`develop`, `main`). A required reviewer would
pause every dry run twice, so leave that off unless you want to approve each run.

**Dry run:** locally, on a Mac, `./scripts/internal/test-macos-release-signing.sh` walks all four
phases with the real scripts on a fake app, with a throwaway identity in a temporary keychain,
once with the identity and once ad hoc, and checks the refusals (a helper swapped after signing,
wrong digests); your login keychain, default keychain and search list are never touched
(`check-script-headless.sh` runs it on macOS). In CI, `gh workflow run release.yml --ref
<branch> -f dry_run=true` runs the four phases for real (see [Release dry run](#release-dry-run)).

The self-signed identity signs without the hardened runtime (`--options runtime`): only
notarization needs it, and notarization needs a Developer ID. The Developer ID mode turns it on.
The standalone agent binaries are not signed with the identity: they are not in the app bundle
and run on remote hosts, where no keychain item depends on them and no browser download puts them
in quarantine.

- **One-time setup (maintainer, on a Mac):**

  ```bash
  ./scripts/internal/setup-macos-signing-identity.sh --backup-dir ~/macos-signing-backup
  ```

  It generates an RSA key and a self-signed certificate with the code-signing extended key usage
  (valid 30 years), self-tests it in a throwaway keychain (two different binaries signed with it
  must share one DR naming the certificate; your login keychain, default keychain and search
  list are never touched), prints the certificate SHA-1, writes it into
  `scripts/internal/macos-signing-identity.json`, and pipes the base64 `.p12` and its random
  password to `gh secret set MACOS_SIGNING_P12_BASE64` / `MACOS_SIGNING_P12_PASSWORD` (never
  echoed; shredded on exit). Then commit the pin file in a PR into `develop`, as the script
  prints. From the first release built after that, keychain items survive updates. `--dry-run`
  does everything except the `gh` calls and writes to a temp copy of the pin (the
  `Shell Script Quality` lane runs it where macOS is available).

- **Keep the backup.** Move `macos-signing.p12` and `macos-signing.p12.password` from
  `--backup-dir` into your password manager and delete them from disk.
- **Loss or compromise:** re-run with `--force` and commit the new pin. Nothing breaks: the
  in-app updater trusts its own minisign key, not this certificate, so updates keep installing.
  The cost is one more keychain approval per user: the first release signed with the new
  certificate has a new DR, so macOS asks once more for each saved item (or the user saves the
  password again, see below); from then on the new certificate is stable again.
- **The fallback for users stays:** if macOS asks for keychain access, **Always Allow** trusts the
  build that asked. People who never want OS keychain prompts can use the master-password
  credential store instead (Settings ▸ Passwords), which no code signature affects.

#### Developer ID signing and notarization

The pipeline can sign with an Apple **Developer ID Application** certificate and notarize the
result, so Gatekeeper opens termiHub without the unsigned-beta workaround
([#7577](https://github.com/armaxri/termiHub/issues/7577)). It stays off while
`scripts/internal/macos-signing-identity.json` pins no `teamId` and none of the secrets below
are set; releases are then signed exactly as described above.

**What the mode does** (the same four phases, the same two `sign-macos-*` jobs):

- [`macos-codesign.sh`](../scripts/internal/macos-codesign.sh) signs every binary with the
  hardened runtime, Apple's secure timestamp (`--timestamp`) and its own entitlements from
  [`app/src-tauri/packaging/macos/entitlements/`](../app/src-tauri/packaging/macos/entitlements/):
  - `app.plist` (the app and its main executable): no exceptions;
  - `rdp-helper.plist`: no exceptions;
  - `plugin-runner.plist`: `com.apple.security.cs.disable-library-validation`, because the
    runner loads third-party plugin libraries that are not signed by termiHub's team. termiHub's
    own plugin trust checks and the runner's OS sandbox still apply.
- After the re-sign, `preflight` checks every Mach-O file offline: `codesign --verify --strict`,
  the hardened runtime flag, a secure timestamp, exactly the listed entitlements and no
  `get-task-allow`.
- [`macos-signing.mjs`](../scripts/internal/macos-signing.mjs) requires the app's and the
  helpers' designated requirements to name the pinned Team ID.
- [`macos-notarize.sh`](../scripts/internal/macos-notarize.sh) notarizes the app with
  `notarytool` and an App Store Connect API key and staples it. After the DMG swap, it signs,
  notarizes and staples the DMG. A rejected submission prints Apple's notary log and fails the
  job. `spctl` must accept the app and the DMG. The updater `.app.tar.gz` is built from the
  stapled app.
- [`release-macos-smoke.yml`](../.github/workflows/release-macos-smoke.yml) and
  `release-smoke-gatekeeper.sh` see the team in the signature and then require Gatekeeper to
  **accept** the quarantined app, with the ticket stapled.

**Fail closed.** The secrets are all or none. The build fails when only some of them are set,
when the notarization secrets are set but no `teamId` is pinned, when a `teamId` is pinned but a
secret is missing, and when the `.p12` is not a Developer ID Application certificate of the
pinned team.

**What the maintainer provides:**

1. Membership in the Apple Developer Program.
2. A **Developer ID Application** certificate, exported from Keychain Access with its private key
   as a `.p12` with a password.
3. An **App Store Connect API key** (Users and Access ▸ Integrations ▸ App Store Connect API,
   role Developer): the `.p8` file, its key ID and the issuer ID.
4. These secrets in **Settings ▸ Environments ▸ macos-signing**:

   | Secret                       | Value                           |
   | ---------------------------- | ------------------------------- |
   | `MACOS_SIGNING_P12_BASE64`   | `base64 -i developer-id.p12`    |
   | `MACOS_SIGNING_P12_PASSWORD` | the `.p12` password             |
   | `APPLE_API_KEY_P8_BASE64`    | `base64 -i AuthKey_<KEY_ID>.p8` |
   | `APPLE_API_KEY_ID`           | the key ID (10 characters)      |
   | `APPLE_API_ISSUER`           | the issuer ID (a UUID)          |

   The two `MACOS_SIGNING_P12_*` secrets replace the self-signed identity's.

5. A PR that sets `"teamId": "<Team ID>"` and clears `certificateSha1` and `subject` in
   `scripts/internal/macos-signing-identity.json`.

**One-time release dry run.** Before merging that PR, dispatch a dry run on its branch
(`gh workflow run release.yml --ref <branch> -f dry_run=true`; the `macos-signing` environment's
deployment-branch rule must allow it, see [Release dry run](#release-dry-run)). It must show
`Notarization: on`, two accepted submissions per architecture (the app and the DMG), and green
`Install smoke - macOS (dry run)` jobs in which Gatekeeper accepts the app. A rejection prints the
notary log in `Sign macOS App`. Only this run talks to Apple: the
[`macos-signing-smoke.yml`](../.github/workflows/macos-signing-smoke.yml) workflow and
`test-macos-release-signing.sh` cover everything else with a throwaway identity, including the
hardened runtime, the plugin runner loading a library signed by someone else, the preflight and
the all-or-none rules.

**One keychain prompt per saved item when the identity switches.** The Developer ID's DR names
the team, not the self-signed certificate (or the ad-hoc build hash), so the first notarized
release is a new app to the keychain. macOS asks once per item the previous release saved
(**Always Allow** answers it for good), the same cost as replacing a lost certificate. Say so in
the release notes of that release. From then on the DR stays the same, also across renewals of
the Developer ID certificate. With the switch, also update the Gatekeeper steps in
[docs/installation.md](installation.md), which describe the unsigned beta.

Not part of this mode: the `keychain-access-groups` entitlement for OS-enforced biometric unlock,
which also needs an Apple provisioning profile
([credentials.md](architecture/credentials.md)).

### Hotfix Process

For urgent bug fixes on a released version:

1. Create a branch from the release tag: `git checkout -b bugfix/description vX.Y.Z`
2. Fix the bug and add tests
3. Bump the patch version (e.g., `X.Y.Z` → `X.Y.Z+1`)
4. Update `CHANGELOG.md` **directly** — hotfixes ship straight to `main`, so they skip the
   `docs/changes/` fragment flow (there is no `develop` integration window to consolidate over)
5. Merge to `main` via PR
6. Tag and push (same process as above)
7. Merge `main` back into `develop` with a merge commit, as after every release:
   `scripts/internal/release-cut.sh backmerge X.Y.Z+1` opens the PR. The hotfix's
   `CHANGELOG.md` section then sits below `## [Unreleased]` on `develop`. If the fix
   conflicts with newer work on `develop`, the script aborts and prints the manual
   merge; resolve it there, never by rebasing

When the fix can go through `develop` instead (it is already there, or nothing newer on
`develop` blocks a release), cut it with `release-cut.sh prepare X.Y.Z+1` as usual: that
keeps `main` and `develop` in step. A hotfix rarely has time for a fresh release dry run, a
green nightly and a green Update Rehearsal. If one of them fails and the fix cannot wait,
use the emergency override:

```bash
scripts/internal/release-cut.sh prepare X.Y.Z+1 --dry-run --override "<why this cannot wait>"
scripts/internal/release-cut.sh prepare X.Y.Z+1 --override "<why this cannot wait>"
```

It overrides only those three entry conditions and writes the reason and the list into the
release PR's **Override** section for the merge review. Every correctness check still
refuses (see [Cutting a release](#cutting-a-release-in-three-commands)), and `gate` still
waits for all six lanes on the merge commit before it prints the tag commands.

---

## Performance Profiling

### Overview

termiHub targets 40 concurrent terminal sessions. This section covers how to profile the application, what metrics to capture, and how to detect regressions.

### Architecture Optimizations

- **Singleton Event Dispatcher** — A single global Tauri event listener per event type (`terminal-output`, `terminal-exit`) instead of per-terminal listeners. Events are routed via O(1) `Map` lookup by `session_id`. Location: `app/src/services/events.ts`.
- **Output Batching (requestAnimationFrame)** — Terminal output chunks are buffered and flushed in a single `requestAnimationFrame` callback. Location: `app/src/components/Terminal/Terminal.tsx`.
- **Backend Output Coalescing** — The Rust backend coalesces pending output chunks (up to 32 KB) into a single Tauri event emission. Location: `crates/core/src/output/coalescer.rs`, driven by the session output pump in `crates/core/src/session/pump.rs`.
- **Bounded Channels** — Backend output channels are bounded at `OUTPUT_CHANNEL_CAPACITY` (64) for backpressure. Location: `crates/core/src/output/mod.rs`.

### Profiling with Chrome DevTools

1. Start the app in development mode: `./scripts/dev.sh`
2. Open Chrome DevTools (right-click > Inspect or F12)
3. **Performance Panel** — Record actions, look for long tasks (>50ms) in the flame chart
4. **Memory Panel** — Take heap snapshots before/after creating terminals, compare for leaks
5. **Performance Monitor** — Watch JS heap size, DOM nodes, event listeners, layouts/sec in real-time

### Baseline Metrics

| Metric                            | N=1 baseline | N=40 target                 | How to measure                      |
| --------------------------------- | ------------ | --------------------------- | ----------------------------------- |
| Terminal creation time            | —            | <500ms per terminal         | DevTools Performance panel          |
| JS heap size                      | —            | <500 MB                     | `performance.memory.usedJSHeapSize` |
| Event listener count              | 2 global     | 2 global (not 80)           | DevTools → Performance monitor      |
| Tauri event throughput            | —            | No dropped events           | Check terminal output completeness  |
| Rust thread count                 | ~5           | ~85 (2 per terminal + base) | Task Manager or `ps`                |
| Input latency (keystroke to echo) | <50ms        | <100ms                      | Manual measurement                  |

### Memory Leak Detection

After creating and closing 40 terminals, verify:

1. **JS heap returns to baseline** — Delta should be minimal (<10 MB)
2. **No detached DOM nodes** — Search for "Detached" in Memory panel
3. **Event listeners cleaned up** — Singleton dispatcher's callback maps should be empty
4. **Rust threads cleaned up** — Thread count should return to baseline
5. **No channel leaks** — Bounded channels should be dropped when terminals close

### Automated Performance Tests

The performance suite lives in the Python bridge harness
(`tests/system/tests/test_performance.py`). Run it via:

```bash
# Builds the app if needed, then runs the performance suite under pytest
./scripts/test-system-py.sh -k performance
```

The suite covers: PERF-01 (create 40 terminals), PERF-02 (UI responsiveness), PERF-03 (heap under 500 MB), PERF-04 (cleanup after close).

### Session Limit

The backend enforces a maximum of 50 concurrent sessions (`MAX_SESSIONS` in `app/src-tauri/src/session/manager.rs`). Attempting to create more returns an error displayed in the terminal.
