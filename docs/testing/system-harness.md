# System tests (Python bridge harness)

**What it does**: Automates complete user workflows by driving a built app over
the in-app test bridge (see [test-bridge.md](test-bridge.md)).
**Use for**:

- Creating terminal connections
- Opening multiple tabs
- Split view operations
- File browser / SFTP interactions
- Infrastructure coverage against Docker fixtures (SSH, telnet, serial, …)

The system/E2E layer is the **Python bridge harness** under `tests/system/`. It works on **macOS, Linux, and Windows**: it talks to the app over a WebSocket bridge rather than a native WebView driver, so it needs no `tauri-driver`.

## Platform support

The only `tauri-driver` consumer is the smoke test (`scripts/smoke-test.sh`), which drives it directly over the W3C WebDriver protocol on Linux/Windows and falls back to process and app-log checks on macOS. `tauri-driver` still has no macOS WKWebView driver ([tauri-apps/tauri#7068](https://github.com/tauri-apps/tauri/issues/7068)); macOS-specific rendering behavior (WKWebView quirks) must be verified via [manual testing](manual.md#manual-and-guided-manual-tests). See ADR-5 in [architecture.md](../architecture.md).

## Running system tests

[tests/system/README.md](../../tests/system/README.md) is the full harness
guide: setup, the run/implement/analyze loop, fixtures and failure artifacts.
The Docker fixture fleet the integration tests run against is described in
[Docker integration fixtures](integration-fixtures.md).

```bash
# Python bridge system-test harness — builds the app if needed, brings up the
# named Docker fixtures, then runs pytest
./scripts/test-system-py.sh --debug -k ssh -x -s
./scripts/test-system-py.sh --fixtures "ssh-password ssh-keys" -m integration -k ssh

# Per-machine orchestration (unit + Rust integration tests against Docker infra)
./scripts/test-system.sh           # Linux and macOS
./scripts/test-system-windows.sh
```

Selectors and UI-driving verbs live in the harness mixins (`tests/system/`); the
bridge dispatcher in `app/src/testbridge/` exposes the DOM to those verbs. New E2E
coverage is written as `pytest` tests there, not as native WebView specs.

The dispatcher is otherwise **DOM-only**, so UI that renders solely from a
backend-originated event needs `driver.emit_event(event, payload)` — a
test-mode-gated verb that injects a Tauri event through the real event bus, so
the app's own `listen` subscriptions and store-folding hooks still run. See
[Injecting backend events](test-bridge.md#injecting-backend-events-emitevent)
for the gating and payload rules.

## Harness deadlines and timing policy

Every harness deadline is a **named, per-operation** value in
[`tests/system/termihub_harness/deadlines.py`](../../tests/system/termihub_harness/deadlines.py),
sized from timings observed in CI. There is **no global timeout multiplier** in
CI: a blanket factor hides genuinely slow operations and makes a real hang take
longer to fail.

| Deadline                 | Value  | Applies to                                                                       |
| ------------------------ | ------ | -------------------------------------------------------------------------------- |
| `APP_CONNECT`            | 35 s   | `Bridge.wait_for_app`: a launched app's bridge client dialling in                |
| `COMMAND`                | 10 s   | one bridge command round trip (`Driver` default)                                 |
| `LIVE_COMMAND`           | 60 s   | commands of the live-connect / SFTP suites                                       |
| `UI_WAIT`                | 20 s   | default `SystemTest.wait` poll budget (call sites pass their own)                |
| `DIAGNOSTIC_PROBE`       | 60 s   | failure-artifact probes, which must outlive `LIVE_COMMAND`                       |
| `CONTENDED_OP_DEADLINES` | per op | named ops on a macOS/Windows process that is one of >1 xdist workers (see below) |

- **Headroom rule.** A deadline is at least `HEADROOM` (2) × the largest duration
  observed for that operation in CI, rounded up to 5 s, and never below its
  serial-tuned base. Never size one from a single fast run. Size from
  _completed_ samples only, and never raise a budget for an op that timed out
  because the feature is broken (e.g. VNC open, `Save to enable`, the fit to
  stay settled, the Windows file move — they time out with a sub-second max).
- **Slow categories must be earned by data, per op.** A parallel
  macOS/Windows worker (2 xdist workers, each with a full WKWebView/WebView2 app)
  is the only contended case. There, an op keeps its serial budget unless its
  own contended max × 2 exceeds it; then it is listed in
  `CONTENDED_OP_DEADLINES` and gets `max(call-site budget, listed value)`. Serial
  runs — Linux, the display-critical grades, local — get nothing extra. The
  harness detects the case itself (`sys.platform` + `PYTEST_XDIST_WORKER_COUNT`),
  so no workflow sets anything. Commands are checked against `COMMAND` (10 s),
  the smallest budget one can run under.

  The listed ops and the max each was sized from are in
  `CONTENDED_OP_DEADLINES` in `deadlines.py`; most are Windows shell starts and
  PTY round trips, which are fast on a serial worker. `APP_CONNECT` has no slow
  category: 2 × the slowest app connect seen on any OS fits 35 s.

- **Cold WebView2 start.** The first app launch on a fresh Windows runner is
  the outlier (the WebView2 browser process can idle ~30 s before starting its
  renderer); later launches take seconds. So the Windows display-grades job and
  the Windows bulk integration lane do not raise `APP_CONNECT`: each first runs
  `python -m termihub_harness.webview_warmup`, which launches the app once,
  waits for its bridge with a 120 s cold-start budget and prints the measured
  time. The app logs `boot-phase <name> +<ms>ms` lines
  (`app/src-tauri/src/boot/startup_phases.rs`), and an `[app-bridge-timeout]` dump
  names the last phase reached, i.e. the layer a slow launch is stuck in.

- **Every contended budget names its op.** `ui_budget` requires an op name. The
  file-browser row wait (`wait:file row '…'`), the transfer-pane row wait and the
  SSH host-key prompt loop (`wait:the SSH host-key prompt`) poll on their own
  rather than through `SystemTest.wait` and record their own timing lines. Until
  they have contended samples, each has a _provisional_ 40 s entry in
  `PROVISIONAL_CONTENDED_OP_DEADLINES`. Re-size them by the headroom rule, or
  drop them if contended max × 2 fits 20 s, once ≥10 macOS and ≥10 Windows
  integration-lane jobs carry their lines.

- **Timing lines.** The harness records every app-connect, bridge command
  (`command:<action>`) and `wait` (`wait:<what>`, dynamic parts collapsed) and,
  in CI (or locally with `TERMIHUB_TEST_TIMING=1`), prints one
  `[termihub-test-timing] {json}` line per operation at session end
  (`n`/`p50`/`p95`/`max`/`deadline`/`timeouts`; xdist workers are merged).
- **Resizing.** Summarise recent runs and resize from the p95/max columns:

  ```bash
  python scripts/internal/system-test-timing.py --runs 10            # successful jobs only
  python scripts/internal/system-test-timing.py --runs 30 --all-jobs # + deadline hits in failed jobs
  ```

  The script pools every lane of the workflow; size a contended deadline from the
  macOS/Windows **integration-lane** jobs (the 2-worker ones), not the serial
  display-critical jobs. A new op that proves slow under contention gets its own
  `CONTENDED_OP_DEADLINES` entry with the max it was sized from.

- **Local debugging override.** `TERMIHUB_WAIT_SCALE` multiplies every
  budget when running locally — `0.5` makes a suspected hang fail fast, `3` gives
  a slow VM slack. It is **ignored in CI** (`GITHUB_ACTIONS=true`, with a
  warning), so no lane can reintroduce a global multiplier.
- **Forcing the contended path.** `TERMIHUB_FORCE_CONTENDED=1` makes
  `deadlines.contended()` true on any OS and worker count (`0` forces it off; unset
  = auto-detect; any other value is an error). Unlike `TERMIHUB_WAIT_SCALE` it is
  honoured in CI: the `System-Test Harness (machinery)` job runs the machinery suite
  a second time with it set and `-n 4`, so a test that only passes with serial
  budgets fails on every PR instead of only under `pytest -n` on macOS.
  Reproduce that leg locally:

  ```bash
  TERMIHUB_FORCE_CONTENDED=1 ./tests/system/pytest.sh -m "not integration" -q -n 4
  ```

  A test that needs the serial budgets pins them itself
  (`monkeypatch.setattr(deadlines, "CONTENDED", False)`), as `test_deadlines.py` does.

- **Hang guard (xdist workers).** Deadlines bound the harness's _waits_, not a
  blocking call (a pipe `close()`, a `recv` without timeout). On xdist workers
  each test phase runs under a watchdog — setup 45 min (the deployed-agent
  build runs there), call 15 min, teardown 5 min, overridable with
  `TERMIHUB_TEST_HANG_{SETUP,CALL,TEARDOWN}_SECONDS`. An overrun dumps every
  thread's stack to `tests/system/artifacts/hang-tracebacks/<worker>-<pid>.txt`,
  kills the worker's child processes and exits it: xdist reports "worker crashed
  while running <test>" and a replacement worker finishes the lane.
  `TERMIHUB_TEST_HANG_GUARD=1` forces it on in a serial run, `0` turns it off.
- **Leaked-app reaper.** Every app the harness launches (and every CLI run) carries
  `TERMIHUB_HARNESS_OWNER=<pytest pid>`. After each test, a process of the app
  binary with this session's tag that no live `AppInstance` tracks (by PID or by
  its bridge port) is killed with its tree and listed under "termihub apps left
  running by a test" in the summary, so a stray app cannot stay pinned on top
  into the separate OS-input step and break its grades. Only the tag in the
  process's own environment selects it, never the app name.

## Cross-platform shells

Fixture files the local UI suites need in the home directory are written **directly on the host disk** by `ShellFsUi` (`tests/system/termihub_harness/ui/shell_fs.py`): the app runs on the same host and inherits the runner's home, so `Path.home()` is the directory a fresh shell and file browser show. The suite then waits for the entry with `FilesUi.wait_for_file_row`, which refreshes the browser on a bounded poll. Fixture setup must not type commands into a just-started shell: on a loaded Windows runner a fresh PowerShell can still be blank when the command is sent, so it never runs.

When the shell itself is the behaviour under test, the command still has to be valid in the host's default shell, which on Windows is **PowerShell** (no `printf`/`rm -f`/`touch`). `ShellCommands` (`tests/system/termihub_harness/shell.py`, exposed as `ShellFsUi.shell`) emits the POSIX **or** PowerShell form for the host.

The cwd/`pwd`/path checks are cross-platform too: `ShellCommands` builds the `pwd`-equality markers (POSIX `[ "$(pwd)" = … ]` vs PowerShell `if ((Get-Location).Path -eq …)`), supplies per-platform scratch directories for the cwd-following tests (`/tmp`,`/etc` vs `$env:TEMP`,`$env:WINDIR`) and starting-directory values, and `is_absolute_path()` accepts a POSIX root, a Windows drive, or a UNC path — so `test_local_shell.py` and the cwd-aware `test_file_browser_local.py` tests run on every platform with no `@skip_on_windows` gate.

## Display-backed runner (frontend-dependent live E2E, macOS)

Some live suites drive a **frontend** flow that only advances while the app's JS
event loop runs. On macOS, WKWebView
**occlusion/foreground-throttles** the page's timers / `requestAnimationFrame`
whenever the window is not part of an _actively composited, foreground_ display
session, so these flows never fire headlessly. The in-app anti-throttle
mitigations (always-on-top pin, App-Nap defeat,
`NSWindowOcclusionDetectionEnabled=false` and a `document.hidden` override) are
necessary but **not sufficient** — the missing ingredient is external to the app
process.

These suites therefore require a **display-backed runner**: a live, unlocked,
composited GUI (Aqua) session, with `tests/system` run from **inside** it (never
over a plain SSH shell). The harness detects this
(`termihub_harness.display_runner.probe_display_runner`) and **skips cleanly with
a precise reason** when it is absent, rather than timing out; on a runner it
holds the display awake (`caffeinate`) and makes the app the foreground/key
application so WebKit ticks un-throttled.

To turn a **headless CI Mac** (no attached display) into a runner, give it a real
composited session — a **virtual display** WindowServer treats as real
(dummy-display driver / `BetterDummy`-style CoreDisplay virtual display), a
**Screen-Sharing / VNC** connection (which allocates a virtual framebuffer), or a
**dedicated auto-login GUI session** (loginwindow auto-login + screen-lock
disabled, runner started via a LaunchAgent or `launchctl asuser <uid>`). See the
module docstring of `tests/system/termihub_harness/display_runner.py` for the
full rationale and provisioning notes.

## Agent reconnect across a prolonged transport drop

[`tests/system/tests/test_agent_reconnect_ui.py`](../../tests/system/tests/test_agent_reconnect_ui.py)
grades the full-app agent reconnect with no operator and no display. It
connects a key-auth agent at a harness-controlled loopback sshd, opens a shell,
starts a 1 Hz counter and **severs the transport in-process** (the
deterministic `test_sever_agent_transport` bridge command). It then asserts that
the **same** tab shows **Reconnecting** (it never vanishes or spawns a
duplicate), that it re-attaches the **same** live session with the counter
caught up **past** its pre-drop value (never restarted from 0), and that the
re-attached shell is interactive. Finally it holds the endpoint down for a
**permanent** sever that parks in Reconnecting and settles a clean
**Disconnected**.

It runs on the nightly `-m integration` lane:

```bash
./scripts/test-system-py.sh -m integration -k test_agent_reconnect_ui
```

In CI the grade needs a live app→agent SSH connect (not merely an `sshd`
binary), so it stays skipped unless `TERMIHUB_LIVE_AGENT=1` is exported. The
nightly `system-integration.yml` lane sets that flag in its `display-grades` job
on all three legs. On **macOS** and **Linux** the harness `LocalAgentSshd`
stands up its own loopback `sshd` and deploys the release `termihub-agent` built
earlier in the job. On **Windows**, Win32-OpenSSH cannot run as a throwaway
unprivileged process, so the job first provisions the
[native sshd fixture](native-lanes.md#native-sshd-fixture-macos-windows-linux)
(a service, a local test user and a copy of the agent that user can run). The
harness then drives it through `NativeSshdFixture` / `local_agent_endpoint()`,
and the counter runs as a PowerShell loop, since the Windows agent's shell is
PowerShell. Once a leg opts in, an unavailable endpoint **fails** the grade
instead of skipping. A dev box (no `CI` env) always runs it.

The grade needs no foreground display: reconnect is backend-driven, so the
outcome cannot be webview-stalled, and the test-bridge anti-throttle
(`macos_unthrottle`) keeps the projection-mirror overlay ticking headless.
Process-level correctness is also proven headlessly by the Rust real-sshd
continuity tests and the frontend component tests
(`TerminalDisconnectOverlay.projection.test.tsx`, `Terminal.agent-reconnect.test.tsx`,
`Terminal.agent-reattach-scrollback.test.tsx`).

## Debugging

Run the Python harness with `--debug` to keep the app window visible and stream
bridge traffic, and pass pytest flags through for a single test:

```bash
./scripts/test-system-py.sh --debug -k terminal_creation -x -s
```
