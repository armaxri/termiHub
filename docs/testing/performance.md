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

The JS-heap check from the original WebdriverIO suite is dropped — it read a Chromium-only `performance.memory` metric via `browser.execute`, which the cross-platform bridge has no verb for (tracked back to #800).

For detailed profiling instructions, baseline metrics, and memory leak detection, see the [Performance Profiling section in Contributing](../contributing.md#performance-profiling).

## Plugin sandbox hardening (nightly)

The out-of-process plugin host (plugin OS-sandbox phase 8) has its own
nightly lane, [`plugin-sandbox-nightly.yml`](../../.github/workflows/plugin-sandbox-nightly.yml)
(develop daily, dispatched by [`scheduled-dispatch.yml`](../../.github/workflows/scheduled-dispatch.yml)
so it runs develop's copy of the workflow; main weekly on its own cron):

- **IPC fuzzing** — `cargo-fuzz` targets in `plugin-runner/fuzz/`: `host_decode`
  (the host decoding runner frames, the untrusted direction), `runner_decode`
  (the runner decoding host frames) and `frame_roundtrip` (well-formed messages
  survive encode, arbitrarily short reads and decode). 60 s per target on a
  corpus cached between runs and re-seeded from the real encoder. The fuzz crate
  is its own workspace on a pinned nightly (`plugin-runner/fuzz/nightly-toolchain`),
  so its dependencies never enter the main build. Run locally:

  ```bash
  rustup toolchain install "$(scripts/internal/plugin-ipc-fuzz.sh --print-toolchain)" --profile minimal
  cargo install cargo-fuzz --locked
  scripts/internal/plugin-ipc-fuzz.sh --seconds 60
  ```

- **Performance gate** — `core/tests/plugin_runner_perf.rs` (ignored, release
  build, Linux and macOS) measures the sandboxed `echo-backend` against the
  concept's budget table and fails on any breach: p99 echo latency added ≤ 0.5 ms,
  single-session throughput ≥ 100 MB/s, 40 concurrent sessions with no starvation
  and a fairness spread ≤ 2× (asserted on every OS, including the 3-vCPU macOS
  runner), helper cold start ≤ 150 ms p95 and idle RSS ≤ 15 MiB.
  "Latency added" is measured against a test-only in-process baseline: the test
  opens the same plugin with the runner's own loader and calls it directly
  (termiHub itself has no in-process path since ADR-19). The relative throughput
  ("% of in-process") is reported only, because the in-process echo is a memory
  copy. Run locally:

  ```bash
  cargo test -p termihub-core --features plugin --release \
    --test plugin_runner_perf -- --ignored --nocapture
  ```
