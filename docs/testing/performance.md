# Performance and plugin-sandbox tests

termiHub includes an automated performance test suite that validates 40 concurrent terminals, running on the cross-platform Python bridge harness:

```bash
# Run the performance suite (requires a built app; runs on all platforms)
TERMIHUB_TEST_APP_BINARY=<path-to-built-app> \
  ./tests/system/pytest.sh tests/test_performance.py -s
```

The suite (`tests/system/tests/test_performance.py`) covers:

- **PERF-01**: Create 40 terminals via the toolbar, verify tab count, log creation throughput
- **PERF-02**: Tab-switch latency to the first / middle / last tab with 40 open (each <2s)
- **PERF-03**: Terminal input still works with 40 open, and the 41st terminal opens promptly (<5s)
- **PERF-04**: Cleanup after closing all terminals, log close timing

There is no JS-heap check: the only heap metric, `performance.memory`, is Chromium-only, and the cross-platform bridge has no verb for it.

For detailed profiling instructions, baseline metrics, and memory leak detection, see the [Performance Profiling section in Contributing](../contributing.md#performance-profiling).

## Plugin sandbox hardening (nightly)

The out-of-process plugin host has its own
nightly lane, [`plugin-sandbox-nightly.yml`](../../.github/workflows/plugin-sandbox-nightly.yml)
(develop daily, dispatched by [`scheduled-dispatch.yml`](../../.github/workflows/scheduled-dispatch.yml)
so it runs develop's copy of the workflow; main weekly on its own cron):

- **IPC fuzzing** — `cargo-fuzz` targets in `crates/plugin-runner/fuzz/`: `host_decode`
  (the host decoding runner frames, the untrusted direction), `runner_decode`
  (the runner decoding host frames) and `frame_roundtrip` (well-formed messages
  survive encode, arbitrarily short reads and decode). 60 s per target on a
  corpus cached between runs and re-seeded from the real encoder. The fuzz crate
  is its own workspace on a pinned nightly (`crates/plugin-runner/fuzz/nightly-toolchain`),
  so its dependencies never enter the main build. Run locally:

  ```bash
  rustup toolchain install "$(scripts/internal/plugin-ipc-fuzz.sh --print-toolchain)" --profile minimal
  cargo install cargo-fuzz --locked
  scripts/internal/plugin-ipc-fuzz.sh --seconds 60
  ```

- **Agent wire fuzzing** — the same recipe over the app ↔ agent parsers, in
  `crates/agent/fuzz/` (its own workspace and pinned nightly too):
  - `ndjson_split`: `LineSplitter` and `read_line_resumable` give the same lines
    however the input is chunked, and never allocate past their cap.
  - `desktop_parse_message`: the desktop's JSON-RPC line parser.
  - `log_frame`: the `@termihub-log/1` stderr side-band; every frame round-trips.
  - `agent_peek_consistency`: the transport loop's request pre-parsers
    (`is_secret_bearing_request`, `carries_update_auth_token`, `Peeked`,
    `RequestScope`) read each line by the method and params jsonrpsee dispatches
    on. The same check runs as a property test in the agent's unit tests.
  - `daemon_frame`: the session-daemon frame reader.

  The seeds come from the JSON examples in [`remote-protocol.md`](../remote-protocol.md)
  and the pre-parser unit tests. Run locally with
  `scripts/internal/plugin-ipc-fuzz.sh --crate agent --seconds 60`.

- **Performance gate** — `crates/core/tests/plugin_runner_perf.rs` (ignored, release
  build, Linux, macOS and Windows) measures the sandboxed `echo-backend` against
  the [budget table](#plugin-sandbox-performance-budget) and fails on any breach.
  All breaches of one run are reported together. With `TERMIHUB_REPORT_DIR` set,
  it also writes `plugin-sandbox-perf.json` (one row per budget with its verdict),
  which the lane uploads and summarises. Run locally:

  ```bash
  cargo test -p termihub-core --features plugin --release \
    --test plugin_runner_perf -- --ignored --nocapture
  ```

### Plugin sandbox performance budget

The budgets are absolute ceilings, not "within N % of the last run": hosted CI runners vary too
much between runs for a stored baseline. They are the constants `BUDGET_*` in
`crates/core/tests/plugin_runner_perf.rs`; change the code and this table together.

| Metric                         | Budget                                 | Measured over                        |
| ------------------------------ | -------------------------------------- | ------------------------------------ |
| Keystroke-to-echo latency      | p99 **added** ≤ 0.5 ms                 | 10 000 samples                       |
| Output throughput, one session | ≥ 100 MB/s                             | 256 MiB in 64 KiB chunks             |
| 40 concurrent sessions         | every session completes (60 s timeout) | 8 MiB each in 16 KiB chunks          |
| Fairness across those sessions | fastest / slowest ≤ 2×                 | the same 40 sessions                 |
| Runner cold start              | ≤ 150 ms p95                           | 40 starts (spawn + handshake + init) |
| Idle runner memory             | ≤ 15 MiB RSS (working set on Windows)  | one idle runner                      |

- **"Added" latency** is the runner's p99 minus the p99 of the same plugin called directly in the
  test process. termiHub has no in-process plugin path ([ADR-19](../architecture.md#adr-19-native-plugins-run-out-of-process-in-an-os-sandbox)),
  so the test builds that baseline itself: it opens the plugin with the runner's own loader and a
  deny-all bridge.
- **Throughput relative to in-process** ("% of in-process") is reported only. The in-process echo
  is a memory copy that no cross-process transport can approach.
- Fairness and starvation are asserted on every OS, including the 3-vCPU macOS runner.
- A debug build prints the numbers but asserts nothing.
- The first start of a new runner binary pays a one-off OS check (Gatekeeper on macOS, about
  300 ms) that is excluded from the cold-start figure; a user meets it once per install.
