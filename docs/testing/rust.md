# Rust tests

Unit tests sit next to the code they test, in a `#[cfg(test)] mod tests` block
or in a sibling `*_tests.rs` file wired in with `#[path = "…_tests.rs"]`.
Integration tests that drive a crate through its public API live in the crate's
`tests/` directory (`crates/core/tests/`, `crates/agent/tests/`, `app/src-tauri/tests/`). Tests
must not use `cfg!(test)` in non-test code (inject a seam instead) and must not
build Tauri windows.

## Running Rust tests

Run them per crate from the repository root; a workspace-wide run is what CI
does, and it is slow and memory-hungry on a laptop:

```bash
cargo test -p termihub-core                  # one crate
cargo test -p termihub-core serial_reconnect # tests whose path matches a filter
cargo test -p termihub-core -- --nocapture   # show test output
cargo test -p termihub --features mock-remote-desktop  # remote-desktop manager tests
```

Integration tests that need Docker fixtures are described in
[Docker integration fixtures](integration-fixtures.md).

## How CI runs the Rust tests

The _Run Tests_ legs do not run a single `cargo test --workspace`. They call
[`scripts/internal/ci-rust-tests.sh`](../../scripts/internal/ci-rust-tests.sh), which splits
the run in two: a **bulk** phase at default parallelism (plus doc-tests), then a
**heavy** phase with `--test-threads=2` that runs only the contention-sensitive suites
(PTY shells, the embedded russh reconnect tests, the reconnect redrive, remote-forward
relays). One filter list drives both phases, so every test runs exactly once. If a
suite flakes only under load, add its module path to `HEAVY_FILTERS` in the script,
then run `scripts/internal/ci-rust-tests.sh list` to confirm the partition is still
exact.

On Linux the bulk phase is also split across runners: Code Quality runs two
`Run Tests (ubuntu-latest, k/2)` legs, each with `CI_RUST_TESTS_SHARD=k/2`, which makes the
script pass nextest `--partition hash:k/2`. Nextest picks a test's shard from a hash of its
binary and name, so the shards are disjoint and together cover the bulk set. Shard 1 runs
the once-only work: the doc-tests, the heavy phase and the real-keychain tests. It also runs
`ci-rust-tests.sh shards`, which lists every partition and fails unless each bulk test is in
exactly one of them. Run the same check locally with
`CI_RUST_TESTS_SHARD=1/2 scripts/internal/ci-rust-tests.sh list` (sharding needs nextest).

The phases run under [cargo-nextest](https://nexte.st) with the `ci` profile in
[`.config/nextest.toml`](../../.config/nextest.toml). Every test gets a per-test
timeout: it is reported SLOW after 60s and killed after 180s, which fails the run with the
test's name (`TIMEOUT`) instead of a hung test eating the whole job. A few tests whose own
deadline is longer get a longer kill there. The run never stops at the first failure, and
each phase writes a JUnit report to `target/nextest/ci/junit-<phase>.xml` (uploaded as an
artifact when the leg fails). Doc-tests still run under `cargo test --doc`. Nextest runs
every test in its own process, so serial_test's in-process `#[serial(key)]` lock does not
serialize anything across tests: each key needs a nextest test group of the same name
with `max-threads = 1` in `.config/nextest.toml`, and `ci-rust-tests.sh list` fails when one
is missing. To run the suite the CI way locally, install the version pinned in
[`.github/cargo-tools.json`](../../.github/cargo-tools.json) (`cargo install --locked
cargo-nextest@<version>`) and run `cargo nextest run --profile ci --workspace --all-features`.
Without nextest the script falls back to `cargo test`.

The Windows legs (Code Quality's post-merge `Run Tests (windows-latest)` and `agent.yml`'s
post-merge `build-windows`) also stage the sideloaded ConPTY host with
`scripts/internal/fetch-conpty.sh --dest` and export its directory as
`TERMIHUB_TEST_CONPTY_DIR`. [`crates/core/tests/sideloaded_conpty.rs`](../../crates/core/tests/sideloaded_conpty.rs)
preloads that `conpty.dll` and runs a real PTY session on it: the SIXEL DCS must
arrive byte for byte, and the host's opening cursor and DA1 queries must be answered and
stripped without the 3 s DA1 stall. Locally it skips without the variable; on a GitHub
runner it fails.

All phases share one build: a later phase must find every workspace crate fresh. The
bulk phase builds first and fails if a workspace build script emits a
`rerun-if-changed` path that does not exist, because cargo treats a missing path as
always stale and would recompile that crate, and every crate above it, on each cargo
invocation. To see why cargo rebuilds a crate, run the same command again with
`CARGO_LOG=cargo::core::compiler::fingerprint=info`.

## Ignored tests: every `#[ignore]` is bound

An `#[ignore]` is a claim that someone runs the test somewhere. The reason string
must say who, with at least one binding that
[`scripts/internal/check-ignored-tests.mjs`](../../scripts/internal/check-ignored-tests.mjs)
verifies (in _Rust Code Quality_, _Workflow Lint_ and `scripts/check.sh`):

| Binding                      | Meaning                                                                                                                                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lane: <workflow>.yml#<job>` | A CI job that runs it. The lane must be in the script's `LANES` registry, the job must exist, its run steps (or the script it calls) must pass `--ignored`, `--include-ignored` or `--run-ignored`, and must name the test or its `--test <binary>`. |
| `manual: MT-<AREA>-<n>`      | A manual test defined on this page and named in a test docstring of a guided-manual (`pytest.mark.manual`) suite in `tests/system/tests/`, so the release-gate manual run walks it.                                                                  |
| `quarantine: #<n>`           | The open issue tracking a quarantined test (for example a `cfg_attr(windows, ignore = …)` flake).                                                                                                                                                    |
| `helper: <test fn>`          | Not a test: a child-process helper that the named test in the same file runs with `--ignored`.                                                                                                                                                       |

Example: `#[ignore = "needs a public HTTPS host; lane: plugin-sandbox-nightly.yml#plugin-tls-handshake"]`.

The check also keeps the inventory below in sync: a new ignored test needs a row, and a
removed one must lose its row. To add a lane, add the job to `LANES` in the script.

<!-- ignored-tests:begin -->

| File                                                           | Test                                                                 | Why it is ignored                                 | Binding                                                                                                             |
| -------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `crates/agent/tests/docker_deferred_update_integration.rs`     | `deferred_update_applies_on_last_docker_disconnect`                  | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/docker_integration.rs`                     | `test_docker_session_basic`                                          | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/docker_integration.rs`                     | `test_docker_session_recovery`                                       | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/docker_integration.rs`                     | `test_docker_resize`                                                 | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/docker_integration.rs`                     | `test_docker_kill`                                                   | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/docker_integration.rs`                     | `test_docker_session_monitoring_distroless_uses_docker_stats`        | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/docker_integration.rs`                     | `test_docker_session_monitoring_proc_container_uses_proc`            | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/docker_integration.rs`                     | `test_docker_session_browses_inside_the_container`                   | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/docker_integration.rs`                     | `test_docker_session_stages_uploads_and_a_cancel_keeps_the_original` | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/self_update_integration.rs`                | `active_docker_session_is_never_interrupted`                         | real Docker daemon                                | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `crates/agent/tests/parent_death_guard.rs`                     | `parent_death_guard_helper`                                          | child-process helper                              | helper of `killed_harness_parent_takes_its_agent_worker_down`                                                       |
| `crates/agent/src/main.rs`                                     | `real_init_child`                                                    | child-process helper                              | helper of `real_init_logs_the_serial_trace_when_asked_for`                                                          |
| `crates/core/src/backends/docker/mod.rs`                       | `connect_to_runtime_honours_docker_context`                          | live Docker daemon + Podman API socket            | `integration-fixtures.yml#core-integration` (Podman step)                                                           |
| `crates/core/src/backends/docker/mod.rs`                       | `connect_to_runtime_reaches_macos_podman_machine`                    | macOS host with a running Podman machine          | manual MT-RUST-01                                                                                                   |
| `crates/core/src/backends/local_shell.rs`                      | `windows_shell_start_keeps_profile_output_and_follows_cd`            | needs a profile that prints a marker              | `integration-fixtures.yml#native-sshd` (Windows leg)                                                                |
| `crates/core/src/backends/local_shell_side_effect_tests.rs`    | `audit_injected_setup_side_effects`                                  | audit report, asserts nothing                     | `integration-fixtures.yml#native-sshd` (macOS/Linux legs)                                                           |
| `crates/core/src/session/serial_reconnect_tests.rs`            | `list_serial_ports_with_usb_identity`                                | lists the machine's real serial ports             | manual MT-RUST-02                                                                                                   |
| `crates/core/tests/plugin_runner_installed.rs`                 | `echo_backend_loads_in_its_lpac_from_a_per_machine_install`          | per-machine MSI install + standard user           | `plugin-lpac-per-machine.yml#per-machine-lpac` (called by `release-windows-smoke.yml`)                              |
| `crates/core/tests/plugin_runner_perf.rs`                      | `out_of_process_echo_stays_within_the_budget`                        | performance gate, optimised build                 | `plugin-sandbox-nightly.yml#plugin-sandbox-perf`                                                                    |
| `crates/core/tests/plugin_runner_tls_handshake.rs`             | `a_sandboxed_plugin_verifies_tls_with_only_the_root_snapshot`        | public HTTPS host                                 | `plugin-sandbox-nightly.yml#plugin-tls-handshake`                                                                   |
| `app/src-tauri/src/credential/hw_key/macos.rs`                 | `unsigned_binary_probe_reports_missing_entitlement`                  | real macOS keychain                               | `code-quality.yml#tests` via `real-keychain-tests.sh` (macOS leg, per PR)                                           |
| `app/src-tauri/src/credential/os_auth/macos.rs`                | `capability_preflight_does_not_prompt`                               | real macOS LocalAuthentication                    | `code-quality.yml#tests` via `real-keychain-tests.sh` (macOS leg, per PR)                                           |
| `app/src-tauri/src/session/agent_port_forward_tests.rs`        | `live_vnc_through_a_real_agent_binary`                               | real agent binary + VNC server, `TERMIHUB_LIVE_*` | `integration-fixtures.yml#core-integration`                                                                         |
| `app/src-tauri/src/terminal/agent_manager/tests.rs`            | `trace_routing_child`                                                | child-process helper                              | helper of `handle_notification_traces_serial_first_bytes_routed_or_not`                                             |
| `app/src-tauri/src/commands/credential_real_keychain_tests.rs` | `update_helper_the_updated_build_saves_over_the_old_item`            | child-process helper                              | helper of `an_update_signed_differently_can_replace_what_the_old_build_saved`                                       |
| `app/src-tauri/src/boot/logging_tests.rs`                      | `real_init_child`                                                    | child-process helper                              | helper of `real_init_logs_the_serial_trace_when_asked_for`                                                          |
| `app/src-tauri/src/spawn/shell_integration_cli_tests.rs`       | `config_dir_lock_holder_child_process`                               | child-process helper                              | helper of `the_cli_works_again_after_the_app_process_crashes` and `the_cli_works_again_after_the_app_process_exits` |
| `app/src-tauri/src/utils/data_dir_lock_tests.rs`               | `lock_holder_child_process`                                          | child-process helper                              | helper of `lock_is_released_when_the_holder_crashes`                                                                |

<!-- ignored-tests:end -->

**MT-RUST-01 — Podman machine routing on macOS.** CI cannot run it: the macOS
runners have no Podman machine. On a Mac, run `podman machine start`, then
`cargo test -p termihub-core --features docker --lib -- --ignored --exact --nocapture backends::docker::tests::connect_to_runtime_reaches_macos_podman_machine`.
Expected: `test result: ok. 1 passed`, and the output names the machine's
`…-api.sock` socket. Run it before a release that touches `crates/core/src/backends/docker/`.
The release-gate manual run walks it as
[`test_guided_rust_live_smokes.py`](../../tests/system/tests/test_guided_rust_live_smokes.py):
the harness runs that command and grades the output; the operator only
starts the machine if none is running.

**MT-RUST-02 — USB identity of real serial ports.** CI runners have no USB serial
adapter. Plug one in, then run
`cargo test -p termihub-core --features serial --lib -- --ignored --exact --nocapture session::serial_reconnect::tests::list_serial_ports_with_usb_identity`.
It only enumerates; no port is opened. Expected: `test result: ok. 1 passed`, and the adapter's
port is printed with its USB identity (not `no USB identity`). Run it before a release that
touches the serial port identity reader.
The same guided suite walks it: the operator plugs the adapter in, the harness runs the
command and grades that a port is listed with a USB identity.
