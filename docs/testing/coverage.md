# Coverage

Coverage is gated by a **fail-on-decrease ratchet** (see [Coverage ratchet](#coverage-ratchet)):
the frontend, `core`, `agent`, `src-tauri`, `plugin-runner`, `plugin-api` and `rdp-sidecar`
line coverage may not drop below the committed baseline. The guideline levels below are targets to grow toward, not gates:

- **Rust Backend**: aim for high line coverage (guideline ~80%) — ratcheted per crate
- **React Components**: aim for ~70% coverage — ratcheted, plus the vitest floors in `vitest.config.ts`
- **E2E Critical Paths**: cover all main user flows

## Measuring coverage

Run `./scripts/coverage.sh` (or `scripts\coverage.cmd`) for a **unified whole-app
number**: it runs the frontend suite under vitest/v8, the Rust workspace under
[`cargo-llvm-cov`](https://github.com/taiki-e/cargo-llvm-cov) (`--workspace
--all-features`), then the workspace-excluded RDP sidecar in a second pass
(`--manifest-path rdp-sidecar/Cargo.toml`, filtered to `rdp-sidecar/src` by
`scripts/internal/lcov-filter.mjs` so the core sources it compiles are not counted
twice), merges the lcov tracefiles, and prints one repo-wide line/
function/branch percentage plus a merged `coverage-unified/merged.lcov`. It then
runs the [coverage ratchet](#coverage-ratchet) and exits non-zero on a drop. Install
the Rust tool once with `cargo install cargo-llvm-cov` (it needs the
`llvm-tools-preview` rustup component).

- The **frontend** vitest gate (`pnpm test:coverage`, thresholds in
  `vitest.config.ts`; in CI the Frontend Tests shards plus the merge job that checks the
  thresholds once) counts both `.ts` and `.tsx` — the include glob was
  `src/**/*.ts`, which silently excluded every React component from the
  percentage; it is now `src/**/*.{ts,tsx}`.
- CI runs the unified report in the [`coverage.yml`](../../.github/workflows/coverage.yml)
  workflow **nightly on `develop`**, on every push to `main` (release commits) and on
  demand (`gh workflow run coverage.yml --ref <ref>`), and uploads the merged lcov +
  summary as an artifact. It is not per PR and, since #4119, not per merge to
  `develop` either: GitHub fires a `schedule` only on the default branch (`main`), so
  [`scheduled-dispatch.yml`](../../.github/workflows/scheduled-dispatch.yml) dispatches it
  on `develop` at 07:23 UTC once that file is on `main`, and until then a `develop` push
  dispatches it when its newest `develop` run is older than 28 h. The job is
  **blocking**: a ratchet failure reds the nightly `develop` (or `main`) run, which
  covers every merge since the previous night — bisect the day's merges, not just the
  newest PR.
- The nightly integration lanes contribute too — see
  [Integration coverage](#integration-coverage-nightly-fixtures-lane) and
  [Harness coverage](#harness-coverage-nightly-bridge-harness-lane) below.
- `release-check.sh` / `release-check.cmd` run the same script, so a coverage drop (or a
  missing `cargo-llvm-cov`) fails the release gate.

## Coverage ratchet

`scripts/internal/coverage-ratchet.mjs` (called at the end of `coverage.sh`/`.cmd`) grades
the **unit-test** line coverage of these components against
[`scripts/coverage-baseline.json`](../../scripts/coverage-baseline.json):

| Component       | Source files                                              |
| --------------- | --------------------------------------------------------- |
| `frontend`      | `src/**` (vitest lcov)                                    |
| `core`          | `core/**`                                                 |
| `agent`         | `agent/**`                                                |
| `src-tauri`     | `src-tauri/**`                                            |
| `plugin-runner` | `plugin-runner/**` (plugin sandbox, IPC, loader)          |
| `plugin-api`    | `plugin-api/**` (the frozen plugin ABI)                   |
| `rdp-sidecar`   | `rdp-sidecar/**` minus `rdp-sidecar/vendor/**` (own pass) |
| `unified`       | every unit lcov record (also `vendor`, `examples`, ...)   |

A component with no baseline value for the platform is reported but not gated, so a new
component starts gating once its baseline is recorded.

- **Fail rule:** a component fails when its line % is more than `tolerance` (0.25 percentage
  points) below its baseline. Recent `develop` runs vary by at most ~0.02 pp on unchanged
  code, so the tolerance absorbs noise without hiding a real drop. The per-component table
  lands in `coverage-unified/ratchet.md` and in the CI job summary.
- **Per platform:** baselines are keyed by `process.platform` (`linux`, `darwin`, `win32`)
  because `cfg`-gated Rust code makes the numbers OS-dependent. CI grades `linux` and, in
  the `Unified Coverage (Windows)` job of the same workflow, `win32` — Windows holds
  the most platform-only code (ConPTY, named pipes, Credential Manager, LPAC, WSL), which the
  Linux number never sees. Both jobs run `./scripts/coverage.sh --split`: the workspace Rust
  tests in the Run Tests legs' partition (`scripts/internal/ci-rust-tests.sh` bulk, heavy and
  serial phases under `CI_RUST_TESTS_COVERAGE=1`), so the contention-sensitive and
  live-agent-TCP tests keep their thread caps. The phases run under `cargo llvm-cov nextest`
  with the nextest `ci` profile (on Linux since #5428), so a hung test fails by name
  within its per-test timeout and the `#[serial(key)]` test groups hold there too. The
  heartbeat names the failing job, so a Windows-only drop reads
  `ratchet drop (Unified Coverage (Windows) / Coverage ratchet)`.
  The release check grades the machine it runs on. A platform with no baseline fails with
  the command that records one.
- **What `plugin-runner` counts:** its own unit tests (including the session server's
  teardown-order tests) and `plugin-runner/tests/runner_process.rs`, which drives the
  instrumented runner binary. The runner that `core/tests/plugin_runner_*` spawn is built
  into a private target dir and started with a scrubbed environment inside the OS sandbox,
  so its process writes no profile and does not count.
- **Not gated by the ratchet:** the nightly integration overlays and function/branch
  percentages (reported only). The overlays' freshness has its own gate, see
  [Overlay freshness](#overlay-freshness-gate).
- **Raising the baseline (one command):** when coverage improves — the ratchet prints
  `ok (raise baseline)` / "lock it in" — run

  ```bash
  ./scripts/coverage.sh --update-baseline      # scripts\coverage.cmd --update-baseline on Windows
  ```

  and commit the updated `scripts/coverage-baseline.json`. It raises each value to the
  measured one (rounded down to 2 decimals) and **never lowers** one, so a bump on a worse
  tree cannot loosen the gate. For the CI (`linux`, `win32`) values, take the numbers from
  the nightly `develop` Coverage run's job summaries. An intentional decrease is a deliberate, reviewed
  edit of the JSON (or `node scripts/internal/coverage-ratchet.mjs --update --allow-decrease`).

- **Truncated profiles:** the Rust tests run with `--no-report` and the report is produced by
  `scripts/internal/llvm-cov-report.mjs`, which drops a truncated `.profraw` that
  `llvm-profdata` rejects ("no profile can be merged") and retries, so that intermittent
  failure cannot red the gate.

## Integration coverage (nightly fixtures lane)

Paths that only the live-fixture suites reach (`core/tests` against the Docker
fixtures — SSH/SFTP/telnet/FTP/VNC/RDP backends, reconnect, transfer) never run
in the unit suite, so without this they would read as uncovered (see
[#3656](https://github.com/armaxri/termiHub/issues/3656)).

```mermaid
flowchart LR
    N["scheduled-dispatch.yml<br/>(daily 03:41 UTC / develop-push catch-up)"] -- "dispatch on develop" --> F
    S["manual dispatch"] --> F
    F["integration-fixtures.yml<br/>cargo llvm-cov core/tests"] -- "artifact: integration-coverage" --> C
    P["push to main / nightly dispatch on develop"] --> C
    C["coverage.yml<br/>unit coverage + merge"] --> R["coverage-unified artifact<br/>+ job summary"]
```

- **Measured:** manually dispatched runs of
  [`integration-fixtures.yml`](../../.github/workflows/integration-fixtures.yml) run
  the `core/tests` suite under `cargo llvm-cov` and upload
  `integration-coverage/integration.lcov` (14-day retention);
  [`scheduled-dispatch.yml`](../../.github/workflows/scheduled-dispatch.yml)
  dispatches it on `develop` daily, which also makes the nightly run
  `develop`'s copy of the workflow. The lane's own cron grades `main` only
  (weekly) and is not instrumented. PR-triggered fixture runs stay a plain
  `cargo test`, so PR runtime is unchanged.
  [`release-candidate.yml`](../../.github/workflows/release-candidate.yml) calls
  this lane with `measure_coverage: true` for the
  [release coverage summary](#release-coverage-summary-advisory). That artifact
  sits on the candidate run, which the nightly merge step never reads.
- **Activation:** scheduled runs execute the workflow files of the default
  branch (`main`), so `scheduled-dispatch.yml`'s cron fires only once that file
  is on `main`. Until then every `develop` push dispatches this lane when its
  newest instrumented `develop` run is older than 28 h, and the lane heartbeat
  fails when none succeeded within 36 h (see
  [Scheduled lanes](../contributing.md#scheduled-lanes-stay-dark-until-they-reach-main)).
- **Merged:** each `coverage.yml` run fetches the newest instrumented run's
  artifact for its own branch
  (`scripts/internal/fetch-integration-coverage.mjs`) and hands it to
  `scripts/coverage.sh` via `TERMIHUB_INTEGRATION_LCOV`. `lcov-merge.mjs` merges
  it per source file: hits are summed, and the unit report keeps its own
  denominator, so integration runs can only turn uncovered lines covered and
  never add files or lines.
- **Stale files are skipped:** the nightly lcov was measured on an older commit.
  Every file that changed between that commit and the one being reported
  (`git diff --name-only`) keeps its unit-only coverage, because its line numbers
  may have moved. The gap report shows how many were skipped.
- <a id="overlay-freshness-gate"></a>**Overlay freshness gate:** the
  `Integration overlay freshness` step (`scripts/internal/overlay-freshness.mjs`)
  runs after the ratchet. It adds a table to the job summary with each overlay's
  (fixtures and harness) source sha, age in days, commits behind HEAD, changed
  files and stale overlay files (count and share). On `develop` the step fails
  when an overlay is missing or older than **3 days**: its nightly lane went
  dark. The error names the lane and links its latest run. More than **10 %**
  of an overlay's files stale is only a warning (an annotation and a
  highlighted row), never a failure: develop takes hundreds of commits a day,
  so even a day-old overlay can cross it, and a gate that is red most nights
  gets ignored. The ratchet's verdict does not change, and the lane heartbeat
  reports this failure as "integration overlay dark", not "lane broken". On
  other branches everything only warns. To grade a branch against develop's overlays, run
  `gh workflow run coverage.yml --ref <branch> -f overlay-branch=develop`.
- **Reading it:** the Coverage run's job summary shows the unified number
  (unit + integration) and a table of the files with lines covered **only** by
  the integration lane. The `coverage-unified` artifact holds `merged.lcov`
  (unit + integration), `unit.lcov` (unit only), `summary.txt` and
  `integration-gap.md`. When no instrumented run is available (none yet, or the
  artifact expired) the report is unit-only and the summary says so.
- **Locally:** `TERMIHUB_INTEGRATION_LCOV=<file> ./scripts/coverage.sh` merges any
  lcov you produced yourself, e.g. with
  `cargo llvm-cov --no-report -p termihub-core --all-features -- --test-threads=1`
  against running fixtures, then
  `cargo llvm-cov report -p termihub-core --lcov --output-path int.lcov`.
- The Python bridge harness lane is measured too, see
  [Harness coverage](#harness-coverage-nightly-bridge-harness-lane). The merged
  numbers stay advisory. Only the overlays' freshness is gated.

## Harness coverage (nightly bridge harness lane)

The Python bridge harness (`system-integration.yml`) drives the real app, so it
reaches frontend components and desktop-backend (`src-tauri`) paths that no unit
test does. Its Linux leg measures both and feeds the same unified report
([#3657](https://github.com/armaxri/termiHub/issues/3657)). Advisory, like the
fixtures overlay: its numbers gate nothing, and every coverage step is
`continue-on-error`, so only a failing test can red the lane. A dark (missing or
over 3 days old) harness overlay reds the Coverage run's
[overlay freshness gate](#overlay-freshness-gate) instead.

```mermaid
flowchart LR
    E["harness-coverage.sh env<br/>(after the agent build)"] --> B["build-system-test-app.sh<br/>Istanbul frontend + llvm-cov app"]
    B --> T["pytest integration lane"]
    T -- "before each app shutdown:<br/>readCoverage + exitApp" --> D["frontend/*.json<br/>+ *.profraw"]
    D --> R["harness-coverage.sh report"] -- "artifact: harness-coverage-&lt;branch&gt;" --> C["coverage.yml<br/>unit + fixtures + harness"]
```

- **Instrumented build, opt-in only:** `TERMIHUB_FRONTEND_COVERAGE=1` adds an
  Istanbul plugin to the Vite build
  ([`vite-coverage-plugin.mjs`](../../scripts/internal/vite-coverage-plugin.mjs),
  `istanbul-lib-instrument`). It instruments `src/**` (the files vitest measures)
  before esbuild strips the types, so the recorded locations are already
  TypeScript source lines and no source-map remapping is needed. With the flag
  unset the plugin list is empty and the instrumenter is never loaded: the dev
  and release bundles are byte-identical to a build without the plugin. The
  backend is built under `cargo llvm-cov show-env`, which instruments only the
  workspace crates.
- **Collection:** with `TERMIHUB_HARNESS_COVERAGE_DIR` set,
  [`termihub_harness/coverage.py`](../../tests/system/termihub_harness/coverage.py)
  runs just before every app shutdown (suite teardown, `app.restart()`, or a
  bridge closing first). It reads each window's `window.__coverage__` through
  the bridge's `readCoverage` verb (in 4 MiB chunks) into
  `frontend/<suite>-<window>-<pid>-<id>.json`. When `LLVM_PROFILE_FILE` is set it
  then asks the app to quit normally (`exitApp` → the test-bridge-only
  `test_exit_app` command → `AppHandle::exit(0)`), because a killed process never
  writes its `.profraw`. The harness waits up to 20 s and then kills it as
  before. Without the variable, nothing changes.
- **Report:** `harness-coverage.sh report` converts the dumps to lcov
  ([`istanbul-to-lcov.mjs`](../../scripts/internal/istanbul-to-lcov.mjs):
  repo-relative `src/**` paths, the same shape as vitest's lcov), exports the
  backend profiles with `cargo llvm-cov report`, and writes `harness.lcov` plus
  `harness-coverage.json`, which records the commit that was measured. Every
  dump holds the whole frontend's location maps, so the converter folds them in
  one at a time and never holds more than one parsed dump. When the
  frontend was instrumented but no frontend lcov came out, `report` still writes
  the Rust half, then prints a `::error::` annotation, adds a "frontend coverage
  missing" line to the step summary and exits 1. The step stays
  `continue-on-error`, so the lane is not red, but a Rust-only figure can no
  longer pass as whole-app.
- **When:** scheduled and manually dispatched `system-integration.yml` runs, on
  the Linux leg only. macOS/Windows and the display-critical grades stay
  uninstrumented. The release gate (`release-candidate.yml`) also runs the harness
  uninstrumented, so it tests the exact frontend bundle and binary that ship.
  Harness coverage is therefore **nightly only**.
- **Merged:** `coverage.yml` fetches the newest `harness-coverage-<branch>`
  artifact. It picks the artifact by name because scheduled runs are recorded
  against `main` even when they grade `develop`. The stale-file list comes from
  the sha in `harness-coverage.json`. `coverage.sh` merges it after the fixtures
  lane (`TERMIHUB_HARNESS_LCOV` / `TERMIHUB_HARNESS_STALE`), and
  `integration-gap.md` gets a second section listing the lines only the harness
  reached. Frontend branch ids from Istanbul and from vitest's V8 report can
  number the same `if` differently, so the merged branch figure is approximate.
  Lines and functions merge exactly.
- **Locally:**

  ```bash
  set -a; eval "$(scripts/internal/harness-coverage.sh env)"; set +a
  scripts/internal/build-system-test-app.sh --debug
  ./tests/system/pytest.sh -m integration tests/test_local_shell.py
  scripts/internal/harness-coverage.sh report --out-dir target/harness-report
  TERMIHUB_HARNESS_LCOV=target/harness-report/harness.lcov ./scripts/coverage.sh
  ```

  Rebuild without the `env` variables before any non-coverage run: the
  instrumented app is slower.

## Release coverage summary (advisory)

A release run shows the unified coverage and the integration coverage gap for the
**exact release commit**. Both come from runs keyed to that commit, so no
file is stale and nothing is re-run:

- **Unit:** `coverage-unified/unit.lcov` from the `coverage-unified` artifact of
  the newest [`coverage.yml`](../../.github/workflows/coverage.yml) push (or
  dispatch) run on the commit.
- **Integration:** `integration.lcov` from the `integration-coverage` artifact of
  the instrumented fixtures lane that
  [`release-candidate.yml`](../../.github/workflows/release-candidate.yml) runs.
- **Bridge harness: nightly only.** The release gate runs the harness lane
  uninstrumented, so no `harness-coverage-<sha>` artifact normally
  exists for the release commit, and the summary notes "harness coverage: nightly
  only". The harness lane's coverage appears in the Coverage workflow on
  `develop`/`main` instead. If an artifact does exist for the sha, it is merged
  after the fixtures lane with its own gap section.

[`scripts/internal/release-coverage-summary.mjs`](../../scripts/internal/release-coverage-summary.mjs)
merges them the same way `coverage.sh` does (`lcov-merge.mjs`: the unit report
owns the denominator). It writes a summary with the unit and unified
line/function/branch coverage, the per-component line coverage next to the
[ratchet baseline](#coverage-ratchet), and the files with lines only the
integration lane covers.

**Where to read it:** the **job summary** of the _Release coverage summary
(advisory)_ job in the Release Candidate run, and of the _Release Coverage Summary
(advisory)_ job in the Release run. Both runs also upload a `release-coverage`
artifact with `release-coverage.md`, `integration-gap.md` and `merged.lcov`.

**Advisory only:** both jobs are `continue-on-error`, no job needs them, and the
script exits 0 when an input is missing. It then prints a note instead of the
number. A missing Coverage run is produced with
`gh workflow run coverage.yml --ref <release ref>`. In the Release Candidate run,
a failed `cargo-llvm-cov` install makes the fixtures lane run uninstrumented and
does not fail it. Whether release coverage should ever block is a separate
maintainer decision.
