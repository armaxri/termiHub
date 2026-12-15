# Testing Strategy for termiHub

## Overview

termiHub uses a multi-layered testing approach to ensure quality across the entire stack.

## Testing Layers

```text
┌──────────────────────────────────────────┐
│   System / E2E Tests (Python bridge)      │  ← User flows, click automation
├──────────────────────────────────────────┤
│   Integration Tests (Rust + React)        │  ← Component + Backend integration
├──────────────────────────────────────────┤
│   Unit Tests                               │  ← Individual functions
│   - Rust (cargo test)                     │
│   - React (Vitest)                         │
└──────────────────────────────────────────┘
```

## 1. System / E2E Testing (Python bridge harness)

**What it does**: Automates complete user workflows by driving a built app over
the in-app test bridge (see [test-bridge.md](test-bridge.md)).
**Use for**:

- Creating terminal connections
- Opening multiple tabs
- Split view operations
- File browser / SFTP interactions
- Infrastructure coverage against Docker fixtures (SSH, telnet, serial, …)

The system/E2E layer is the **Python bridge harness** under `tests/system/`. It supersedes the retired WebdriverIO/`tauri-driver` suites: all previously-shipped wdio specs (UI, local, infrastructure, performance) were ported to it under epic #799, the last suite retired in #1015, and the empty scaffold (`wdio.conf.js`, `tests/e2e/`, the `@wdio/*` devDependencies) was removed in #1027. Unlike the old wdio path, the Python harness works on **macOS, Linux, and Windows** — it talks to the app over a WebSocket bridge rather than a native WebView driver, so it needs no `tauri-driver`.

### Platform Support

The only remaining `tauri-driver` consumer is the smoke test (`scripts/smoke-test.sh`), which drives it directly over the W3C WebDriver protocol on Linux/Windows and falls back to process and app-log checks on macOS. `tauri-driver` still has no macOS WKWebView driver ([tauri-apps/tauri#7068](https://github.com/tauri-apps/tauri/issues/7068)); macOS-specific rendering behavior (WKWebView quirks) must be verified via [manual testing](#manual-testing). See ADR-5 in [architecture.md](architecture.md).

### Running System / E2E Tests

See [tests/system/README.md](../tests/system/README.md) for the full harness
docs and the [Comprehensive System Tests](#comprehensive-system-tests) section
below.

```bash
# Python bridge system-test harness — builds the app if needed, brings up the
# named Docker fixtures, then runs pytest
./scripts/test-system-py.sh --debug -k ssh -x -s
./scripts/test-system-py.sh --fixtures "ssh-password ssh-keys" -m integration -k ssh

# Per-machine orchestration (unit + Rust integration tests against Docker infra)
./scripts/test-system-linux.sh
./scripts/test-system-windows.sh
```

Selectors and UI-driving verbs live in the harness mixins (`tests/system/`); the
bridge dispatcher in `src/testbridge/` exposes the DOM to those verbs. New E2E
coverage is written as `pytest` tests there, not as native WebView specs.

The dispatcher is otherwise **DOM-only**, so UI that renders solely from a
backend-originated event needs `driver.emit_event(event, payload)` — a
test-mode-gated verb that injects a Tauri event through the real event bus, so
the app's own `listen` subscriptions and store-folding hooks still run. See
[Injecting backend events](test-bridge.md#injecting-backend-events-emitevent)
for the gating and payload rules.

#### Harness deadlines and timing policy (#3660)

Every harness deadline is a **named, per-operation** value in
[`tests/system/termihub_harness/deadlines.py`](../tests/system/termihub_harness/deadlines.py),
sized from timings observed in CI. There is **no global timeout multiplier**: the
old `TERMIHUB_WAIT_SCALE=2` that the macOS/Windows nightly legs set (#2690)
doubled every budget, which hid genuinely slow operations and made a real hang
take twice as long to fail (audit finding WA-CI-006, tracked together with
WA-CI-005).

| Deadline                 | Value  | Applies to                                                                       |
| ------------------------ | ------ | -------------------------------------------------------------------------------- |
| `APP_CONNECT`            | 35 s   | `Bridge.wait_for_app`: a launched app's bridge client dialling in                |
| `COMMAND`                | 10 s   | one bridge command round trip (`Driver` default)                                 |
| `LIVE_COMMAND`           | 60 s   | commands of the live-connect / SFTP suites (#2460)                               |
| `UI_WAIT`                | 20 s   | default `SystemTest.wait` poll budget (call sites pass their own)                |
| `DIAGNOSTIC_PROBE`       | 60 s   | failure-artifact probes, which must outlive `LIVE_COMMAND`                       |
| `CONTENDED_OP_DEADLINES` | per op | named ops on a macOS/Windows process that is one of >1 xdist workers (see below) |

- **Headroom rule.** A deadline is at least `HEADROOM` (2) × the largest duration
  observed for that operation in CI, rounded up to 5 s, and never below its
  serial-tuned base. Never size one from a single fast run. Size from
  _completed_ samples only, and never raise a budget for an op that timed out
  because the feature is broken (e.g. VNC open, `Save to enable`, the fit to
  stay settled, the Windows file move — they time out with a sub-second max).
- **Slow categories must be earned by data, per op (#3663).** A parallel
  macOS/Windows worker (2 xdist workers, each with a full WKWebView/WebView2 app)
  is the only contended case. There, an op keeps its serial budget unless its
  own contended max × 2 exceeds it; then it is listed in
  `CONTENDED_OP_DEADLINES` and gets `max(call-site budget, listed value)`. Serial
  runs — Linux, the display-critical grades, local — get nothing extra. The
  harness detects the case itself (`sys.platform` + `PYTEST_XDIST_WORKER_COUNT`),
  so no workflow sets anything. Commands are checked against `COMMAND` (10 s),
  the smallest budget one can run under.

  Evidence: the `[termihub-test-timing]` lines of 10 macOS, 10 Windows and 11
  Linux integration-lane jobs (2026-09-30 → 2026-10-06), plus 30 serial
  display-critical jobs. Contended maxima that needed an entry:

  | Op                                                    | OS      | Max (s) | Contended deadline |
  | ----------------------------------------------------- | ------- | ------: | -----------------: |
  | `wait:'…' in terminal output`                         | Windows |    39.1 |               80 s |
  | `wait:the shell prompt`                               | Windows |    34.4 |               70 s |
  | `wait:the terminal to report it exited`               | Windows |    34.0 |               70 s |
  | `wait:the '…' row in the terminal buffer`             | Windows |    33.3 |               70 s |
  | `wait:the active terminal's shell prompt`             | Windows |    32.2 |               65 s |
  | `wait:the shell's echo of the composed line`          | Windows |    27.5 |               55 s |
  | `wait:the PTY to report N rows x N cols`              | Windows |    25.9 |               55 s |
  | `wait:the DOM renderer to paint '…'`                  | Windows |    24.6 |               50 s |
  | `wait:connection '…'`                                 | Windows |    19.2 |               40 s |
  | `wait:the new terminal's shell prompt`                | Windows |    15.3 |               35 s |
  | `wait:'…' in window '…'`                              | Windows |    13.2 |               30 s |
  | `wait:the restored terminals to reach a shell prompt` | Windows |    10.2 |               25 s |
  | `wait:the editor status to populate`                  | macOS   |    10.1 |               25 s |
  | `command:projectionSubscribe`                         | Windows |    18.9 |               40 s |
  | `command:getState`                                    | macOS   |     8.6 |               20 s |
  | `command:click`                                       | macOS   |     5.3 |               15 s |
  | `command:screenshot`                                  | macOS   |     5.2 |               15 s |

  Most are Windows shell starts and PTY round trips; the same waits take ≤ 8.6 s
  on the serial Windows display lane, so they are contention, not slowness.
  `APP_CONNECT` has no slow category: the slowest app connect was 16.0 s (serial
  Windows display lane; 15.1 s macOS / 13.6 s Windows contended, 3.3 s Linux),
  so 2 × 16.0 → 35 s on every OS.

- **Cold WebView2 start (#6427).** The first app launch on a fresh Windows
  runner is the outlier: 9.9 s and 16.0 s when it connected, and twice past
  35 s (the WebView2 browser process idled ~30 s before starting its renderer).
  The second launch took 4–6 s to create its webview and later ones under 1 s,
  although every launch gets a fresh WebView2 user-data folder. So the Windows
  display-grades job and the Windows bulk integration lane (#6437) do not raise
  `APP_CONNECT`: each first runs `python -m termihub_harness.webview_warmup`,
  which launches the app once, waits for its bridge with a 120 s cold-start
  budget and prints the measured time. In the bulk lane the first launch was
  the slowest app-connect in each of 18 nightlies (5.6–29.5 s, p50 ~2 s).
  The app logs `boot-phase <name> +<ms>ms` lines
  (`src-tauri/src/boot/startup_phases.rs`), and an `[app-bridge-timeout]` dump
  names the last phase reached, i.e. the layer a slow launch is stuck in.

- **No blanket factor (#4216).** The old 2× `CONTENDED_UI_FACTOR` is gone and
  `ui_budget` requires an op name. Its last two users — the file-browser row
  wait (`wait:file row '…'`) and the SSH host-key prompt loop
  (`wait:the SSH host-key prompt`), which poll on their own rather than through
  `SystemTest.wait` — now record their own timing lines. With no contended data
  yet, each has a _provisional_ entry in `PROVISIONAL_CONTENDED_OP_DEADLINES`
  (40 s, i.e. 2 × their 20 s default — the same budget the factor gave them).
  Re-size them by the headroom rule, or drop them if contended max × 2 fits
  20 s, once ≥10 macOS and ≥10 Windows integration-lane jobs carry their lines.

- **Timing lines.** The harness records every app-connect, bridge command
  (`command:<action>`) and `wait` (`wait:<what>`, dynamic parts collapsed) and,
  in CI (or locally with `TERMIHUB_TEST_TIMING=1`), prints one
  `[termihub-test-timing] {json}` line per operation at session end
  (`n`/`p50`/`p95`/`max`/`deadline`/`timeouts`; xdist workers are merged).
- **Resizing.** Summarise recent runs and resize from the p95/max columns:

  ```bash
  python scripts/system-test-timing.py --runs 10            # successful jobs only
  python scripts/system-test-timing.py --runs 30 --all-jobs # + deadline hits in failed jobs
  ```

  The script pools every lane of the workflow; size a contended deadline from the
  macOS/Windows **integration-lane** jobs (the 2-worker ones), not the serial
  display-critical jobs. A new op that proves slow under contention gets its own
  `CONTENDED_OP_DEADLINES` entry with the max it was sized from.

- **Local debugging override.** `TERMIHUB_WAIT_SCALE` still multiplies every
  budget when running locally — `0.5` makes a suspected hang fail fast, `3` gives
  a slow VM slack. It is **ignored in CI** (`GITHUB_ACTIONS=true`, with a
  warning), so no lane can reintroduce a global multiplier.
- **Forcing the contended path (#5590).** `TERMIHUB_FORCE_CONTENDED=1` makes
  `deadlines.contended()` true on any OS and worker count (`0` forces it off; unset
  = auto-detect; any other value is an error). Unlike `TERMIHUB_WAIT_SCALE` it is
  honoured in CI: the `System-Test Harness (machinery)` job runs the machinery suite
  a second time with it set and `-n 4`, so a test that only passes with serial
  budgets (#5543) fails on every PR instead of only under `pytest -n` on macOS.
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
  while running <test>" and a replacement worker finishes the lane (#4017).
  `TERMIHUB_TEST_HANG_GUARD=1` forces it on in a serial run, `0` turns it off.
- **Leaked-app reaper.** Every app the harness launches (and every CLI run) carries
  `TERMIHUB_HARNESS_OWNER=<pytest pid>`. After each test, a process of the app
  binary with this session's tag that no live `AppInstance` tracks (by PID or by
  its bridge port) is killed with its tree and listed under "termihub apps left
  running by a test" in the summary. Such a stray app stayed pinned on top into
  the separate OS-input step and broke its grades (#5086). Only the tag in the
  process's own environment selects it, never the app name.

#### Display-backed runner (frontend-dependent live E2E, macOS)

Some live suites drive a **frontend** flow that only advances while the app's JS
event loop runs. (The agent-reconnect grade used to be the sharpest such case,
but it is now backend-driven and runs headlessly — see
[the automated reconnect grade](#backend-driven-agent-reconnect-across-a-prolonged-transport-drop-24762512).)
On macOS, WKWebView
**occlusion/foreground-throttles** the page's timers / `requestAnimationFrame`
whenever the window is not part of an _actively composited, foreground_ display
session, so these flows never fire headlessly. The in-app anti-throttle
mitigations (always-on-top pin #957, App-Nap defeat +
`NSWindowOcclusionDetectionEnabled=false` + `document.hidden` override #2523) are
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
full rationale and provisioning notes (#2526).

#### Backend-driven agent reconnect across a prolonged transport drop (#2476/#2512)

**Now automated — no operator, no display (#2574).** The full-app agent-reconnect
UI grade is an automated bridge system-test:
[`tests/system/tests/test_agent_reconnect_ui.py`](../tests/system/tests/test_agent_reconnect_ui.py).
It drives the real app through the complete cycle — connect a key-auth agent at a
harness-controlled loopback sshd, open a shell, start a 1 Hz counter, **sever the
transport in-process** (the deterministic `test_sever_agent_transport` bridge
command from #2573), assert the **same** tab shows **Reconnecting** (never
vanishes or spawns a duplicate), let it re-attach the **same** live session with
the counter caught up **past** its pre-drop value (never restart-from-0), confirm
the re-attached shell is interactive, then hold the endpoint down for a
**permanent** sever that parks in Reconnecting and settles a clean **Disconnected**.

It runs on the nightly `-m integration` lane:

```bash
./scripts/test-system-py.sh -m integration -k test_agent_reconnect_ui
```

On CI the grade carries a skip-guard (#2631): it needs a live app→agent SSH
connect (not merely an `sshd` binary), so it stays skipped unless
`TERMIHUB_LIVE_AGENT=1` is exported. The nightly `system-integration.yml` lane
sets that flag in its `display-grades` job on all three legs. On **macOS**
(#2579) and **Linux** (#2669, the intent of the closed #2634) the harness
`LocalAgentSshd` stands up its own loopback `sshd` and deploys the release
`termihub-agent` built earlier in the job, so the grade runs unattended there, no
operator and no foreground display. The Linux leg was enabled once #2646 restored
the headless ubuntu app launch. On **Windows** (CI-020, TIN-007) Win32-OpenSSH
cannot run as a throwaway unprivileged process, so the job first provisions the
[native sshd fixture](#native-sshd-fixture-macos-windows-linux--ci-020-tin-007)
(a service, a local test user and a copy of the agent that user can run). The
harness then drives it through `NativeSshdFixture` / `local_agent_endpoint()`,
and the counter runs as a PowerShell loop, since the Windows agent's shell is
PowerShell. Once a leg opts in, an unavailable endpoint **fails** the grade
instead of skipping. A dev box (no `CI` env) always runs it.

Unlike the retired manual grade it does **not** need a foreground display: the
client reconnect engine was deleted (#2558) and reconnect is backend-driven
(#2560), so the outcome cannot be webview-stalled, and the test-bridge
anti-throttle (`macos_unthrottle`) keeps the projection-mirror overlay ticking
headless. The retired operator harness (`scripts/internal/verify-agent-reconnect.sh`

- `agent-reconnect-transport.sh`) and the log-based `test_agent_reconnect_live.py`
  are removed. Correctness at the process level is additionally proven headlessly by
  the Rust real-sshd continuity tests (#2553/#2573) and the frontend component tests
  (`TerminalDisconnectOverlay.projection.test.tsx`, `Terminal.agent-reconnect.test.tsx`,
  `Terminal.agent-reattach-scrollback.test.tsx`).

### On-demand full product run (#5518)

The product run replaces hand-run product tests. It is **triggered by hand only**, never part of the per-PR or nightly lanes: tests marked `product_run` are deselected unless pytest gets `--product-run`, and the test inventory counts them as manual. A runner can execute it unattended on dispatch; see [Product run in CI](#product-run-in-ci-7310).

```bash
./scripts/internal/product-run.sh            # opens the live progress page
./scripts/internal/product-run.sh --help     # --config, --build, --unattended, --keep-serving, --real-pointer
```

The test app downloads its remote agent from the release tag it was built with. `build-system-test-app.sh` builds a local test app against **develop's** agent (`dev-develop-latest`) whatever branch it is on, because any other branch would bake in main's `dev-latest` (#7447). Set `TERMIHUB_BUILD_BRANCH` to override; CI keeps its checked-out branch. The run report's header shows the tag as "remote agent …" (also in `run-info.json`).

```mermaid
flowchart LR
    A[product-run.sh] --> B[page server on 127.0.0.1]
    A --> C["pytest --product-run -m product_run"]
    C --> D[test app, isolated profile]
    C --> E["status.json / status.js"]
    C --> F["shots/&lt;step&gt;.png + manifest.json"]
    B --> G[progress page]
    E --> G
    G -- Done button --> H["human/&lt;token&gt;.json"]
    H --> C
```

- **Setup input:** optional `product-run.local.json` at the repo root (gitignored; template `product-run.local.json.example`) for a Raspberry Pi SSH host, a serial device and RDP/VNC hosts. No secrets go into it. A step whose input is missing is reported as **not tested** with the reason.
- **Isolation:** the harness's temporary `TERMIHUB_CONFIG_DIR`/`TERMIHUB_LOG_DIR`, a scratch `HOME`/`XDG_*`/`ZDOTDIR`/`HISTFILE` under the run directory and an own keychain namespace (`TERMIHUB_DEV_NAME=product-run-<run id>`), whose items the script deletes at the end.
- **Output:** `tests/system/artifacts/product-run/<run id>/` with `index.html` (the page; it also works opened as a file), `status.json`, `results.json` (per step: id, title, status `pass`/`fail`/`not-tested`/`human`, evidence, screenshots), `shots/<step>.png` window captures found by the test app's PID (each taken only once the screen is settled: the `renderSettled` bridge query reports no visible lazy-load spinner or skeleton, the expected form visible, fonts loaded and two idle animation frames; a screen that never settles fails the step instead of capturing a spinner, #5643); a step that declares `expect_testid` must have that element in frame for its main capture, else the step fails as a clearly labelled **harness error (wrong screen)** and its failure capture never reaches a reviewer — a step whose body closes what it shows takes its main capture with `self.shot()` before that cleanup, #5857, and `shots/manifest.json` (step, what the screen should show, theme, window size) for the UI-review agents.
- **Phases:** the 2026-11-12 checklist (`test_product_run.py`), SSH (`test_product_run_ssh.py`: host-key prompt, remembered and changed keys, key / passphrase / agent / password / keyboard-interactive auth, jump host, server-side drop + Reconnect, bastion drop + auto-reconnect, Raspberry Pi) and the SFTP file browser (`test_product_run_files.py`: list, navigate, create, rename, delete, upload, download, drag, long path, remote → local paste) and the maintainer's UI complaints (`test_product_run_complaints.py`: automations listed by name with no step count, #5519; the file browser's one-line action row with a "…" menu, #5520; long paths that keep the leaf folder visible, #5521; graded from the `measureElement` bridge verb at the normal and the minimum sidebar width). Connection-type icons (`test_product_run_type_icons.py`, #5622): an SSH, a VNC and a local connection show three different sidebar glyphs, read from the `data-icon` attribute of each row's `connection-icon-<id>`; SSH is never a Wi-Fi glyph and VNC never the `>_` glyph. Credential feedback (`test_product_run_credential_feedback.py`, #5629): switching to a master password is confirmed once (the banner, no toast), a wrong master password leaves Unlock the primary button and marks the field invalid, and the OS Keychain switch confirmation names its action and says the vault is kept. Security with no storage (`test_product_run_cred_none_state.py`, #5685): the storage-off lines name the options as their cards do ("OS Keychain or Master password") and no New shared credential or Open backup & restore button is offered. Settings grouping (`test_product_run_settings_grouping.py`, #5860): the nav groups settings by object (Connections with Connection defaults, Serial, Monitoring and External files; Automation with Schedules; Plugins and Open in termiHub under General; Backup & restore and Import & migration under Security and data; only X server and Portable mode folded under Advanced), Settings ▸ Schedules opens the one list in the Automations sidebar instead of showing a second one, Security points to Backup & restore instead of its own password export, and Backup & restore restores an older password export. Restore with no storage (`test_product_run_restore_storage_off.py`, #5631): the restore preview says "Credentials will not be restored.", names the options in the Credentials row, offers "Set up storage…" (the storage chooser, after which Credentials can be restored), and "Restore and restart" is a filled button, never the Preview success state. Restore defaults (`test_product_run_backup_restore_defaults.py`, #5824): the restore preview never defaults to Replace (mergeable sections start ticked on Merge, Settings starts unticked with "stay as they are"), opens with the backup's origin, says restored passwords stay locked with the master password, and ticking Settings brings the replace warning, a red action and selects of one width. Undo restore (`test_product_run_restore_undo.py`, #6819): restoring Connections with Replace and the safety copy on restarts termiHub into a "Backup restored" notice that names the backup and the parts (the connection made after the backup is gone, the copy is in `restore-safety/` and its key in the run's own keychain service); Undo restore asks first, restarts again into "Restore undone" with the replaced connection back, no copy and no key left, and no secret of the run readable in the config dir. The class first asserts the app runs in the run's `product-run-<id>` keychain namespace and scratch profile, and restores nothing otherwise. Backup secrets (`test_product_run_backup_secrets.py`, #5847): Back up asks for one secret per step ("Step 1 of 3 · What to back up" with no password field, then the backup passphrase under "Everything in this file is locked with the backup passphrase.", then the master password on its own last step), the section list never scrolls inside the dialog, the empty kinds are one short line, and the settings page says "Back up…" with a one-line description. Restore scroll (`test_product_run_restore_scroll.py`, #5935): the restore preview's section list never scrolls or clips inside the dialog, kinds the backup holds nothing for are one short line naming them in its tooltip (no row reads "0 in backup"), Credentials follow Connections, and Settings stays unticked. Session end live (`test_product_run_session_end_live.py`, #5966): the run's native sshd drops an SSH session server-side and the status-bar SSH chip is graded live, greyed and named "Not connected." while down and normal again after Enter reconnects it, and Enter in a local terminal whose shell exited restarts it; the key goes through the `terminalKey` bridge verb, which types into xterm's input like a real key.
- **SSH hosts** (`termihub_harness/product_run/hosts.py`): the run starts the native sshd fixture (`native-sshd-fixture.sh up --jump-host --scratch-home`, unprivileged, key auth only, state under the run dir, `down` at the end) and a private `ssh-agent` with the fixture key, which is the app's only `SSH_AUTH_SOCK`. The Docker password and two-factor hosts are used only when a container runtime already works; the run never starts a VM, so without one those two steps are not tested and the page lists a setup hint at the top saying so.
- **Credentials, backup, RDP / VNC, monitoring, settings and themes** (#5537): `test_product_run_creds.py` grades the three credential stores (none, master password, OS keychain) with save, resolve on reconnect and after a restart, lock / unlock, a refused wrong master password, removal and migration between stores, then a backup with credentials, a profile wipe and a restore. The keychain is used only under the run's own service `termiHub-dev-product-run-<run id>` and read by attributes only (no prompt). Touch ID and the OS check before exporting keychain secrets are human steps. `test_product_run_desktop.py` connects VNC to a stdlib scripted server (`termihub_harness/vnc_server.py`, direct and over an SSH tunnel through the native sshd) and RDP to the sidecar's scripted server, uses real `rdp` / `vnc` hosts from the input file when given, grades host monitoring on the native sshd (stats update; a variant sshd whose exec sessions find no `sh` shows "not supported on this host"), opens every settings category without a JavaScript error, checks that numeric settings show their value in effect (#5554), and applies every built-in theme with captures of the main surfaces and a text-contrast grade.
- **Automations, agent, serial and telnet** (#5536): automations (`test_product_run_automations.py`: a macro created, edited and played on a local shell and over SSH, graded on the `$HOME` it printed; a workflow with a wait and a wait-for-output step run on both terminals at once; an on-output-match trigger; run history; the command palette; a 1-minute schedule; the boot migration to `automations.json` in `test_product_run_automation_migration.py`, #5970: legacy `macros.json` / `workflows.json` with an id collision and `run-macro` references are seeded before launch, converted with the converter's id rules and `migratedFrom` hashes while the legacy files stay byte-unchanged with one `.pre-automations.bak` each, a relaunch changes nothing, and an older build's `macros.json` edits are merged back, a both-sides edit as a `… (from older version)` copy), the one Automation history in `test_product_run_automation_history.py` (#5818, slice 9: a row run, a palette run and a nested `run-automation` run each leave one record with its unified origin label, rows show only the name, a status dot and the time, filtered by automation and cleared per automation after a confirmation), the one Automations sidebar in `test_product_run_automation_sidebar.py` (#5818, slice 6: a typed, a triggered and a scheduled automation in one list of names and states, every row action, run and stop, search, the narrowest sidebar, Run local process not offered without experimental features, the hidden-views migration), the remote agent (`test_product_run_agent.py`: the dev agent deployed to the run's sshd through the real "Set up agent" wizard and checked on disk, connect, a shell and the file browser through the agent, disconnect/reconnect, the update banner, and a fresh agent's row graded for its name shown as typed, a neutral "Not connected" dot with a Connect action and no stray period in the empty state, #5621), serial (`test_product_run_serial_telnet.py`: a `socat` virtual port with a small device that answers `ID?`, unplugged and plugged back in at the same path for auto-reconnect; the physical adapter from `serial.device` with unplug/replug human steps) and telnet against the run's own unprivileged server (`termihub_harness/product_run/telnet_server.py`: NAWS and terminal type, manual and auto-login, server-side drop and Reconnect). The runner builds the dev agent when it is missing.
- **Raspberry Pi and second display** (#470, #473, MT-NIN-03): `test_product_run_raspberry_pi.py` runs the 2026-12-11 hands-on walk unattended against the Pi in `raspberry_pi` (key auth): a forced fresh "Set up agent" (host key trusted, Linux aarch64 / `linux-arm64` detected, installed, connected), `uname -m` in an agent shell, the deployed binary checked against the app's cached download (SHA-256), an aarch64 static ELF whose `--version` matches what it reported, the file browser on the Pi's home, the monitoring figures (the Pi's `MemTotal`, not this Mac's), `top` redrawn cleanly after the window shrinks and grows (graded from the buffer cell model and the grid size), a background session kept with its marker and shell PID across an agent disconnect + reconnect, and with `raspberry_pi.serial_device` the FT232R in the port list with its USB identity, a loopback echo shown once, unplug (waiting strip), replug (same session reopens) and Stop reconnecting (stays stopped after a replug). Unplug and replug run without hands: the hub port the adapter sits on is disabled and enabled in sysfs over ssh, which re-enumerates the adapter with a USB reset like a pulled cable (passwordless `sudo` on the Pi; the run refuses a hub, an odd sysfs name, a missing port `disable` file or a different vendor, and always enables the port again). A driver unbind/bind is not used: it does not reset the device, and an FT232R then drops the first packet written after the replug (#7509); `raspberry_pi.serial_replug` is `auto` (default, ask the operator when sysfs is not available), `sysfs` or `manual`. `test_product_run_second_display.py` moves the window onto each display of a different scale factor (`moveWindow`) and drops a file just right of the split divider there through the synthesised drag-drop events: only the right pane highlights and receives the quoted path. With one display it is not tested. `test_product_run_finder_drop.py` (#5093) does the same drop with a **real Finder drag** on the Retina (scale 2) display, so AppKit's own point conversion is graded too: a scratch file revealed in Finder (`open -R`, its item found through the Accessibility API on Finder's PID) is dragged with CGEvents at the HID tap and released just right of the divider; only the right pane's overlay may show and only the right pane may receive the quoted path. Run it alone with `scripts/internal/product-run.sh --real-pointer -- tests/test_product_run_finder_drop.py`. It is not tested (never failed) without a Retina display, without `--real-pointer`, while another termiHub runs (the installed app included), or without the Accessibility permission for the app the run was started from, which the reason names (System Settings > Privacy & Security > Accessibility).
- **Local shells** (`test_product_run_local_shells.py`): the new connection editor offers exactly the zsh, bash, fish and PowerShell 7 that are installed at a path the app looks at; each installed one opens a tab with Command Marks on, answers one probe line with its own name, `6*7` worked out by the shell, its version and the run's scratch `HOME` (`termihub_harness/product_run/local_shells.py`), and gets a failure and a success mark for `false` and `true`. A shell that is not installed is not tested, naming the paths looked at. No Docker and no fixture server.
- **Import & migration** (`test_product_run_imports.py`): every importer on Settings ▸ Import & migration runs against a fixture from `termihub_harness/product_run/imports.py` (invented `example.test` hosts). `~/.ssh/config` is written into the run's scratch `HOME` (never the real one): the dialog lists the three concrete hosts with target and jump host and no pattern block, the import saves user, host, port and jump chain into a folder, and a second import of the same config adds nothing: every host is marked as already in the folder and skipped. A CSV inventory is onboarded from one of those as the template, skipping the host already in the folder and saying so. A connections JSON export is previewed ("Found 2 connections, 1 folder") and imported, and a second export that repeats two reports "Imported 1 connection, skipped 2 that already exist". The committed MobaXterm fixture is picked through the stubbed file dialog: the preview shows type, target and folder per session and the Browser session under "Not imported" with its reason, and the import recreates the folders, resolves the key path into the scratch home and stores no password. Finally every imported connection must have a visible sidebar row.
- **Screen:** macOS must stay unlocked during the run (WKWebView stops painting and answering the bridge when locked). The runner refuses a locked screen and holds a `caffeinate` display assertion while it runs.
- **Human steps** (OS security sheets, physical actions) pause the run and show a prompt with a **Done** button on the page, retitle the page "Your turn" and post a macOS notification; `--unattended` records them as not tested. A keychain store switch asks only while a macOS keychain prompt (a `SecurityAgent` window) is on screen; a switch that stalls without one fails with the store status and the app log.
- **Builds:** `--build` rebuilds the test app, the RDP sidecar and its `rdp_test_server` example (`TERMIHUB_SKIP_RDP_HELPER=1` opts out); without `--build` the runner builds only a missing test app, without the sidecar.
- **Hover grades:** `with self.hovered(testid):` renders the hover for real — the OS pointer when global input is allowed (`--real-pointer`; refused while any other termiHub, the installed app included, is running), else the bridge's `forceHover` verb paints the app's own `:hover` rules. The evidence says which.
- **UI review (#5538):** after every run the script writes `review/` — `review-brief.md` (product context, per surface every screenshot with what it should show and the step's grade), `review-request.json` (one reviewer entry per surface with a self-contained prompt, theme and window size) and `contact/<surface>.png`. The coordinator spawns one read-only reviewer agent per entry; each writes `review/findings/<surface>.json` (schema: `termihub_harness/product_run/review_schema.py`). `scripts/internal/product-run-review.py merge <run>` validates them, dedupes into `review/findings.{md,json}` and the page shows a **UI review** section.

- **Grades and the review loop (#5817):** each reviewer also grades its surface 1–5, usability first (task success, understandability, recognisability, error recovery, then looks), and every finding carries the user `task` it gets in the way of and a concrete `recommendation`. Older findings files without a `grade` still merge (`suggestion` counts as the recommendation). `merge` writes `review/grades.json` (lowest grade per surface, previous grade and change), `review/history.json` (grade per round across linked runs) and a grade table at the top of `findings.md`; the page shows each surface's grade trend. To loop a weak surface after its fix landed:

  ```bash
  ./scripts/internal/product-run.sh --loop chooser,settings --dry-run   # decision + selected tests
  ./scripts/internal/product-run.sh --loop chooser,settings [--target-grade 4] [--max-rounds 3]
  ```

  The loop starts from the newest graded run (or `--previous DIR`) and re-runs only the tests behind the surfaces still below the target, plus the tests holding steps they `require`. Each step records its pytest node id; older runs fall back to a scan of `tests/system/tests/test_product_run*.py`. The new run dir links back through `review/previous-run` and `loop.json`. Its review request covers only the looped surfaces, and each prompt carries the previous grade, findings and trend: the reviewer gives a `fixed` / `still-present` / `regressed` / `unclear` verdict on each previous finding. It also lists the PRs that touched the surface since the previous run (`git log --first-parent` between the runs' commits from `run-info.json`, on the surface's test files and the app files named after it; best effort). Stop rule: `done` once every looped surface reaches the target (exit 0), `escalate` once `--max-rounds` loop rounds ran (exit 4); a round whose grades are not merged yet cannot be planned (exit 2). The decision is also printed by `merge` and stored in `history.json`.

  ```mermaid
  flowchart LR
      A[full run] --> B[prepare] --> C[independent reviewers] --> D[merge: grades + history]
      D -->|below target| E[fix] --> F["product-run.sh --loop"] --> B
      D -->|target reached| G[done]
      D -->|rounds used up| H[escalate]
  ```

  Coordinator note: the scripts only prepare requests; the coordinator spawns the reviewers. A reviewer must not have built or fixed the surface, so pick one who authored none of the PRs in its `touched_prs`, and use a fresh reviewer every round.

#### Product run in CI (#7310)

[`product-run.yml`](../.github/workflows/product-run.yml) runs
`scripts/internal/product-run.sh --unattended --no-open` on an `ubuntu-24.04`
runner under Xvfb, with the test app Dev Build staged (see
[Post-merge smoke](#post-merge-smoke-7310)), so it builds nothing. Human steps
and steps whose setup input is missing are reported as **not tested**; a failed
step fails the job. The job summary lists the counts and every step that did not
pass; the page, `results.json`, the screenshots and the UI-review hand-off are
uploaded as the `product-run` artifact.

It is a **weekly lane** (Saturdays, `11 8 * * 6`, after the release dry run):
`scheduled-dispatch.yml` dispatches it from the `product-run.yml` entry in
`LANES` (`scripts/internal/scheduled-lanes.mjs`), and the heartbeat watches it.
It was dispatch-only until its first green run (49017163391, 2026-12-12). Start
it by hand any time:

```bash
gh workflow run product-run.yml --ref develop
```

Do not add a `schedule:` to `product-run.yml` itself: a cron fires only from
`main`'s copy of the file and would run `main`'s YAML (#4847).
`test-app-artifact.test.mjs` asserts the lane is registered and the file has no
schedule of its own.

- **Writing a phase:** a `SystemTest` suite with `ProductRunUi` first in its bases (`termihub_harness/product_run`) wraps each check in `with self.step(id, title, expect=...)`. A failed step fails only that step; the test fails at the end of its call phase. See `tests/system/tests/test_product_run.py`.

## 2. Component Integration Tests

**What it does**: Tests React components with backend integration
**Use for**: Terminal component, connection settings, file browser

### Setup (Vitest + React Testing Library)

```bash
npm install --save-dev \
  vitest \
  @testing-library/react \
  @testing-library/user-event \
  @testing-library/jest-dom \
  @vitest/ui
```

### Example Component Test

```typescript
// src/components/Terminal/Terminal.test.tsx
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Terminal } from './Terminal';
import { mockIPC } from '@tauri-apps/api/mocks';

describe('Terminal Component', () => {
  beforeEach(() => {
    // Mock Tauri IPC
    mockIPC((cmd, args) => {
      if (cmd === 'create_terminal') {
        return Promise.resolve('session-123');
      }
      if (cmd === 'send_input') {
        return Promise.resolve();
      }
      return Promise.reject('Unknown command');
    });
  });

  it('renders terminal and accepts input', async () => {
    render(<Terminal sessionId="test-session" />);

    const terminal = screen.getByTestId('terminal-viewport');
    expect(terminal).toBeInTheDocument();

    // Simulate typing
    await userEvent.type(terminal, 'ls -la{Enter}');

    // Verify input was sent to backend
    await waitFor(() => {
      expect(mockIPC).toHaveBeenCalledWith('send_input', {
        sessionId: 'test-session',
        data: expect.stringContaining('ls -la')
      });
    });
  });

  it('handles terminal resize correctly', async () => {
    const { container } = render(<Terminal sessionId="test-session" />);

    // Simulate window resize
    window.innerWidth = 1920;
    window.innerHeight = 1080;
    window.dispatchEvent(new Event('resize'));

    await waitFor(() => {
      const terminal = container.querySelector('.xterm-viewport');
      expect(terminal).toHaveStyle({ width: '100%' });
    });
  });
});
```

### Running Component Tests

```bash
# Run all component tests
pnpm test

# Watch mode (during development)
pnpm test:watch

# With UI (visual test runner)
pnpm test:ui

# Coverage report
pnpm test:coverage
```

### Accessibility (a11y) regression net (TFE-012)

Component tests double as an **automated accessibility net**: `jest-axe` + `axe-core`
run the [axe](https://github.com/dequelabs/axe-core) rule set against a rendered
component under jsdom and fail when a role, accessible name, `aria-*`, or invalid-attribute
regression appears. The matcher (`toHaveNoViolations`) is registered globally in
`src/test/setup.ts`; the shared helper lives in `src/test/axe.ts`.

Add an a11y test alongside a component's other tests — render it, then assert zero
violations:

```tsx
import { checkA11y } from "@/test/axe";

it("has no a11y violations", async () => {
  act(() => root.render(<MyComponent aria-label="…" />));
  expect(await checkA11y()).toHaveNoViolations();
});
```

`checkA11y()` audits `document.body` by default, which also covers Radix content that
portals out of the render container (Modal, Select, dialogs). It disables only the
page-scope landmark/heading rules (`region`, `landmark-one-main`, `page-has-heading-one`),
which don't apply to a component rendered in isolation; every content rule stays on.
`color-contrast` needs layout jsdom lacks, so axe reports it as _incomplete_ (never a false
violation). The seed covers the shared `ui/` primitives plus key dialogs
(`ShortcutsOverlay`, `TrustPrompt`) — extend it as components change. **Real violations
must be fixed, never suppressed**: if one is too large to fix in scope, leave that component
out of the net and file a `Ready2Implement` follow-up rather than shipping a red suite.

### Lazy-import guard (#5370)

A test that ends while a `React.lazy` import is still loading corrupts the
coverage report of the lazily imported module. V8 reports the half-loaded module
with `startOffset` 0, and when `@vitest/coverage-v8` reads that entry last, every
range in the file shifts by the module-wrapper length (#5358).

`src/test/lazyImportGuard.ts` (installed from the setup file, which wraps
`React.lazy` through `vi.mock("react")`) prevents this. After each test and each
test file, it waits for any lazy import still in flight and then **fails** the
test, naming the module. To fix a flagged test, stub the lazy surface with
`vi.mock` when the test does not need it, or await what the lazy component
renders when it does.

### Console output guard and `act()` (#3356)

Component tests drive React directly (`createRoot` + `act` from `"react"`).
`src/test/setup.ts` sets `IS_REACT_ACT_ENVIRONMENT = true` once for the whole suite;
do not toggle it per file. Before #3356 the flag was unset, and the resulting
"not configured to support act(...)" warnings (~1 GB of stderr per run) pushed the
Windows `Run Tests` CI log past 900 MB.

`src/test/consoleGuard.ts` (installed from the setup file) keeps the log from
regrowing:

- a test **fails** if it logs an environment-misconfiguration warning (the
  act-environment warning above);
- a test **file fails** when its combined console output exceeds a per-file
  budget (96 KiB). A budget rather than zero-tolerance, because React's
  "update … not wrapped in act(...)" warning is timing-dependent and a strict
  check would flake on a loaded Windows runner.

The suite prints no "not wrapped in act(...)" warnings (#3860). When checking
for them, run vitest with `--reporter=default`: when vitest detects a coding
agent (for example `AI_AGENT` or `CLAUDECODE` is set) it picks a reporter that
hides console output from passing tests, so a plain `pnpm exec vitest run <file>`
can show zero warnings for a file that does emit them.

Output a test silences on purpose (`vi.spyOn(console, "error").mockImplementation(…)`)
is not counted. When a file goes over budget, rerun it with
`TERMIHUB_TEST_CONSOLE_TRACE=1` to append the JavaScript stack to every console
call. For an "update … not wrapped in act(...)" warning, that stack names the
promise, timer, or subscription that updated state after `act()` returned. The
usual fixes are:

- mount inside `await act(async () => root.render(…))` followed by `await flushAsync()`
  (from `src/test/flushAsync.ts`) so mount-time async work (region subscriptions,
  fetches) settles inside `act`;
- resolve a test-controlled deferred promise inside `act`, not after the last assertion;
- wrap store updates (`useAppStore.setState`) and dispatched DOM events that
  re-render a mounted component in `act`.

Locally, vitest hides console output of passing tests when it detects an AI agent
(`AI_AGENT`, `CLAUDECODE`); use `--reporter=default` to see what CI prints.

## 3. Rust Backend Tests

**What it does**: Unit and integration tests for Rust code
**Use for**: Terminal backends, SSH logic, serial port handling

### Example Rust Test

```rust
// src-tauri/src/terminal/local_shell.rs
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_shell_detection() {
        let shells = detect_available_shells();
        assert!(!shells.is_empty(), "Should detect at least one shell");
    }

    #[tokio::test]
    async fn test_local_shell_spawn() {
        let config = ShellConfig {
            shell_type: ShellType::Bash,
        };

        let mut backend = LocalShell::new(config).unwrap();
        let session_id = backend.spawn().await.unwrap();

        assert!(!session_id.is_empty());
    }

    #[tokio::test]
    async fn test_terminal_input_output() {
        let mut backend = LocalShell::new(ShellConfig::default()).unwrap();
        backend.spawn().await.unwrap();

        // Send command
        backend.send_input(b"echo test\n").await.unwrap();

        // Read output
        let output = backend.read_output().await.unwrap();
        assert!(String::from_utf8_lossy(&output).contains("test"));
    }
}
```

### Running Rust Tests

```bash
cd src-tauri

# Run all tests
cargo test

# Run specific test
cargo test test_shell_detection

# Run with output
cargo test -- --nocapture

# Run in parallel
cargo test -- --test-threads=4
```

#### How CI runs the Rust tests

The _Run Tests_ legs do not run a single `cargo test --workspace`. They call
[`scripts/internal/ci-rust-tests.sh`](../scripts/internal/ci-rust-tests.sh), which splits
the run in two (CI-013): a **bulk** phase at default parallelism (plus doc-tests), then a
**heavy** phase with `--test-threads=2` that runs only the contention-sensitive suites
(PTY shells, the embedded russh reconnect tests, the reconnect redrive, remote-forward
relays). One filter list drives both phases, so every test runs exactly once. If a
suite flakes only under load, add its module path to `HEAVY_FILTERS` in the script,
then run `scripts/internal/ci-rust-tests.sh list` to confirm the partition is still
exact.

On Linux the bulk phase is also split across runners (#5465): Code Quality runs two
`Run Tests (ubuntu-latest, k/2)` legs, each with `CI_RUST_TESTS_SHARD=k/2`, which makes the
script pass nextest `--partition hash:k/2`. Nextest picks a test's shard from a hash of its
binary and name, so the shards are disjoint and together cover the bulk set. Shard 1 runs
the once-only work: the doc-tests, the heavy phase and the real-keychain tests. It also runs
`ci-rust-tests.sh shards`, which lists every partition and fails unless each bulk test is in
exactly one of them. Run the same check locally with
`CI_RUST_TESTS_SHARD=1/2 scripts/internal/ci-rust-tests.sh list` (sharding needs nextest).

The phases run under [cargo-nextest](https://nexte.st) with the `ci` profile in
[`.config/nextest.toml`](../.config/nextest.toml) (#5345). Every test gets a per-test
timeout: it is reported SLOW after 60s and killed after 180s, which fails the run with the
test's name (`TIMEOUT`) instead of a hung test eating the whole job. A few tests whose own
deadline is longer get a longer kill there. The run never stops at the first failure, and
each phase writes a JUnit report to `target/nextest/ci/junit-<phase>.xml` (uploaded as an
artifact when the leg fails). Doc-tests still run under `cargo test --doc`. Nextest runs
every test in its own process, so serial_test's in-process `#[serial(key)]` lock no longer
serializes anything across tests: each key needs a nextest test group of the same name
with `max-threads = 1` in `.config/nextest.toml`, and `ci-rust-tests.sh list` fails when one
is missing. To run the suite the CI way locally, install the version pinned in
[`.github/cargo-tools.json`](../.github/cargo-tools.json) (`cargo install --locked
cargo-nextest@<version>`) and run `cargo nextest run --profile ci --workspace --all-features`.
Without nextest the script falls back to `cargo test`.

The Windows legs (Code Quality's post-merge `Run Tests (windows-latest)` and `agent.yml`'s
post-merge `build-windows`) also stage the sideloaded ConPTY host (#4121) with
`scripts/internal/fetch-conpty.sh --dest` and export its directory as
`TERMIHUB_TEST_CONPTY_DIR`. [`core/tests/sideloaded_conpty.rs`](../core/tests/sideloaded_conpty.rs)
preloads that `conpty.dll` and runs a real PTY session on it (#4130): the SIXEL DCS must
arrive byte for byte, and the host's opening cursor and DA1 queries must be answered and
stripped without the 3 s DA1 stall. Locally it skips without the variable; on a GitHub
runner it fails.

All phases share one build: a later phase must find every workspace crate fresh. The
bulk phase builds first and fails if a workspace build script emits a
`rerun-if-changed` path that does not exist, because cargo treats a missing path as
always stale and would recompile that crate, and every crate above it, on each cargo
invocation (#3909). To see why cargo rebuilds a crate, run the same command again with
`CARGO_LOG=cargo::core::compiler::fingerprint=info`.

#### Ignored tests: every `#[ignore]` is bound (#5177)

An `#[ignore]` is a claim that someone runs the test somewhere. The reason string
must say who, with at least one binding that
[`scripts/internal/check-ignored-tests.mjs`](../scripts/internal/check-ignored-tests.mjs)
verifies (in _Rust Code Quality_, _Workflow Lint_ and `scripts/check.sh`):

| Binding                      | Meaning                                                                                                                                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lane: <workflow>.yml#<job>` | A CI job that runs it. The lane must be in the script's `LANES` registry, the job must exist, its run steps (or the script it calls) must pass `--ignored`, `--include-ignored` or `--run-ignored`, and must name the test or its `--test <binary>`. |
| `manual: MT-<AREA>-<n>`      | A manual test defined in this document and named in a test docstring of a guided-manual (`pytest.mark.manual`) suite in `tests/system/tests/`, so the release-gate manual run walks it (#5415).                                                      |
| `quarantine: #<n>`           | The open issue tracking a quarantined test (for example a `cfg_attr(windows, ignore = …)` flake).                                                                                                                                                    |
| `helper: <test fn>`          | Not a test: a child-process helper that the named test in the same file runs with `--ignored`.                                                                                                                                                       |

Example: `#[ignore = "needs a public HTTPS host (#4818); lane: plugin-sandbox-nightly.yml#plugin-tls-handshake"]`.

The check also keeps the inventory below in sync: a new ignored test needs a row, and a
removed one must lose its row. To add a lane, add the job to `LANES` in the script.

<!-- ignored-tests:begin -->

| File                                                       | Test                                                                 | Why it is ignored                                         | Binding                                                                                                             |
| ---------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `agent/tests/docker_deferred_update_integration.rs`        | `deferred_update_applies_on_last_docker_disconnect`                  | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/docker_integration.rs`                        | `test_docker_session_basic`                                          | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/docker_integration.rs`                        | `test_docker_session_recovery`                                       | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/docker_integration.rs`                        | `test_docker_resize`                                                 | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/docker_integration.rs`                        | `test_docker_kill`                                                   | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/docker_integration.rs`                        | `test_docker_session_monitoring_distroless_uses_docker_stats`        | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/docker_integration.rs`                        | `test_docker_session_monitoring_proc_container_uses_proc`            | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/docker_integration.rs`                        | `test_docker_session_browses_inside_the_container`                   | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/docker_integration.rs`                        | `test_docker_session_stages_uploads_and_a_cancel_keeps_the_original` | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/self_update_integration.rs`                   | `active_docker_session_is_never_interrupted`                         | real Docker daemon (TIN-008)                              | `system-integration.yml#agent-docker-integration` (nightly)                                                         |
| `agent/tests/parent_death_guard.rs`                        | `parent_death_guard_helper`                                          | child-process helper                                      | helper of `killed_harness_parent_takes_its_agent_worker_down`                                                       |
| `agent/src/main.rs`                                        | `real_init_child`                                                    | child-process helper                                      | helper of `real_init_logs_the_serial_trace_when_asked_for`                                                          |
| `core/src/backends/docker/mod.rs`                          | `connect_to_runtime_honours_docker_context`                          | live Docker daemon + Podman API socket (#1600)            | `integration-fixtures.yml#core-integration` (Podman step)                                                           |
| `core/src/backends/docker/mod.rs`                          | `connect_to_runtime_reaches_macos_podman_machine`                    | macOS host with a running Podman machine (#1622)          | manual MT-RUST-01                                                                                                   |
| `core/src/backends/local_shell.rs`                         | `windows_shell_start_keeps_profile_output_and_follows_cd`            | needs a profile that prints a marker (#5017)              | `integration-fixtures.yml#native-sshd` (Windows leg)                                                                |
| `core/src/backends/local_shell_side_effect_tests.rs`       | `audit_injected_setup_side_effects`                                  | audit report, asserts nothing (#5009)                     | `integration-fixtures.yml#native-sshd` (macOS/Linux legs)                                                           |
| `core/src/session/serial_reconnect_tests.rs`               | `list_serial_ports_with_usb_identity`                                | lists the machine's real serial ports (#5394)             | manual MT-RUST-02                                                                                                   |
| `core/tests/plugin_runner_installed.rs`                    | `echo_backend_loads_in_its_lpac_from_a_per_machine_install`          | per-machine MSI install + standard user (#4252)           | `plugin-lpac-per-machine.yml#per-machine-lpac` (called by `release-windows-smoke.yml`)                              |
| `core/tests/plugin_runner_perf.rs`                         | `out_of_process_echo_stays_within_the_budget`                        | performance gate, optimised build                         | `plugin-sandbox-nightly.yml#plugin-sandbox-perf`                                                                    |
| `core/tests/plugin_runner_tls_handshake.rs`                | `a_sandboxed_plugin_verifies_tls_with_only_the_root_snapshot`        | public HTTPS host (#4818)                                 | `plugin-sandbox-nightly.yml#plugin-tls-handshake`                                                                   |
| `src-tauri/src/credential/hw_key/macos.rs`                 | `unsigned_binary_probe_reports_missing_entitlement`                  | real macOS keychain (#5163)                               | `code-quality.yml#tests` via `real-keychain-tests.sh` (macOS leg, per PR)                                           |
| `src-tauri/src/credential/os_auth/macos.rs`                | `capability_preflight_does_not_prompt`                               | real macOS LocalAuthentication (#5163)                    | `code-quality.yml#tests` via `real-keychain-tests.sh` (macOS leg, per PR)                                           |
| `src-tauri/src/session/agent_port_forward_tests.rs`        | `live_vnc_through_a_real_agent_binary`                               | real agent binary + VNC server, `TERMIHUB_LIVE_*` (#5169) | `integration-fixtures.yml#core-integration`                                                                         |
| `src-tauri/src/terminal/agent_manager/tests.rs`            | `trace_routing_child`                                                | child-process helper                                      | helper of `handle_notification_traces_serial_first_bytes_routed_or_not`                                             |
| `src-tauri/src/commands/credential_real_keychain_tests.rs` | `update_helper_the_updated_build_saves_over_the_old_item`            | child-process helper                                      | helper of `an_update_signed_differently_can_replace_what_the_old_build_saved`                                       |
| `src-tauri/src/boot/logging_tests.rs`                      | `real_init_child`                                                    | child-process helper                                      | helper of `real_init_logs_the_serial_trace_when_asked_for`                                                          |
| `src-tauri/src/spawn/shell_integration_cli_tests.rs`       | `config_dir_lock_holder_child_process`                               | child-process helper                                      | helper of `the_cli_works_again_after_the_app_process_crashes` and `the_cli_works_again_after_the_app_process_exits` |
| `src-tauri/src/utils/data_dir_lock_tests.rs`               | `lock_holder_child_process`                                          | child-process helper                                      | helper of `lock_is_released_when_the_holder_crashes`                                                                |

<!-- ignored-tests:end -->

**MT-RUST-01 — Podman machine routing on macOS (#1622).** CI cannot run it: the macOS
runners have no Podman machine. On a Mac, run `podman machine start`, then
`cargo test -p termihub-core --features docker --lib -- --ignored --exact --nocapture backends::docker::tests::connect_to_runtime_reaches_macos_podman_machine`.
Expected: `test result: ok. 1 passed`, and the output names the machine's
`…-api.sock` socket. Run it before a release that touches `core/src/backends/docker/`.
The release-gate manual run walks it as
[`test_guided_rust_live_smokes.py`](../tests/system/tests/test_guided_rust_live_smokes.py)
(#5415): the harness runs that command and grades the output; the operator only
starts the machine if none is running.

**MT-RUST-02 — USB identity of real serial ports (#5394).** CI runners have no USB serial
adapter. Plug one in, then run
`cargo test -p termihub-core --features serial --lib -- --ignored --exact --nocapture session::serial_reconnect::tests::list_serial_ports_with_usb_identity`.
It only enumerates; no port is opened. Expected: `test result: ok. 1 passed`, and the adapter's
port is printed with its USB identity (not `no USB identity`). Run it before a release that
touches the serial port identity reader.
The same guided suite walks it: the operator plugs the adapter in, the harness runs the
command and grades that a port is listed with a USB identity.

## 4. Rendered Visual Checks (#4712)

**What it does**: renders the real frontend in headless Chromium at several
window and sidebar sizes and fails on layout breakage. No baseline images.
**Use for**: catching CSS that is not loaded, clipped controls, overflow and
overlapping text before user testing does (#4708–#4711 all reached user
testing because earlier UI audits read the code but never rendered it).

```bash
pnpm exec playwright install chromium   # once per machine
pnpm test:visual                        # whole suite, about a minute locally
VISUAL_STRICT=1 pnpm test:visual        # ignore the allowlist (see below)
pnpm typecheck:visual                   # type-check the specs and harness
```

The specs and harness have their own `tests/visual/tsconfig.json` (#7116), since the root
one covers only `src/`. Frontend Code Quality and `scripts/ci-local.sh --quick` run
`pnpm typecheck:visual` next to the root `tsc`.

For a usability review of the Automations surfaces, `automationGallery.spec.ts` takes one named
screenshot per surface and state, at 800x600 and 1280x800, in dark and light:

```bash
pnpm exec playwright test -c tests/visual/playwright.config.ts automationGallery
```

They land in `tests/visual/test-results/screens/automations/`; `index.json` there lists each
state with the situation the user is in.

For the SSH tunnel types (#6027), `tunnelTypeHelp.spec.ts` grades the type cards at rest, hovered
(also while another type is selected) and focused from the keyboard, for this computer and for an
agent with a long name, plus the sidebar row's tooltip and the connection editor's SSH tunnels, at 800x600
and 1280x800 in dark and light. Its screenshots land in
`tests/visual/test-results/screens/tunnel-type-help/`.

For the in-session remote desktop and serial surfaces (#6934), `remoteDesktopSession.spec.ts` captures the
hover toolbar (keyboard released and captured, view-only, two monitors, Files in its warning and disabled
states), Reconnecting and the two Session ended states, the clipboard panel (empty, a pending remote
change, remote files and an image), the Files popover and drop overlay, the first-frame wait and its
timeout, and a serial tab with its status chip and line menu, at 800x600 and 1280x800 in dark and light.
The mock backend paints a stand-in desktop as the first frame (`harness/remoteDesktopFrames.ts`). Its
screenshots and `index.json` land in `tests/visual/test-results/screens/remote-desktop-session/`.

### How it works

- **Harness.** `tests/visual/harness/index.html` boots the unmodified
  `src/main.tsx` after `boot.ts` installs `mockIPC` from
  `@tauri-apps/api/mocks`. `mockBackend.ts` answers the IPC commands, seeded
  from the golden wire fixtures in `src/test/fixtures/wire/`. A per-test
  `window.__VISUAL_SCENARIO__` switches the few responses a surface depends on,
  for example a locked credential store for the unlock dialog. Commands the mock
  does not know resolve to `null`, or to `[]` for list-shaped names. Each test
  lists them in an `info` annotation, so a new startup command is easy to add.
- **Server.** Playwright starts `vite` on this checkout's dev port + 5, so it
  never collides with `scripts/dev.sh` or with another parallel checkout. Set
  `TERMIHUB_VISUAL_PORT` to override the port. The dev server is used on
  purpose: a lazily imported module's CSS only loads when that module loads,
  exactly the #4708 failure mode.
- **Surfaces** (`surfaces.spec.ts`). Each surface runs at 1280x800 (the default
  window), 1024x700 and 800x600 (the minimum window):
  - every Settings category the nav lists, on a fresh start with no connection
    editor opened first;
  - every sidebar at the default width (260px) and at the minimum the resize
    handle allows (its `aria-valuemin`, 200px today);
  - the rows of every seeded row kind (connection, remote agent, tunnel,
    service, HTTP monitor, workspace) at both widths (#4954, MT-UI-53): a name
    cut by an ellipsis shows its full text in a `title` or in the tooltip that
    hovering the start of the name opens, and hovering the row or giving it
    keyboard focus shows every row action painted, unclipped and on top;
  - Settings → Trusted hosts with confirmed imported workspace commands (#4445),
    and its revoke-all dialog;
  - the unlock, password-prompt, shortcuts, command-palette, customize-layout
    and export dialogs (the unlock dialog also with a wrong-password error);
  - Settings → External files with the create-file prompt open;
  - Settings → Import & migration with a found MobaXterm configuration,
    scrolled so its hint is in view;
  - the first-use empty states on an empty profile (#6582), at 1280x800 and
    800x600 in the dark and light themes (screens in
    `screens/empty-states/<window>--<theme>/`): Workspaces, Recent sessions,
    Files with no tab open, Network tools with no monitors, Remote agents and
    Schedules expanded and empty, and the first launch (empty window with its
    first step and empty Connections list; the file-manager offer, though due,
    waits for a saved connection, #6578);
  - General and Sessions at a ~420px Settings tab (1024x700 only);
  - per sidebar at 1280x800 (#4954, MT-UI-53): every action a toolbar shows at
    a wide sidebar is still reachable at the minimum width, and each item of
    the "…" overflow menu has the same effect as its button (the IPC commands
    sent, the tabs, dialogs, toasts and sidebar view it leaves), each trigger
    on a freshly booted app.

  The spec drives the app through the store that `boot.ts` exposes, not through
  click paths.

- **Real input** (`interactions.spec.ts`, #4949). Three sub-steps need input the
  in-app test bridge cannot fake: a synthetic `pointerover` never sets CSS
  `:hover`, and a synthetic Tab `keydown` never moves focus. Playwright drives
  Chromium's real pointer and keyboard, at 1280x800:
  - MT-UI-41: in every built-in theme the terminal's scrollbar thumb is
    brighter (higher contrast against the pane) while the pointer is over it,
    returns to its rest colour when the pointer leaves, and the thumb, gutter
    and text rects do not move. The `terminal` scenario answers
    `create_connection` with a session the spec feeds 300 lines of output to
    through the exposed `emit`.
  - MT-UI-47: with that terminal zoomed, Tab and Shift+Tab never move focus
    out of the zoom overlay (a focused terminal keeps Tab, so each press starts
    from the overlay header).
  - MT-UI-48: with the `monitoring` scenario's live SSH host monitor, the
    refresh-interval menu opens inside the window above the Open Connections
    dialog (every option is the topmost element at its own centre, read with
    `elementFromPoint`), and picking 5s sends `session_monitoring_set_interval`
    for that host's monitor session.

  The rest of each item is graded on the built app by the integration lane
  (see "Theme, layout and scrollbar grades").

- **Terminal glyphs** (`terminalGlyphs.spec.ts`, `terminalGlyphsDom.spec.ts`,
  #6380). A local terminal with the default font settings prints
  `2026-12-04 09:33:26 INFO: a-b-c 127.0.0.1:50927 - "GET /x-y HTTP/1.1"`;
  the painted row is graded by its ink (`glyphGeometry.ts`): every hyphen's
  ink stays under 60 % of its cell and touches no neighbouring glyph, and
  every colon carries at least one period's ink. The WebGL renderer is read
  back from its canvas at 1x (headless Chromium's emulated scale factor
  leaves the WebGL canvas at its CSS size, so other ratios cannot be graded
  there); the DOM renderer is screenshotted at 1x and 1.5x.
  `glyphGeometry.spec.ts` runs the analyser on a row cropped from the
  reported Windows screenshot (`fixtures/issue-6380-windows-row.png`) and
  requires both failures, so a green grade cannot come from a blind analyser.
  Each run saves the graded rows as `glyph-row-<renderer>-<ratio>x.png`.
  The built app is graded the same way by `test_terminal_glyph_geometry.py`
  in the `display-grades` job, again at 2x on Linux (`GDK_SCALE=2`) and at
  1.5x on Windows. The Windows runner's display is 100 %, so that step sets
  the test-only `TERMIHUB_TEST_WEBVIEW_SCALE=1.5`, which a `test-bridge` build
  applies as the WebView2 rasterization scale (with monitor-scale tracking
  off). `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--force-device-scale-factor=1.5`
  does not work there: WebView2 kept the page at devicePixelRatio 1. At 1.5x
  the runner's window is only ~685 CSS px wide, so the grade hides the sidebar
  and, when the line still does not fit, prints and grades it as two rows
  (each with a `-`, `:` and `.`) instead of letting it wrap.

- **Assertions** (`layoutAudit.ts`, run inside the page):

  | Kind              | Fails when                                                                                                                |
  | ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
  | `overflow`        | an element sticks out of the surface horizontally (horizontal scrollers excepted)                                         |
  | `clipped-control` | a button/input/switch/tab is cut off by an `overflow: hidden` ancestor or the window edge, or is squeezed to nothing      |
  | `truncated-text`  | ellipsis truncation leaves less than about 4 characters visible                                                           |
  | `text-overlap`    | a visible text line overlaps a control's box (including its focus ring) or another element's text                         |
  | `unstyled-class`  | a class a `src/components/ui/` primitive emits is styled somewhere in `src/**/*.css`, but no loaded stylesheet defines it |
  | `console-error`   | the app logs a console error (React warnings included) while the surface renders                                          |
  | `expectation`     | a surface-specific check fails, for example the shortcuts overlay showing more than one shortcut column (#4711)           |
  | `expectation`     | an `expectations.ts` layout rule fails (#4928): dialog blocks keep a gap, Settings rows keep their layout                 |
  | `expectation`     | a sidebar row check fails (#4954): a cut name without its full text, or a row action hidden or clipped on hover or focus  |

  Every surface is a separate soft assertion, so a failure names the surface
  and the window size, and one broken surface never hides the others.

- **Screenshots.** Every surface is screenshotted to
  `tests/visual/test-results/screens/<window>/` and attached to the Playwright
  report. CI uploads the folder as the `visual-check-screenshots` artifact on
  every run, pass or fail.

### Known bugs: the allowlist

`tests/visual/allowlist.ts` lists the layout bugs that are known and still
open. Each entry names the issue that owns the fix and matches the issue kind,
the surface and the message. The fix PR deletes its entry, which turns the
check into that fix's regression guard. After a complete run,
`globalTeardown.ts` warns about every entry no test used (a GitHub warning
annotation in CI), because its bug looks fixed. Never add an entry without an
open issue. `VISUAL_STRICT=1` ignores the list and shows everything it hides.
`VISUAL_STRICT=4708` ignores only the entries for #4708, which is how a fix PR
shows that its fix passes before it deletes them.

### CI

The `Rendered Visual Checks` job in `code-quality.yml` runs post-merge only
(lean PR lane, 2026-12-09): on every push to `develop` and `main` and on
`workflow_dispatch`, never on a PR, so it is not part of the `PR Gate`. A red
`develop` run is the alarm and is fixed right away. It runs as one job that
uploads the complete `visual-check-screenshots` artifact and reports stale
allowlist entries. Run `pnpm test:visual` locally before pushing a UI change, or
dispatch Code Quality on the branch. The suite takes about an hour on the two
CI workers (56-83 minutes for the 1821 tests in December 2026); the sidebar row
and overflow checks (#4954) are the slowest part, because they hover every row
and boot a fresh app per overflow action. The run is time-bounded (#7475): a
degraded runner once made every test ~5x slower, which would have held develop's
Code Quality for over six hours. Playwright's CI `globalTimeout` (100 minutes)
ends the run with a report, the step stops at 105 and the job at 120 minutes,
and the screenshots are still uploaded. Raise all three together if the suite
outgrows them.
`scripts/ci-local.sh` runs the same check as the
`Frontend: rendered visual checks` gate.

The `Terminal Glyph Checks` job runs only the glyph specs on `windows-latest`
and `macos-latest` (DirectWrite and CoreText rasterise the terminal font
differently from Linux) and uploads the graded rows as
`terminal-glyph-rows-<os>`. It runs post-merge only (every push to `develop`
and `main`, and on dispatch), not on a PR and not in the `PR Gate` (CI strategy
2026-12-08); the Linux glyph rows still gate a PR inside the visual checks.

## Test Data Attributes

**Critical**: Add `data-testid` attributes to all interactive elements!

### In React Components

```tsx
// Good
<button
  data-testid="new-connection-btn"
  onClick={handleNewConnection}
>
  New Connection
</button>

// Better (dynamic IDs)
<div data-testid={`connection-${connection.id}`}>
  {connection.name}
</div>

// Best (multiple selectors)
<input
  data-testid="ssh-host-input"
  aria-label="SSH Host"
  name="host"
  type="text"
/>
```

### Naming Convention

```text
data-testid="<component>-<element>-<action>"

Examples:
- terminal-tab-close
- connection-list-item
- settings-ssh-host-input
- file-browser-upload-btn
```

## CI Integration

The system/E2E suite runs in **two lanes**, split so per-PR CI stays fast while
the app-launching suites still run on a cadence:

- **Per-PR — collection + non-integration** ([`code-quality.yml`](../.github/workflows/code-quality.yml) → _System-Test Harness_). Every PR that touches the harness (`tests/system/`) runs it with `-m "not integration"` — every push to `develop`/`main` runs it regardless (#3325), so it proves the harness _collects_ all ~360 tests and the non-integration checks pass. It deliberately does **not** launch the built app or bring up Docker, keeping the check quick.
- **Nightly — integration lane on all three platforms** ([`system-integration.yml`](../.github/workflows/system-integration.yml)). The `develop` nightly is dispatched by [`scheduled-dispatch.yml`](../.github/workflows/scheduled-dispatch.yml) at 05:05 UTC so it runs `develop`'s copy of the workflow (#4449); the lane's own cron grades `main` weekly. The job builds the app (debug) and runs `-m integration`, which launches the **real per-platform build** and drives it through the bridge. Because the bridge needs no `tauri-driver`/WKWebView driver, this lane carries **Linux, macOS, and Windows** legs (#804/#1649) — macOS app-UI integration testing that used to be manual-only now runs in CI.

**linux-arm64 leg (#4934).** The bulk lane and the display-critical grades
also run on GitHub's native aarch64 runner, `ubuntu-24.04-arm`, with the same
steps as the Linux leg: every fixture base image is multi-arch, the deployed-agent
containers get a static `aarch64-unknown-linux-musl` test agent (built natively in
the Rust Alpine image by `scripts/internal/build-system-test-agent.sh`, because
cross-rs' stock images are amd64-only), and the live agent deploy runs over the
harness' loopback sshd (`TERMIHUB_LIVE_AGENT=1`). Its skip-guard lanes are
`bulk-linux-arm64` and `display-linux-arm64`. It costs a second full Linux run,
so it is **weekly**: the `setup` job adds it on Wednesdays (UTC, the weekly `main`
cron and that day's `develop` nightly) and on every release-candidate call, so a
release is always graded on aarch64. Add it to any dispatch with `-f arm64=always`
(drop it with `-f arm64=never`, or run only the arm64 legs with `-f arm64=only`):

```bash
gh workflow run system-integration.yml --ref <feature-branch> -f branch=dispatched -f arm64=always
```

**Daily linux-arm64 core + agent tests (#5178).** Between the weekly harness legs, the
cheap `arm64-core-agent-tests` job in the same workflow runs
`cargo test --locked -p termihub-core -p termihub-agent --all-features` natively on
`ubuntu-24.04-arm`. It runs on **every** run of the lane (the daily `develop`
dispatch, the weekly `main` cron and every release-candidate call), with no app build,
no Docker fixtures and no harness, so an aarch64-only regression in core or the agent
is red within a day and the daily lane's 36 h heartbeat
([Scheduled lanes](contributing.md#scheduled-lanes-stay-dark-until-they-reach-main)) watches it. Fixture-backed tests
self-skip there; the weekly arm64 harness and the fixtures lane run them. `-f arm64=never`
drops the job; `-f arm64=unit` runs it alone (every harness job is skipped), the cheap way
to re-grade an aarch64 fix:

```bash
gh workflow run system-integration.yml --ref <feature-branch> -f branch=dispatched -f arm64=unit
```

Windows-on-ARM test execution is out of scope for now (maintainer decision on #5178):
only the release smoke runs the Windows arm64 agent.

This covers most of what the Raspberry Pi sessions checked: the agent binary on
aarch64 (#470), SSH and agent flows from an aarch64 client (#473), and the
integration suite on aarch64 (#585). The arm64 `.deb` GUI launch is covered by
[Release Linux arm64 Smoke](contributing.md#release-install-smokes) (#479). What
stays manual is what a hosted runner cannot be: a **real Raspberry Pi** (its kernel,
16K-page Pi 5 quirks, GPU/desktop session and real LAN, the optional
`test_real_hardware.py` agent walk) and the **physical USB serial adapter**
(MT-SER-09 physical variant).

**Grading a feature branch before merge (#4726).** A manual dispatch normally
picks `-f branch=develop|main|both` (dispatched with `--ref main`). To prove a
nightly-only fix on its own branch, dispatch the lane _from that branch_ with
the `dispatched` option, which checks out and grades the exact commit the run
was dispatched on:

```bash
gh workflow run system-integration.yml --ref <feature-branch> -f branch=dispatched
```

The run uses the **feature branch's copy** of the workflow, so the branch must
contain the `dispatched` option — merge `develop` into it first if it is older
than this option (#4726). Dispatched runs have their own concurrency group keyed on the dispatch
ref, so they never cancel (or get cancelled by) the scheduled nightly runs; a
re-dispatch of the same branch supersedes only that branch's older run.

> **Reading the coverage-gap report honestly (#2050).** Because the per-PR lane
> runs `-m "not integration"`, an `integration`-marked test is **not** merge-gate
> coverage — it only runs nightly. The test-inventory report
> ([`scripts/build-test-inventory.py`](../scripts/build-test-inventory.py))
> therefore classifies each test into three lanes (`automated` = per-PR,
> `integration` = nightly, `manual` = operator) and leads with **"feature areas
> the per-PR merge gate does not exercise"** — areas covered only by integration
> or manual tests, where a regression can merge green. Do not read a `0` in that
> section as "fully tested"; it means the per-PR gate touches every area, not
> that every path is exercised. The section is **ratcheted** (#3755): CI fails
> when an area joins it that the committed
> [`tests/system/test-inventory-baseline.json`](../tests/system/test-inventory-baseline.json)
> does not list, so the gap count can only shrink
> (`python3 scripts/build-test-inventory.py --update-baseline` locks in a closed gap).
>
> **The ratchet also sees features the curated map does not know (#7325).** A
> test file whose category belongs to no feature area fails the gate until it is
> mapped in `FEATURE_AREAS` (which adds the area) or to `MACHINERY_CATEGORIES`.
> A change fragment with an `### Added` section must name the system test that
> drives the feature in the real app, or accept the gap with an issue; see
> [`docs/changes/README.md`](changes/README.md#a-new-feature-names-its-system-test).

The lane runs the app natively on each OS; only the **Docker fixtures** are
Linux-only:

| Leg                                          | App launch + UI suites            | Docker-fixture suites (SSH/telnet/serial/agent)                            |
| -------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------- |
| **Linux** (`ubuntu-latest`)                  | Run headless under Xvfb           | Run — Docker Compose fixtures brought up in-job                            |
| **macOS** (`macos-latest`)                   | Run natively (WKWebView, no Xvfb) | **Self-skip** — hosted runner has no Linux Docker daemon                   |
| **Windows** (`windows-latest`)               | Run natively (WebView2, no Xvfb)  | **Self-skip** — runner's Docker daemon runs Windows, not Linux, containers |
| **linux-arm64** (`ubuntu-24.04-arm`, weekly) | Run headless under Xvfb           | Run — same fixtures, native aarch64 images; aarch64-musl deployed agent    |

The fixture-backed suites `pytest.skip()` cleanly when no Docker runtime is
present (`conftest.py` → `docker_compose`), so a macOS/Windows leg is green on
the coverage it _can_ run rather than failing on fixtures it cannot reach. A
reachable daemon that runs Windows containers counts as "no runtime" too. What
does **not** skip on CI is `compose` running and failing — a container-name
conflict, a bad compose file, a build error raises `ComposeFixtureFailed` and
reds the lane (#4103: a name conflict once skipped ~100 Linux suites unnoticed).
The same goes for a fixture that times out after the runtime was found: a
`compose` timeout, a port that never opens, a VNC/FTP server that never greets or
an RDP server that never answers (#4315).

Every nightly lane also runs a **skip guard** (#4315). Each run lists its skipped
tests and their reasons in the terminal and the GitHub step summary, and a lane
that names itself in `TERMIHUB_SKIP_GUARD_LANE` fails on a skip reason that
the allowlist [`tests/system/skip-allowlist.d/`](../tests/system/skip-allowlist.d/)
does not expect for that lane (each entry records _why_), on more skips than the
lane's budget, and when it ran nothing. The Linux leg also sets
`TERMIHUB_REQUIRE_FIXTURES=1`, which fails any "fixture unavailable" skip and a
missing RDP sidecar. Every lane runs under xdist (the serial ones with `-n 1`) so
the harness' per-phase hang guard arms: a hung test crashes its worker with a
dump of all stacks, the running processes, and the app's state, screenshot and
log tail under `tests/system/artifacts/`, and a replacement worker runs the
rest. This
Docker-daemon boundary is the same one behind the [SSH-tunnel macOS
carve-out](#per-feature-walkthrough-triage-3695) (the live tunnel UI tests run
on macOS against the native loopback sshd instead, #4005) and ADR-5.

**A skip that waits for a fix names its tracker, and goes when the tracker
closes (#7322).** The Test Hygiene lane runs
`scripts/internal/check-skip-trackers.mjs` daily. It collects the issue numbers
cited in skip reasons: the `reason` of an allowlist fragment (plus an optional
`_tracker` key and "tracked in #N" / "until #N" in its `why`), the arguments of
`pytest.skip`, `pytest.xfail`, `mark.skip`, `mark.skipif` and `mark.xfail` in
the harness, and Rust `#[ignore = "..."]` reasons. It fails when one of them is
closed. A permanent skip may keep citing the closed issue that introduced it:
list that issue in
[`tests/system/skip-trackers-settled.json`](../tests/system/skip-trackers-settled.json)
with one sentence on why the skip stays. `--list` prints the citations without
asking GitHub.

### Post-merge smoke (#7310)

The static guards below bind test ids, UI copy and store keys per PR. They cannot
see a change in behaviour. The **Post-merge Smoke (Linux)** lane
([`post-merge-smoke.yml`](../.github/workflows/post-merge-smoke.yml)) runs a
small set of real-app tests after each merge, so behaviour drift shows within
the hour with a short commit range instead of in the next nightly.

- **What runs:** `pytest -m "integration and smoke"`, the tests marked
  `@pytest.mark.smoke`: one or two per major surface, each in a suite that needs
  no Docker fixture, no agent and no extra runner tool.
- **What it costs:** about 10 runner-minutes. It builds nothing: Dev Build's
  `test-app-build` job builds the debug app with the test bridge once per
  relevant develop push and stages it as the workflow artifact
  `test-app-linux-x64` (never a release asset). The smoke downloads it and checks
  out the commit it was built from.
- **When it runs:** Dev Build dispatches it after a develop push that changed app
  or test code (`scripts/internal/test-app-artifact.mjs changed`; a docs-only
  push builds no test app). It is also a daily lane in
  `scripts/internal/scheduled-lanes.mjs`, so the heartbeat reports it when it is
  dark or red. Dev Build is `cancel-in-progress`: when merges follow each other
  faster than the test app builds, the smoke grades the newest commit that got
  one.
- **Gates:** skip-guard lane `smoke-linux` with a skip budget of 0, and
  `--reruns 1` with a rerun budget of 1.

| Surface            | Smoke test                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Connect            | `test_local_shell.py::test_terminal_runs_commands`                                                                       |
| Connection editor  | `test_connection_crud.py::test_save_and_connect_opens_terminal`, `::test_duplicate_name_shows_error`                     |
| File editor        | `test_editor.py::test_dirty_dot_appears_on_edit_and_clears_on_save`                                                      |
| Settings           | `test_settings.py::test_opens_a_settings_tab`                                                                            |
| Restore            | `test_session_restore_ui.py::test_tabs_split_and_groups_are_restored_after_restart`                                      |
| Backup and restore | `test_backup_restore.py::test_backup_and_restore_bring_back_a_connection_and_the_theme`                                  |
| Credentials        | `test_os_credential_store.py::test_saved_password_lands_in_the_os_credential_store`                                      |
| Updates            | `test_update_check_hermetic.py::test_no_automatic_check_then_check_now_reads_the_feed`                                   |
| File browser       | `test_file_browser_local.py::test_file_context_menu_offers_edit_rename_delete`                                           |
| Transfer queue     | `test_transfer_queue.py::test_failed_row_offers_retry_and_remove`                                                        |
| Tabs and splits    | `test_tab_management.py::test_new_terminal_adds_an_active_tab`, `test_split_views.py::test_split_creates_a_second_panel` |
| Favourites         | `test_favorites.py::test_10_a_star_lists_the_connection_and_is_stored`                                                   |
| Bulk edit          | `test_bulk_edit.py::test_10_bulk_edit_stores_only_the_changed_field`                                                     |
| Network tools      | `test_network_tools.py::test_sidebar_shows_all_quick_actions`                                                            |
| Automations        | `test_workflow_automation.py::test_send_command_reaches_terminal`                                                        |
| Export             | `test_export_import.py::test_encrypted_mode_shows_fields_and_warning`                                                    |
| App lifecycle      | `test_app_lifecycle.py::test_restart_reacquires_bridge`                                                                  |

Not in the smoke, because they need a container or an agent: SSH and SFTP
transfers, the master-password store against an SSH login, and agent deploy and
update. The nightly keeps grading them.

**Changing the set.** Mark a test with `@pytest.mark.smoke` and list its module in
`SURFACES` of
[`test_smoke_selection.py`](../tests/system/tests/test_smoke_selection.py). That
test runs per PR without the app and fails when the set leaves its bounds (15 to
30 tests, at most 2 per suite class), marks a test the lane would not select, or
pulls in a fixture. Pick a test that stands on its own: the lane runs it without
the rest of its suite.

**Reusing the test app elsewhere.** Resolve the Dev Build run with
`node scripts/internal/test-app-artifact.mjs resolve`, check out the `sha` it
prints, download `test-app-linux-x64` from that `run_id` and unpack it in the
checkout. It holds `target/debug/termihub`, `target/debug/termihub-agent` and the
RDP sidecar with its scripted server. Run it on `ubuntu-24.04`, the image it was
built on. The resolver accepts only a `push` run of `dev-build.yml` on the branch
in this repository, because the consumer executes what it downloads.

### Harness binding guard: test ids, UI copy and store keys

The harness names three kinds of thing in the app by literal. A static per-PR
check, `python3 scripts/check-testid-drift.py` (Frontend Code Quality; no app
build, no Docker), binds all three, so a deliberate app change fails in its own
PR and not in a later nightly:

- **Test ids** (TIN-012): every `data-testid` a selector call uses exists in
  `src/**`.
- **UI copy** (#7310): every string literal the harness compares with rendered
  text — `driver.get_text(...)`, `get_attribute` for a copy attribute
  (`aria-label`, `title`, `placeholder`, `aria-description`, `alt`), a helper
  that returns one of
  them, or a local assigned from one — can be rendered by the app. It is bound
  when it occurs in a non-test source (`src/**`, or the Rust of `src-tauri`,
  `core` and `agent`, whose messages the UI shows), matches a message template
  (`"To save: {list}."`), is counted copy (`"3 items"` where the source reads
  `{count} items`), or is built from phrases that each occur there. Comments do
  not count, and single common words bind nothing.
- **Store keys** (#7310): the first segment of every `driver.get_state("<path>")`
  is a member of `AppState` (its slices included) or of the composed layout the
  test bridge adds.

Text the app does not own — a name the test typed, a server's own message — is
marked on the line of the literal, or on the line that defines the constant it
is compared through:

```python
assert "refused" in self.driver.get_text(ERR)  # unbound: sshd's own message
```

The marker needs a reason, and a marker that exempts nothing fails the check.
The rules live in [`scripts/harness_binding.py`](../scripts/harness_binding.py);
its tests are `tests/system/tests/test_harness_binding.py`.

### Runner-tool preflight (#5340)

A lane missing a runner tool used to show it as one setup error per test that
needed the tool, each retried by the rerun policy. Now, right after collection,
[`termihub_harness/tool_preflight.py`](../tests/system/termihub_harness/tool_preflight.py)
works out which tools the **selected** tests need and checks each one once:
`openbox`, `xprop`, `xdotool` and `xsettingsd` on Linux, `socat` and `sshd` on
Linux and macOS, `docker` on Linux, and the harness's `code` PATH shim
everywhere. A tool counts only on the platforms where its absence is a
provisioning error. A test that its own `skip`/`skipif` marks already skip does
not count.

Tests declare their tools where they need them, never in a per-lane list:

- A test, class or module uses `@pytest.mark.requires_tools("xdotool",
platforms=("linux",))`. `platforms` narrows the tool's own platforms.
- A fixture is decorated with `@tool_preflight.fixture_needs("docker")` under
  `@pytest.fixture`. Every test that pulls in the fixture counts. All Docker
  compose fixtures in `conftest.py` and `serial_echo_pair` (socat) do this.
- A `SystemTest` class whose `external_app_shims` includes `code` needs the
  `code` shim.

In **strict** mode, a missing tool stops the session before any test runs. The
session exits with code `6` and prints one message. The message names the
missing tools, the lane, an example test that needs each tool, and the step in
`.github/workflows/system-integration.yml` that should have installed it. The
`INSTALL_STEPS` table maps tools to steps. Nothing is skipped or retried. Under
xdist, the worker hands the message to the controller, which exits.

The mode comes from `TERMIHUB_TOOL_PREFLIGHT`:

| Value    | Behaviour                                                          |
| -------- | ------------------------------------------------------------------ |
| `strict` | Stop the session on a missing tool                                 |
| `warn`   | Print the message in the terminal summary; tests skip on their own |
| `off`    | Disable the preflight                                              |

The default is `strict` on a skip-guard lane or a GitHub runner, and `warn` on a
developer machine. Local paths such as `TERMIHUB_OS_INPUT_GLOBAL=1` therefore
keep working, and the output still says what to install. `--collect-only`
never probes.

### Adding an allowlisted skip (#5033)

The skip allowlist is a directory of small JSON **fragments**, one per file, so
that test PRs never edit a shared number. (A single shared `max_skips` file
conflicted on nearly every test PR, and git once merged two identical "+1"
edits into a single +1, silently under-counting a lane.) A fragment is an entry,
a budget, or both:

```json
{
  "reason": "^socat is not available",
  "nodeid": "test_serial\\.py",
  "lanes": ["bulk-windows"],
  "why": "socat does not exist on Windows; serial stays manual there",
  "max_skips": { "bulk-windows": 2 }
}
```

- `reason` and the optional `nodeid` are Python regexes (`re.search`). A skip
  whose reason matches no entry for its lane fails the lane. Never allowlist a
  "fixture unavailable" skip on Linux: fix the fixture instead.
- A lane's **budget** is the sum of every fragment's `max_skips` for it, and a
  lane no fragment budgets allows no counted skip. An entry may only budget lanes
  its `lanes` lists, so a lane's total cannot grow without a fragment naming it.
- Guided-manual tests gated off by conftest (`@pytest.mark.manual` plus a
  "guided-manual test" reason) need their entry but do not count against the
  budget (#4921).
- A fragment with both an entry and a `max_skips` also **caps** its entry: more
  counted skips matching it on a lane than its `max_skips` fails that lane, even
  when the lane total has headroom (#5176). The macOS/Windows container-fixture
  reasons (`5176-*.json`) are capped this way, so a suite that newly skips for
  "no Linux containers" is caught. To admit one more such skip on purpose,
  raise that fragment's cap in the same PR and say why.

To admit a new skip, **add a new file** named `<issue>-<slug>.json`. If the
reason is new, the fragment carries the entry and its `max_skips`. If the skip
reuses an existing reason, add a budget-only fragment (`why` plus `max_skips`).
Never raise a number in someone else's fragment (that reintroduces the
conflict), and keep the `why` specific so two PRs never add byte-identical
files. `baseline.json` holds the per-lane budgets migrated from the old file;
lower a number there only when a lane measurably needs fewer skips. On a
budget overrun the guard lists each contributing fragment and its count.

### Rerun report and rerun budget (#5167)

The bulk lanes run `--reruns 2` (#2698), so a test that fails and then passes
on a retry is green. The OS-input lanes run `--reruns 0` (#6148) and, like the
display lanes, carry no budget. The rerun count is the lane's flake metric, so
the harness publishes it and puts a limit on it:

- **Report.** Every run lists the tests that needed a rerun. For each test it
  gives the node id, the attempts, the final outcome and the first failure's
  message. The list goes to the terminal summary, to
  `artifacts/reruns/<lane>.json` (uploaded with the lane's artifacts) and to a
  "Pytest reruns" table in the GitHub step summary. A lane publishes all three
  even when nothing reran. A local run without a lane prints the list only when
  a test reran. The full first-attempt traceback stays in that test's
  `attempt-1-failure.txt`.
- **Budget.** A lane that names itself in `TERMIHUB_SKIP_GUARD_LANE` fails when
  its **absorbed** reruns exceed its budget. A rerun is absorbed when the test
  then passed. A test that still failed after every retry reds the lane anyway,
  so its retries appear in the list but do not count. The failure message names
  every test that passed only on a retry.

Budgets are fragments in
[`tests/system/rerun-budget.d/`](../tests/system/rerun-budget.d/), in the same
style as the skip allowlist:

```json
{
  "why": "known flake in the jump-host reconnect, tracked in #1234",
  "max_reruns": { "bulk-linux": 1 }
}
```

A lane's budget is the sum of `max_reruns` over every fragment that names it. A
lane that no fragment names allows no absorbed rerun. The `--reruns 0` display
lanes therefore need no fragment. Keys that start with `_` are comments. The
seed fragments are `<lane>.json`, and each one records in `_seed` the nightly
counts it came from. To raise a budget, **add** a fragment named
`<issue>-<slug>.json`; do not edit a seed number. Fixing the race is always the
better change.

Each bulk lane's budget is 3 (#7322; the 2026-11 seed was 8, when the lanes
absorbed 2–5 a night; they now absorb 0–2). A test bounds every lane at 3.

**Repeat offenders (#7322).** The budget has no memory across nights, so a race
that passes on its retry every night would stay inside it. Each bulk leg uploads
its report as a small `rerun-report-<os>-<branch>` artifact, and the daily
**Test Hygiene** lane (`test-hygiene.yml`) runs
`scripts/internal/rerun-repeat-offenders.mjs` over the last five develop
nightlies. It fails when a test that passed only on a retry in the newest
nightly also did so in an earlier one. Only the newest night can trip it, so the
rule goes quiet as soon as the race is fixed. Find the root cause (#6353); do not
raise a budget for it.

Nothing in the harness files issues. The machinery tests are in
`tests/system/tests/test_rerun_budget.py`.

### Stress repeat (#6361, #6364, #7520)

A flake that shows up once in many nightlies cannot be counted there: the
nightly runs a test once and absorbs a failure with `--reruns 2`. The
dispatch-only **Stress Repeat** workflow
([`stress-repeat.yml`](../.github/workflows/stress-repeat.yml)) builds the app
once and runs a selection N times on one runner. Each repeat is its own pytest
session, so it launches a fresh app as the nightly does. Nothing is retried, so
every failure counts. The driver is
`tests/system/termihub_harness/stress_repeat.py`; it runs locally the same way
(`uv run --frozen python -m termihub_harness.stress_repeat run --repeat 5 --out
/tmp/stress -- tests/test_x.py::TestX::test_y`, from `tests/system`).

```bash
gh workflow run stress-repeat.yml --ref develop \
  -f os=windows-latest -f repeat=50 -f load=none \
  -f tests="tests/test_multi_window.py::TestMultiWindow::test_windowed_layout_is_restored_after_restart"
```

| Input           | Meaning                                                                                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`          | `pytest` (default): system tests, as above; `cargo`: one Rust integration test target (see below)                                                                                                 |
| `os`            | `windows-latest` (default), `ubuntu-latest` or `macos-latest`                                                                                                                                     |
| `tests`         | pytest node ids (space-separated, relative to `tests/system`) or `-k "expr"`; `--reruns` is refused; `cargo`: the libtest filter                                                                  |
| `package`       | `cargo` only: the package (`cargo test -p`), e.g. `termihub-core`                                                                                                                                 |
| `test_target`   | `cargo` only: the integration test target (`cargo test --test`), e.g. `plugin_runner_sandbox`                                                                                                     |
| `features`      | `cargo` only: cargo features, comma-separated, e.g. `plugin`                                                                                                                                      |
| `repeat`        | repeats in total, 1–200 (default 50)                                                                                                                                                              |
| `load`          | `none`, `sftp-transfer` (a large file uploaded over SFTP to the native sshd fixture again and again; on macOS/Windows the SSH suites log in to that sshd) or `cpu` (busy loops on half the cores) |
| `retype`        | `off` (default): the harness' one MSYS retype (#6361) is off, so a lost key fails; `on`: as the nightly, each retype counted                                                                      |
| `workers`       | xdist workers per repeat; `2` reproduces the nightly's macOS/Windows contention when the selection spans two classes                                                                              |
| `shards`        | runners to split the repeats over (1–4); each builds the app once                                                                                                                                 |
| `keep_failures` | failure bundles kept per shard (default 5)                                                                                                                                                        |
| `ref`           | commit, branch or tag to test (empty = the dispatch ref)                                                                                                                                          |

**Cost.** The repository is public, so the hosted runners' minutes are free; the
cost is runner time. A Windows build takes about 15–25 minutes, then each
repeat costs one app launch plus the test (roughly 1–2 minutes for an app-UI
test). 50 repeats of two such tests fit one 330-minute job; split larger runs
with `shards`. The driver stops starting repeats 20 minutes before the job
limit and keeps what it counted (`stopped early` in the summary).

**Reading the results.** The run summary has one table per shard and a merged
one: per test the passed, failed and skipped repeats, the repeats in which the
harness retyped a lost line (`retype=on` only) and the failure rate, then the
load (a `sftp-transfer` that completed no upload is marked **not effective**)
and the first failure lines. The job is red when any repeat failed, crashed or
hung. Artifacts: `stress-results-merged-<os>` (the merged counts as JSON),
`stress-results-<os>-shard-N` (per shard, with every repeat's outcome and
duration) and `stress-failures-<os>-shard-N` (the kept repeats: `pytest.log`,
the harness failure bundle with `screenshot.png`, `terminal.txt` and `app.log`,
and `send-input.txt`, the app log's `Sending input` byte lines from #6365).

**Rust tests (`kind=cargo`, #7520).** A flake in a Rust integration test, such
as the macOS plugin sandbox probe of #6122, is repeated the same way: the
driver builds the test binary once (`cargo test -p <package> --test
<test_target> --features <features> --no-run`), then runs that binary
`repeat` times, each a fresh process, with `tests` as the libtest filter (a
substring, as with `cargo test`; add `--exact` for an exact match). Nothing
else is built and no fixture comes up (the native sshd only for
`load=sftp-transfer`); `load=cpu` works as for pytest. The table, the merged
JSON and the artifacts are the same; node ids read
`<package>::<test_target>::<test>`, and a kept failure holds `cargo-test.log`
(the repeat's stdout and stderr). A filter that matches no test stops the run
after the first repeat; so does a missing feature that compiles the tests out.

```bash
gh workflow run stress-repeat.yml --ref develop \
  -f kind=cargo -f os=macos-latest -f package=termihub-core \
  -f test_target=plugin_runner_sandbox -f features=plugin \
  -f tests=escape_attempts_fail_and_positive_controls_work -f repeat=100
```

Locally, from `tests/system`: `uv run --frozen python -m
termihub_harness.stress_repeat run --kind cargo --package termihub-core
--test-target plugin_runner_sandbox --features plugin --repeat 5 --out
/tmp/stress -- escape_attempts_fail_and_positive_controls_work`.

**The #6364 SSH leg** runs on the Windows SSH Host lane instead, as a dispatch
mode: only the `bash` leg's SSH resize-then-type repro
(`core/tests/resize_input_repro.rs`, control without and production with the
resize nudge), optionally with a large SFTP upload to the same sshd during both
measured sessions and with the waits the nightly typed at:

```bash
gh workflow run windows-ssh-host.yml --ref develop -f mode=resize-repro \
  -f resize_rounds=50 -f resize_waits_ms=250 -f resize_load=sftp-transfer
```

Read the run summary's "#6078 resize then type" block: the `#6364 ssh
mitigation:` lines (control vs. nudge), the `#6364 ssh load:` lines (what the
upload moved) and the probe. A lost key in the nudged session fails the run.

A `workflow_dispatch` workflow can only be dispatched once GitHub knows it: it
is on the default branch (`main`) or has run once. `windows-ssh-host.yml` has,
so its mode works with `--ref <branch>` as soon as the branch is pushed.
`stress-repeat.yml` has no other trigger, so it becomes dispatchable when it
reaches `main`.

### Crash guard (#6370)

A crash of the app under test is never noise, and a rerun that passes does not
excuse it. The harness records every crash of an app it launched, per test and
per attempt, and fails the run when there was any. There is no allowlist.

It counts five kinds of evidence, each tied to the PIDs of the apps that pytest
process launched (never another app's, such as your own termiHub):

| Evidence                                     | macOS                                                                                                                                     | Linux                                     | Windows                                                                               |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------- |
| The app ended on its own with a crash status | crash signal (SIGSEGV, SIGBUS, SIGABRT, SIGILL, SIGFPE, SIGTRAP, SIGSYS) or exit 101                                                      | same                                      | NTSTATUS error (`0xC…`, e.g. `0xC0000005`, `0xC0000409`), `0x80000003`, exit 3 or 101 |
| OS crash report                              | `.ips` / `.crash` in `~/Library/Logs/DiagnosticReports` for the app or a WebKit helper, matched by `pid` / `parentPid` / `responsiblePid` | not read                                  | not read                                                                              |
| The app's own crash report                   | `crash-reports/crash-<time>-<pid>.txt` with the app's PID                                                                                 | same                                      | same                                                                                  |
| Panic in the captured app log                | `panicked at` or `termihub_lib::panic`                                                                                                    | same                                      | same                                                                                  |
| Dead web content process (#6373)             | the app's `renderer-process-gone kind=… window=…` log line (WKWebView WebContent ended)                                                   | same (WebKitGTK `web-process-terminated`) | same (WebView2 `ProcessFailed`)                                                       |

A stop or a `kill_hard()` by the harness is not a crash, and neither is an
exit with 0 or 1.

One test may cause a crash on purpose, to grade the recovery: the renderer-kill
grade (`tests/system/tests/test_renderer_recovery.py`, #6374) kills the app's
web content process. On macOS that process is found by its responsible process,
which every test app the runner starts shares, so the harness refuses a renderer
it cannot tell apart from another test app's, and CI runs this grade in the
macOS/Windows step that has the desktop to itself (`-n 1`): in the parallel bulk
step it once killed the other worker's renderer. It declares exactly that crash with
`@pytest.mark.expected_crash("renderer-gone", detail=<regex>, count=1)`. In that
test's attempts, the first `count` matching records are reported as expected
and do not fail the run. Any other crash still fails it, and so does a passing
attempt in which the declared crash did not happen (`expected-crash-missing`).
The marker needs a `detail` pattern and excuses nothing outside its own test. Reports are copied to
`artifacts/crashes/<test>/attempt-<n>/`. The guard prints a
"crash guard (<lane>)" section next to the skip guard and the rerun report,
adds a "Crash guard" table to the GitHub step summary, and lists the crashes in
`artifacts/reruns/<lane>.json` (top-level `crashes`, and per retried test).

What the harness cannot see:

- **Windows:** Windows Error Reporting keeps no report the harness can tie to a
  PID, so only exit codes, panics and the app's `renderer-process-gone` line
  count. A crashed WebView2 renderer is seen through that line; no dump is kept.
- **Linux:** core dumps (`systemd-coredump`, `core_pattern`) are not read; the
  exit signal covers the app itself. A crashed WebKitGTK web process is seen
  through the app's `renderer-process-gone` line; no core dump is kept.
- **Everywhere:** the exit code of an app that restarted itself belongs to a
  process the harness did not start. Its panics and macOS reports still count.

The machinery tests are in `tests/system/tests/test_crash_guard.py`.

### JS error gate

The real app can throw on every tab open and a bridge test still passes, so the
harness checks every test for JavaScript errors in the app under test (#5364):

1. Before a test's setup, conftest records where the app's error stream stands.
2. After the call phase, it reads the errors added since then. The preferred
   source is the bridge verb `getJsErrors` (see
   [test-bridge.md](test-bridge.md#javascript-errors-getjserrors)). That buffer
   records every `unhandledrejection`, uncaught `error` and `console.error`, and
   it exists only in the test-bridge bundle. If the bridge cannot answer (the
   page is dead, or the build predates the verb), the source is the `app.log`
   lines `ERROR frontend: [unhandled] …` and `CONSOLE JS ERROR …` instead.
3. Each distinct error (`<kind>: <first message line>`) is matched against
   `tests/system/js-error-allowlist.d/`.

`TERMIHUB_JS_ERROR_GATE` picks what happens next:

| Value            | Effect                                                  |
| ---------------- | ------------------------------------------------------- |
| `fail` (default) | Report, and fail a passing test with an uncovered error |
| `annotate`       | Report every unique error with its tests (see below)    |
| `off`            | No collection                                           |

The report goes to the terminal summary, the GitHub step summary and
`artifacts/js-errors/<lane>.json` (uploaded with the lane's artifacts).

The gate started in `annotate` mode and moved to `fail` (#5464) once the errors
the annotate runs reported were fixed: the clipboard rejection (#5383), the
closed-session rejections (#5384), and the uncaught `reading 'dimensions'`
TypeError from scrolling an xterm that was disposed before the next frame.
A new uncaught error now fails the test that caused it, and the failure names
the error with its first stack frames. Set `TERMIHUB_JS_ERROR_GATE=annotate` to
only report while you investigate.

An allowlist entry is one JSON file named `<issue>-<slug>.json`, tied to the
issue that tracks the error:

```json
{
  "pattern": "^unhandledrejection: Canceled$",
  "issue": 1234,
  "reason": "xterm addon disposal rejects with Canceled on tab close",
  "nodeid": "test_ssh_jump_host\\.py"
}
```

`pattern` and the optional `nodeid` are Python regexes (`re.search`) against the
error key and the test id. Delete the file in the PR that fixes the issue. The
machinery tests are in `tests/system/tests/test_js_errors.py`.

### Hermetic app profile and egress probe

The app under test must not reach the internet (#5388). Three layers keep it
off:

1. **Profile.** Before every launch, `AppInstance` seeds the app's
   `settings.json` with `updates.autoCheck=false` and
   `pluginUpdateCheckEnabled=false` (`termihub_harness/profile_defaults.py`).
   Only missing keys are added, so a test that seeds its own value keeps it.
   `AppInstance(hermetic=False)` opts out. The backend honours
   `autoCheck=false` for the startup check, too.
2. **Loopback feeds.** A test that grades the update or plugin-index client
   sets `TERMIHUB_TEST_HTTP_BASE=http://127.0.0.1:<port>` through
   `extra_app_env`. The app then fetches `https://<host>/<path>` from
   `<base>/<host>/<path>`, for example
   `<base>/api.github.com/repos/armaxri/termiHub/releases/latest`. Only
   loopback bases are accepted. The seam exists only in test-bridge builds, and
   `scripts/internal/assert-no-test-bridge.sh` fails a release binary that
   carries the variable's name. `tests/test_update_check_hermetic.py` is the
   worked example.
3. **Egress probe.** From a test's setup to the end of its call phase,
   conftest samples the app PID's connected sockets with `psutil` every 0.2 s
   (`termihub_harness/egress.py`). Destinations that were already connected
   when the test started do not count. Fixture networks never count either:
   loopback, RFC 1918, ULA, link-local and CGNAT. Every other destination is
   matched against `tests/system/egress-allowlist.d/`. Sampling is best
   effort, so a connection that opens and closes between two samples is
   missed.

`TERMIHUB_EGRESS_GATE` takes the same modes as the JS error gate: `fail`,
`annotate` and `off`. Unlike that gate, it defaults to `fail`: a passing test
whose app connects to a destination that is neither a fixture nor allowlisted
fails, and the failure names the destination. The probe started in `annotate`
mode. It moved to `fail` once two full System Integration (nightly) runs on
Linux, macOS and Windows reported no destination other than the allowlisted
plugin discovery suite. Set `TERMIHUB_EGRESS_GATE=annotate` to only report
while you investigate a new destination. The report goes to the terminal
summary, the GitHub step summary and `artifacts/egress/<lane>.json`. For a local run behind
a proxy, `TERMIHUB_EGRESS_ALLOW` adds comma-separated CIDRs or `ip:port`
entries. An allowlist entry is one JSON file named `<issue>-<slug>.json`, with
a `nodeid` regex, a `remote` regex (searched in `ip:port`), or both, plus an
`issue` and a `reason`. The machinery tests are in
`tests/system/tests/test_egress.py` and `test_profile_defaults.py`.

### Docker Hub resilience in CI (#4614)

The container-fixture jobs pull their base images (`ubuntu`, `debian`,
`nginx`, `alpine`, `rust`; list the fixture bases with
`scripts/internal/registry-mirror.sh fixture-images`) from Docker Hub. Pulled
unauthenticated, a busy day hits Docker Hub's per-IP limit on the shared
runners (`toomanyrequests`) and a Docker Hub hiccup (`Requesting bearer token:
invalid status code from registry 500`) reds unrelated PRs. Two layers, no
secret, keep that from happening:

- **Registry mirror.** The composite action
  [`.github/actions/docker-hub-mirror`](../.github/actions/docker-hub-mirror/action.yml)
  runs right after checkout in every job that pulls a Docker Hub image: the
  `core-integration` and `polkit-dbus` jobs of
  [`integration-fixtures.yml`](../.github/workflows/integration-fixtures.yml),
  the `system-integration` and `agent-docker-integration` jobs of
  [`system-integration.yml`](../.github/workflows/system-integration.yml) (the
  nightly), and the `sandbox-docker` job of
  [`plugin-packaging.yml`](../.github/workflows/plugin-packaging.yml).
  [`release-candidate.yml`](../.github/workflows/release-candidate.yml) calls
  the first two workflows, so the release gate is covered too. The action adds
  `mirror.gcr.io` to the Docker daemon's `registry-mirrors` and restarts it,
  and writes a `registries.conf.d` drop-in that mirrors `docker.io` for rootless
  Podman (the `TERMIHUB_REQUIRE_PODMAN` spawn test pulls `alpine:3`). A miss on
  the mirror falls back to Docker Hub inside the daemon, and a daemon that does
  not come back with the new config gets its original `daemon.json` restored.
  Linux only; the macOS/Windows legs skip it.
- **Retried pulls.** The action then pre-pulls the job's images with
  `scripts/internal/registry-mirror.sh pull`, which retries each pull with
  exponential backoff (4 attempts; 10 s, 20 s, 40 s) before failing with a
  clear "registry outage or pull limit?" error, instead of cascading into every
  `require_docker!` test. A pull that fails while the image is already present
  locally uses the local copy. `tests/docker/polkit/run.sh` pre-pulls its rust
  builder and debian base the same way, so it also rides out a hiccup on a
  workstation. The Docker fixture image builds keep their own bounded retry
  (#2768).

**Test images the tests start themselves (#7210).** The Rust and Python
tests that start a public image (the `core/tests/docker_*` suites, which also
run in the per-PR _Run Tests_ gate without the mirror action, the agent Docker
suites and `test_external_spawn.py`) never name a Docker Hub image. They use
the ECR Public mirror of the Docker library (`public.ecr.aws/docker/library`),
which has no anonymous Docker Hub pull limit, through one shared definition:
`core/src/test_images.rs` (`ALPINE_3`, `ALPINE_LATEST`, `mirrored()`) for Rust
and `tests/system/termihub_harness/container_images.py` for Python. Their pull
helpers (`test_images::ensure_image`, the agent's `common::pull_test_image`,
`container_images.pull_image`) retry a `429` or transient registry error with
exponential backoff (5 attempts; 5 s, 10 s, 20 s, 40 s) and give up at once on
a permanent error. A pull that still fails reports the image, the registry and
the rate limit, then skips, or fails under `TERMIHUB_REQUIRE_DOCKER`. A new
test that starts a public image must take its reference from these modules.
The CI pre-pull lists above name the same mirror references.

`scripts/internal/check-script-headless.sh` runs the helper for real in the
_Shell Script Quality_ job: `configure` against temp files and `pull` against a
stub CLI that fails, retries, gives up and falls back to a local copy.

**Maintainer option: authenticated pulls.** If the mirror ever stops being
enough, add a `docker/login-action` step (pinned by SHA) before the
`docker-hub-mirror` step, logging in to Docker Hub with a read-only access
token stored as repository secrets (for example `DOCKERHUB_USERNAME` /
`DOCKERHUB_TOKEN`). Authenticated pulls get a higher per-account limit. It is
not wired in: it needs a secret only a maintainer can create, and secrets are
not available to pull requests from forks.

### Agent-crate Docker Rust tests — nightly `agent-docker-integration` job (TIN-008)

Separate from the Python bridge lane above, the agent crate has **Rust**
real-daemon Docker integration suites: `agent/tests/docker_integration.rs` (7
tests, including session monitoring of a distroless and a `/proc` container
from #3871, and browsing files inside a container through its session daemon
from #3242), `agent/tests/docker_deferred_update_integration.rs` (1 test), and the
Docker case in `agent/tests/self_update_integration.rs`
(`active_docker_session_is_never_interrupted`). Each carries a `#[ignore]`, so
the per-PR `cargo test --workspace` gate ([`code-quality.yml`](../.github/workflows/code-quality.yml)
→ _Run Tests_) never runs them — real-daemon tests are slow and must not flake
the fast merge gate. They also keep a `docker_ready()` self-skip for a host with
no Docker, which `TERMIHUB_REQUIRE_DOCKER=1` turns into a failure (#4338).

The [`system-integration.yml`](../.github/workflows/system-integration.yml)
`agent-docker-integration` job (Linux-only; the suites are `#![cfg(unix)]` and
the macOS/Windows runners have no usable Linux Docker daemon) is where they
actually execute. It first asserts `docker info` succeeds, then runs
`cargo test -p termihub-agent --test docker_integration --test docker_deferred_update_integration --test self_update_integration -- --ignored`
with `TERMIHUB_REQUIRE_DOCKER=1`, so an unreachable daemon or a container that
will not start fails the job instead of skipping to a false green (#4338).
`--ignored` selects exactly those 9 Docker tests (the three files carry no other
`#[ignore]`; the non-Docker `self_update` tests are filtered out), and the step
fails when fewer than 9 passed or any printed `SKIPPED:`. This is the
`#[ignore]`-plus-dedicated-`-- --ignored`-job pattern.

### `require_docker!` — visible skips and enforceable presence (TBE-006)

The `core/tests` integration suites (SSH/telnet/monitoring/tunnel/SFTP/…) and
the desktop `src-tauri/tests/sftp_transfer.rs` / `sftp_transfer_resume.rs` suites gate each test behind a
runtime `require_docker!` / `require_sftp_stress!` guard rather than `#[ignore]`,
so they compile and self-skip when the Docker fixtures are not up. The desktop
crate's in-crate Docker tests — the elevated-save tests in
`src-tauri/src/files/sftp.rs` and the agent-deploy test in
`src-tauri/src/utils/remote_exec.rs` — use the same gate through
`utils::docker_fixture_gate::fixture_ready` (#3978). Two
properties keep a skip from hiding a broken lane:

- **Skips are visible.** A skipped test prints a `SKIPPED: <fixture> not
reachable on port <n> …` line to stderr, so a human or CI scanning the output
  sees a skip — a skip is never silently green.
- **Presence is enforceable.** Setting the env var **`TERMIHUB_REQUIRE_DOCKER=1`**
  flips the guard from _skip_ to _hard-fail_: an absent/unreachable fixture then
  **panics** the test instead of returning early. A CI lane that brings the
  fixtures up sets it, so a fixture that never came up (or a container serving
  nothing) reds the lane rather than skipping to a false green. Local and per-PR
  runs leave the var unset and keep skipping gracefully. Truthy values are `1`,
  `true`, `yes`, `on` (case-insensitive).

`sftp_transfer_resume.rs` (PARITY-004, #3567) also injects faults: it kills the
fixture's `sftp-server` serving a transfer mid-flight through a long-lived
`docker exec --privileged` shell into `$TERMIHUB_TEST_PROJECT-sftp-stress`
(privileged because OpenSSH marks `sftp-server` non-dumpable, hiding its
`/proc/<pid>/fd`), then asserts the queue's auto-retry resumed rather than
restarted and the file is byte-exact. Without `docker exec` access those tests
print `SKIPPED:` (or fail under `TERMIHUB_REQUIRE_DOCKER=1`).

The [`integration-fixtures.yml`](../.github/workflows/integration-fixtures.yml)
lane (nightly, post-merge on `develop` pushes touching `tests/docker`/`core/tests`/backend
and core session-plumbing paths — never on a PR since #5461 — and via the release candidate run on every release commit — see
[Release integration gate](contributing.md#release-integration-gate)) brings the
fixtures up and runs these suites with `TERMIHUB_REQUIRE_DOCKER=1` (#2970), so a
missing fixture reds the lane. It brings up every profile a gated test needs
(default, `stress`, `fault`, `network`, `ftp`, `vnc`, `rdp`) and runs
`termihub-core` with all features under nextest's `live-fixtures` profile, the desktop
`sftp_transfer` / `sftp_transfer_resume` suites (#3039) and the in-crate
`elevated_save` / `agent_deploy` tests (#3978), each one test at a time. The profile ends a
test that hangs after 5 minutes and fails it by name, and every suite step has a limit of its
own, so one hang never hides the rest (#6030). A new gated suite whose fixture sits in another profile must
add that profile to the lane's bring-up in the same PR, or it will hard-fail
there.

### Native sshd fixture (macOS, Windows, Linux) — CI-020, TIN-007

The Docker fixtures cannot run on the hosted macOS and Windows runners, so the
**sshd-only** journeys also run against the platform's **own** OpenSSH server:

- **Fixture:** [`scripts/internal/native-sshd-fixture.sh`](../scripts/internal/native-sshd-fixture.sh)
  `up | stop | start | env | down`.
  - On **macOS/Linux** it runs `/usr/sbin/sshd` **unprivileged** as the current
    user on a loopback port (`22400 + TERMIHUB_TEST_PORT_OFFSET` or the next free
    one). It uses a temporary ed25519 host key, a temporary client key, and an
    `authorized_keys` of `tests/fixtures/ssh-keys` plus that client key, with
    `UsePAM no` / `StrictModes no`. There is no root and no change to the
    system sshd.
  - On **Windows** (Git Bash) it hands over to
    [`native-sshd-fixture.ps1`](../scripts/internal/native-sshd-fixture.ps1),
    which needs an elevated shell. It uses the preinstalled Win32-OpenSSH (or
    adds the `OpenSSH.Server` capability), creates the local user `termihubssh`
    (key auth only), and runs `sshd.exe -D` as SYSTEM from its own
    `termihub-native-sshd` scheduled task with the fixture config (no extra
    Windows service). The system `sshd` service is left untouched. A failed
    start prints the sshd log, `sshd -t` and the OpenSSH event log.
  - `up` proves a real `ssh` login and `sftp` subsystem, then prints
    `export TERMIHUB_NATIVE_SSHD=1 … _PORT _USER _KEY _HOST_PUBKEY _DIR` (and
    `_AGENT_BIN` with `--agent-binary`). `--github-env` also writes them to
    `$GITHUB_ENV`. `down` kills only the recorded sshd (verified by its command
    line) and removes all state.
  - `up --scratch-home` (macOS/Linux) sets `HOME`, the `XDG_*` dirs and
    `HISTFILE` of every SSH session to a `home` dir in the state dir, plus a
    private agent registry endpoint. It exports that dir as
    `TERMIHUB_NATIVE_SSHD_HOME`. An agent deployed through the fixture then
    never writes into the login user's real home. The login shell reads its
    dotfiles from that home and writes its history there, and it gets an empty
    `.zshrc`, so a zsh login shell starts at a prompt rather than at
    `zsh-newuser-install`. The session's working directory is still the real
    home (sshd changes into the passwd home), so a test that writes files uses
    an absolute path below `TERMIHUB_NATIVE_SSHD_HOME`. The Windows fixture
    ignores the flag, because its login user is already a dedicated test
    account.
- **Suite:** [`core/tests/ssh_native.rs`](../core/tests/ssh_native.rs) covers
  key login, the whole fixture key-type matrix, rejection of an unauthorized key
  and a wrong passphrase, exec stdout/stderr/exit status/stdin, an interactive
  shell round trip, a byte-exact SFTP file journey (mkdir, upload, stat,
  download, rename, list, delete) and a local TCP forward. It gates on
  `require_native_sshd!()`. With `TERMIHUB_NATIVE_SSHD` unset and no fixture it
  prints `SKIPPED:`. Once the flag is set, a missing fixture **panics** (the
  native twin of `TERMIHUB_REQUIRE_DOCKER`).
- **Nightly:** the `native-sshd` job in
  [`integration-fixtures.yml`](../.github/workflows/integration-fixtures.yml)
  runs [`scripts/internal/run-native-sshd-suites.sh`](../scripts/internal/run-native-sshd-suites.sh)
  (fixture up with `--scratch-home` → suite → sshd log on failure → teardown) on `ubuntu-latest`,
  `macos-latest` and `windows-latest`. It also runs on manual dispatch and in the
  release gate, but not on the path-filtered `develop` push runs. Its ubuntu leg then grades
  the hidden fish setup on a real **fish 3.x** login shell too:
  [`run-native-sshd-fish3-suite.sh`](../scripts/internal/run-native-sshd-fish3-suite.sh)
  installs Debian bookworm's fish 3.6 (checksum-pinned), makes it the fixture
  user's login shell, runs `native_05b..05d` with
  `TERMIHUB_NATIVE_SSHD_LOGIN_SHELL=fish3` and restores the shell. The test
  output, with every setup byte, is uploaded as the `fish3-ssh-trace` artifact
  (#5115). The Windows agent
  reconnect grade uses the same fixture (see
  [the agent reconnect grade](#backend-driven-agent-reconnect-across-a-prolonged-transport-drop-24762512)). Scheduled runs use
  `main`'s copy of the workflow, so these jobs start running nightly once this
  workflow reaches `main`. Until then, dispatch the workflow on a branch.
  Nothing in the recipe lives in the workflow file, so it cannot drift from the
  code it runs.

**Scratch home (#5296).** On macOS/Linux the fixture runs as the login user,
so without `--scratch-home` every session would start the real login shell with
the real dotfiles and write to the real shell history. The recipe therefore
brings the fixture up with `--scratch-home` and fails when no
`TERMIHUB_NATIVE_SSHD_HOME` is exported. No case needs the real home:

- the shell cases (`native_05`, `05b`..`05f`) start the login shell, which
  reads its rc files and writes its history below the scratch home;
- `native_06` (SFTP) starts in the real home, so it creates its test dir below
  `TERMIHUB_NATIVE_SSHD_HOME` instead (the Windows fixture has none, and its
  dedicated user's home is used as before);
- `native_05e` changes into a temp dir; the exec, key, forward and Windows-only
  cases write nothing.

The fish 3 recipe runs through `run-native-sshd-suites.sh`, so it gets the
scratch home too: fish reads `config.fish` from `XDG_CONFIG_HOME` and writes
`fish_history` below `XDG_DATA_HOME`, both in the scratch home. A local macOS
run (all 17 cases) left every shell history, rc file and `~/.ssh/known_hosts`
byte-identical, and `find "$HOME" -maxdepth 2 -newer <marker>` (without
`~/Library`) found nothing.

Run it locally:

```bash
scripts/internal/run-native-sshd-suites.sh            # up → ssh_native → down
# or by hand (keep --scratch-home, or the real login shell writes to your history):
eval "$(scripts/internal/native-sshd-fixture.sh up --scratch-home)"
cargo test -p termihub-core --features ssh --test ssh_native
scripts/internal/native-sshd-fixture.sh down
```

**What stays Linux-only, and why.** Only suites that need **nothing but an
sshd** moved to the native fixture. These stay on the Linux Docker lane:

| Suite(s)                                                                                                                               | Why it needs a Linux container                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `telnet.rs`                                                                                                                            | needs a telnet daemon; neither hosted macOS nor Windows ships one                                                                                                   |
| `ftp_*.rs`, `ftps_handshake.rs`                                                                                                        | needs the `ftp-server` fixture (plain FTP + explicit FTPS with its test certs and data)                                                                             |
| `vnc.rs`                                                                                                                               | needs Xvfb + x11vnc / TigerVNC VeNCrypt servers with a fixed test pattern                                                                                           |
| `rdp.rs`                                                                                                                               | needs xrdp + xorgxrdp and the FreeRDP shadow server (NLA)                                                                                                           |
| `ssh_auth.rs`, `ssh_banner.rs`, `ssh_compat.rs`, `ssh_advanced.rs`, `ssh_x11.rs`, `ssh_x11_req.rs`, `monitoring.rs`                    | fixture-specific servers: password auth for `testuser`, a pre-auth banner, OpenSSH 7.x, a jump host, an rbash-restricted shell, X11 forwarding, Linux `/proc` stats |
| `sftp_stress.rs`, `ssh_exec_with_stdin.rs` (SFTP-only case), `tunnel_local_forward.rs`, `network_resilience.rs`, `monitoring_fault.rs` | a pre-populated SFTP tree, a `ForceCommand internal-sftp` server, tunnel-target services, `tc`/netem fault injection                                                |

The portable parts of those (key auth for every key type, exec/stdin, SFTP
round trips, local forwarding) are exactly what `ssh_native.rs` re-covers on
all three OSes.

### System-test SSH suites on the native sshd (#5176)

The app-driven SSH/SFTP suites in `tests/system/` run on macOS and Windows
too, against the same fixture. The macOS/Windows integration lane in
[`system-integration.yml`](../.github/workflows/system-integration.yml) brings it
up with `--password-login --jump-host` (plus `--default-shell bash` on Windows)
and sets `TERMIHUB_SYSTEM_SSH_TARGET=native`. Then
[`termihub_harness/native_ssh.py`](../tests/system/termihub_harness/native_ssh.py)
takes over:

- `SSH_PASSWORD_PORT`, `SSH_KEYS_PORT`, `SSH_USERNAME` and `SSH_PASSWORD` point
  at the native sshd and its dedicated user. The repo's fixture keys are in its
  `authorized_keys`. The jump-host bastion is the fixture's second sshd, and the
  target is the first one.
- `ssh_fixtures`, `ssh_password_fixtures` and `ssh_bastion_fixtures` return the
  native target instead of starting containers.
- Only suites marked `@pytest.mark.native_sshd` (optionally
  `platforms=("darwin",)`) run. Every other test that asks for one of those
  fixtures is skipped with `SSH suite not ported to the native sshd fixture
(#5176)`, which has its own skip budget.
- `test_ssh_tunnels.py` uses the native fixture on Windows as well (it already
  did on macOS).

**Password login.** An unprivileged sshd cannot check a password. On macOS,
`--password-login` therefore creates a dedicated local user `termihubssh` with a
random password and runs sshd as root with PAM (passwordless `sudo`, which the
hosted runner has). That user's home is a fresh, throwaway home, and `down`
deletes the user again. The flag refuses to run off CI unless
`TERMIHUB_NATIVE_SSHD_ALLOW_SYSTEM_USER=1` is set, so a developer machine never
gets the account by accident. On Windows the fixture's own test user gets
password auth. The password is exported as `TERMIHUB_NATIVE_SSHD_PASSWORD` and
masked in the job log.

**Jump host.** `--jump-host` starts a second sshd on the next free port with
the same user and keys. `jump-stop` / `jump-start` drop and restore only that
bastion. The jump-host reconnect suite counts gateway sessions as the bastion
master's per-connection children. On Windows (#5422) the bastion is a second
scheduled task (`termihub-native-sshd-jump`); the harness calls the PowerShell
fixture directly there, and its `jump-sessions` action does the count.

**Windows login shell (#5422).** Win32-OpenSSH starts `cmd.exe` by default,
and many suites type POSIX commands (`echo`, `touch`, `exit`). The lane passes
`--default-shell bash`, which sets the OpenSSH `DefaultShell` to Git for
Windows' `bin\bash.exe` for the fixture's lifetime, as
`run-windows-ssh-host-suite.sh` does for its Git Bash leg. `down` restores the
value it replaced. `cmd` and `powershell` are accepted too.

The monitoring suites run there too (#5449). The app's SSH stats command
(`HOST_MONITORING_COMMAND` in `core/src/monitoring/parser.rs`) reads `/proc`
on any host that is not macOS, and under a Git Bash login that is the MSYS
runtime's emulated `/proc`. On macOS it reads `sysctl`, `vm_stat`, `df`, `top`
and `netstat` instead, so the monitoring suites run on the macOS native target
as well (#5471).

**Server-side checks (#5421).** Suites that inspect or control the server
call `ssh_server_control()` instead of building `SshServerControl` directly. On
the native target it returns `NativeSshServerControl`, which runs each step as
a key-auth `ssh` exec as the fixture user with the fixture's client key
(`TERMIHUB_NATIVE_SSHD_KEY`). It reads, writes and removes files in that user's
home with POSIX tools (`wc -c`, `ls -di`, `shasum`, not GNU `stat`), and
`home()` gives that home in place of `/home/testuser`. To drop a session, it
finds the user's terminal connections locally with `ps` as children of the
fixture's master sshd and `SIGKILL`s their user-owned processes. Killing only
the user-owned process drops the connection (checked on the unprivileged
fixture), so the root-owned handler of a `--password-login` fixture is left
alone. Off the native target it returns the Docker `SshServerControl` as before.

On Windows (#5449) the same twin runs its steps in the fixture's Git Bash
login shell. The script goes over stdin to `sh -s`, because Win32-OpenSSH does
not hand quotes in an exec command to the `DefaultShell` intact. Paths are in
SFTP form (`/C:/Users/termihubssh`, what the app's browser shows), and the twin
passes them to Git Bash as `C:/...`. The connections run as SYSTEM, so the
elevated PowerShell fixture lists them (`sessions`, as JSON) and ends them
(`kill-sessions`, only direct children of its own sshd master; a PID that
already ended between the two steps is skipped and logged, and the call waits
until the killed connections have exited, #6353). A connection
counts when a non-sshd process runs below it and none carries the twin's own
exec marker.

Parallel xdist workers share the one native sshd, so a server-drop test never
kills every connection that appeared since it connected: that diff also holds
the connections other workers opened meanwhile (#6600). Instead
`session_snapshot(app_pid)` / `new_sessions(before, app_pid)` keep only the
connection whose peer is this test's own app. The client ports come from the
app's sockets (`psutil`), and the server side names each connection's peer:
`lsof` as the login user on macOS, and the fixture's `client-ports` action on
Windows. That action names a connection's port exactly when it can (the TCP
table, else the PID-prefixed sshd log line that logged the client port), and
also lists every connection and established server-side socket with its
creation time. On the runner the master owns every accepted socket and sshd
keeps its log locked, so the harness pairs the master's connections with its
sockets in creation order, the order the master accepts and spawns them
(#6882). A wait for the session that times out names the app's ports, the
connections seen and the ports mapped to them.

**Deployed agent (#5424 macOS, #5511 Windows).** `remote_agent_fixtures` builds the
`--features test-hooks` agent for the host
(`scripts/internal/build-system-test-agent.sh --host`, into
`target/system-test-agent/`) and installs it as the fixture user's
`$HOME/.local/bin/termihub-agent`, where the app runs it. The install goes
through a temp file and a rename, and is skipped when the installed digest
already matches, so parallel workers share one agent. `REMOTE_AGENT_PORT` then
points at the native sshd. The plain agent suites (`test_remote_agent_live.py`,
`test_agent_crash_notice_live.py`, `test_agent_update_banner_live.py`, the agent
half of `test_file_browser_remote_to_local.py`, `test_remote_agent.py`)
run there. The crash notice seeds reports into the agent's real config dir,
which `agent_crash_dir()` resolves (`~/Library/Application Support` on macOS
unless `XDG_CONFIG_HOME` is set).

On Windows (#5511) the same build makes `termihub-agent.exe` (the harness runs
the script with Git Bash, never a `bash` that could be WSL's). The twin installs
it where the app's encoded PowerShell deploy step puts it,
`%LOCALAPPDATA%\termiHub\agent\termihub-agent.exe`, and resolves that path in
the forward-slash form the app stores for a Git Bash login shell
(`C:/Users/…/termihub-agent.exe`). The binary goes raw to a `cat >tmp` exec
beside it (a quote-free command that carries the exec marker), then a script
renames it into place. Inlining it as base64 in the `sh -s` script, as the
small writes are, would be read a byte at a time and take minutes. A running
`.exe` cannot be overwritten, so the old one is renamed aside first. The editor has no agent-path
field, so `AgentUi.create_remote_agent(agent_path=…)` writes the path into the
saved agent in `connections.json`, as a parallel instance would; the app's file
watcher reloads it within a second. The agent's shells on Windows are
PowerShell, so the agent half of `test_file_browser_remote_to_local.py` seeds
its files with `Set-Content`. Crash reports go to `%APPDATA%\termihub-agent`.
The agent-host variants stay macOS only.

**Agent-host variants (#5444, macOS).** The armed (Apply Now), real-swap and
keyboard-interactive agent suites log in to extra sshds of the fixture,
started by the harness with `native-sshd-fixture.sh variant-up` on fixed ports
above the main one (`+10` pending, `+11` swap, `+12` kbdint). Each variant has
its own `HOME`, XDG dirs and agent registry, and gets its test-hook env through
sshd `SetEnv`, so the pending-update announcement never reaches the plain agent
suites. The real-swap host is reset per test attempt: its home is wiped, the
variant restarts with a fresh registry and the hook armed with the staged
binary's path and digest, the agent is reinstalled, and the update is staged in
the agent's `<config>/updates`, signed with the TEST-ONLY key
(`termihub_harness/ed25519.py`; the runner's `openssl` is LibreSSL). The
keyboard-interactive variant authenticates through PAM, so it needs the root
sshd of a `--password-login` fixture and only runs on CI.

**Fixture-specific hosts (#5423, macOS).** The editor-permission, banner and
SFTP-only suites log in to more variants (`+13` sudo, `+14` nosudo, `+15`
banner, `+16` sftponly), each brought up with its own `variant-up` flag:

- `--sudoer`: a sudoers drop-in, `/etc/sudoers.d/termihub-native-sshd`, lets the
  fixture user run anything as root with its password. `visudo -c` checks the
  file before it goes in and the whole policy after.
- `--second-user`: the `nosudo` host logs in as a second dedicated user,
  `termihubnosudo`, with the same password and keys and no sudo rule.
- `--elevated-target`: the root-owned `/etc/termihub-elevated-target.txt` the
  editor opens read-only and saves with sudo.
- `--banner`: a pre-auth `Banner`, plus a MOTD line the variant home's `.zshrc`
  prints at login.
- `--sftp-only`: `ForceCommand internal-sftp`. macOS has no `/etc/hostname` and
  its `/etc` is a symlink, so the SFTP-only suite opens `/etc/hosts` through
  `/private/etc` there.

The first three change system config. Like `--password-login`, they refuse off
CI unless `TERMIHUB_NATIVE_SSHD_ALLOW_SYSTEM_USER=1` is set, and they need that
fixture's root sshd. `down` removes the drop-in, the file and the second user,
and only the fixed paths and names it recorded in the state dir.

**Banner and SFTP-only hosts on Windows (#7324).** The Windows fixture
(`native-sshd-fixture.ps1 -Action variant-up`) serves those two hosts as well,
on the same ports (`+15` banner, `+16` sftponly). Each is one more
Win32-OpenSSH sshd for the fixture's test user, with its own scheduled task
(`termihub-native-sshd-v-<name>`) and its config, log and port under
`<state dir>\variants\<name>`:

- `-Banner`: a pre-auth `Banner` with the text of the `ssh-banner` image. There
  is no MOTD: the variants share the test user's profile, so a line printed by
  its login shell would reach the main sshd's suites too.
- `-SftpOnly`: `ForceCommand internal-sftp`. Windows has no `/etc`, so the
  fixture writes the file the suite opens read-only into the test user's home,
  `termihub-readonly\hostname`: owned by Administrators, the test user may only
  read it. The suite enters it straight from the home directory.

`variant-up` proves the host before it returns: login and SFTP, the banner
text on the banner host, and a refused exec on the SFTP-only host. `down`
stops the variants and removes their tasks and the read-only file. The sudo
hosts stay off Windows (no `sudo`, no POSIX permissions), and so do the
keyboard-interactive and X11 hosts.

Which suites run where:

| Suite(s)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | macOS                                                                                           | Windows                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `test_credential_store.py`, `test_ssh_keys.py`, `test_ssh_extended.py`, `test_ssh_password_extended.py`, `test_ssh_env_vars.py`, `test_ssh.py` (password, prompt flow, key auth, session output, server disconnect), `test_ssh_tunnels.py`, `test_ssh_baseline.py`, `test_sftp_infra.py`, `test_ssh_agent_error.py`, SSH connect flash, jump host, `test_transfer_view_live.py`, `test_transfer_relaunch.py`, `test_transfer_queue.py`, `test_file_browser_drag_sftp_live.py`, SFTP VS Code handoff, `test_ssh_sftp_cwd.py`, external SSH spawn, `test_session_sftp_no_orphan_on_quit.py` | yes                                                                                             | yes                                                                                          |
| `test_ssh_monitoring.py`, `test_ssh_monitoring_settings.py`, `test_ssh.py` (monitoring)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | yes: the stats command detects macOS and reads `sysctl`, `vm_stat`, `top` and `netstat` (#5471) | yes: the MSYS runtime behind the Git Bash login emulates `/proc`                             |
| `test_file_browser_remote_to_local.py`, `test_remote_agent_live.py`, `test_agent_update_banner_live.py`, `test_agent_crash_notice_live.py`, `test_remote_agent.py`                                                                                                                                                                                                                                                                                                                                                                                                                        | yes                                                                                             | yes (#5511): a host agent at the app's deploy location; the agent definitions carry its path |
| the agent-host variants (Apply Now, real swap, keyboard-interactive)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | yes                                                                                             | no: extra sshds of the fixture that only the macOS fixture starts                            |
| `test_ssh_banner.py`, `test_sftp_only_host_live.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | yes                                                                                             | yes (#7324): `variant-up` of the Windows fixture                                             |
| `test_editor_permissions_live.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | yes                                                                                             | no: Windows has no sudo host                                                                 |

**What stays on the Linux lane in `tests/system/`.** These suites still skip on
macOS and Windows. Each skip reason has a capped fragment in
`tests/system/skip-allowlist.d/` (`5176-*.json`), so one more suite skipping for
that reason fails the lane:

| Suite(s)                                                                                                            | Why                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test_telnet.py`, `test_ftp_file_browser_live.py`, `test_vnc_file_transfer.py`, the VeNCrypt suite of `test_vnc.py` | need a telnet daemon, the `ftp-server` container, or Xvfb-backed VNC servers                                                                          |
| `test_ssh_kbd_interactive.py`, X11 suites                                                                           | fixture-specific servers: a two-factor PAM module, X11 forwarding                                                                                     |
| `test_editor_permissions_live.py` (Windows only)                                                                    | fixture-specific servers: sudo/no-sudo hosts with a root-owned file                                                                                   |
| `test_network_tools_agent_live.py`                                                                                  | on the native target the agent host is this computer, so "the agent's sockets, not this computer's" cannot be told apart (its own skip reason, #5449) |

The render, status-bar, resize, reconnect and Tight JPEG suites of
`test_vnc.py` do run on macOS and Windows (#7323): their `vnc_server_fixtures`
and `vnc_jpeg_server_fixtures` fixtures start the pure-Python scripted VNC
server (`tests/system/termihub_harness/vnc_server.py`) where no container
runtime exists. It serves the same 1024x768 four-quadrant desktop on a free
loopback port and can be stopped and restarted on that port, so VNC decode,
scaling and reconnect are graded in WKWebView and WebView2. Its JPEG desktop
(`desktop="jpeg"`) is the `vnc-jpeg-server` container's: the 512x384 gradient
as one Tight JPEG rectangle (committed bytes,
`termihub_harness/vnc_assets/jpeg_gradient.jpg`, regenerated with
`make_jpeg_gradient.py` there) on a grey desktop, then one CopyRect of it, so
the webview's JPEG pass-through decode is graded there too. On Linux the
fixtures are the containers, as before.

### Agent deploy, probe, update and reattach on the native sshd (#5208)

[`native_sshd_deploy_journey_tests.rs`](../src-tauri/src/terminal/agent_manager/native_sshd_deploy_journey_tests.rs)
is the live half of the in-process deploy tests (#5162). It runs on Linux,
macOS and Windows against the native sshd fixture with two real agent builds:

1. **Deploy.** `install_agent_bytes` installs build A. The result must report
   A's exact version line.
2. **Probe.** `probe_remote_agent` finds the agent and reports a compatible
   version.
3. **Session.** It connects over SSH exec `--stdio`, starts a background
   session with a counter, and disconnects. The session daemon keeps running.
4. **Update.** Build B is installed while that daemon runs. The result must
   report B's version line and leave no backup, and the probe must see B.
5. **Reattach.** It reconnects through B, finds the same session id,
   re-attaches, and expects the counter past its old value and still
   advancing.

A and B are the same source built with different `TERMIHUB_BUILD_BRANCH`
labels, so their `--version` lines differ. On Windows the test reuses the
Windows SSH-host helpers (connect, PowerShell session).
[`scripts/internal/run-native-sshd-deploy-journey.sh`](../scripts/internal/run-native-sshd-deploy-journey.sh)
builds both agents, brings the fixture up with `--scratch-home`, and runs the
test with `TERMIHUB_REQUIRE_NATIVE_SSHD_DEPLOY=1`. A missing fixture fails
instead of skipping. The script fails when the test skipped or did not run,
and it always tears the fixture down. The `native-sshd` job of
`integration-fixtures.yml` runs it as its own step on all three OSes.
Run it locally the same way:

```bash
scripts/internal/run-native-sshd-deploy-journey.sh
```

This lane is not instrumented for coverage (the job runs plain `cargo test`).
The line coverage of `agent_deploy.rs` comes from the per-PR unit tests
instead. The in-process host tests (#5162) drive the install half.
[`agent_deploy_prologue_tests.rs`](../src-tauri/src/terminal/agent_deploy_prologue_tests.rs)
drives what runs before it in `deploy_agent`, `stage_agent_binary`,
`update_agent` and `probe_remote_agent`. The fake host listens on a loopback
port, so the production `connect_and_authenticate` dials it. A local file
stands in for the `AppHandle`-bound binary resolution.

### Windows SSH host: agent deploy, connect, reattach and backends (#3684)

The same Windows native sshd fixture doubles as a **Windows remote-agent
host**. [`windows_ssh_host_tests.rs`](../src-tauri/src/terminal/agent_manager/windows_ssh_host_tests.rs)
runs one walkthrough per OpenSSH `DefaultShell` (`cmd.exe` and PowerShell):

1. **Deploy + install (MT-AGENT-18/19).** It detects the Windows host and its
   `DefaultShell`, then runs the production `install_agent_bytes`: SFTP upload,
   the shell-specific install command, the `--version` check and resolving the
   `%LOCALAPPDATA%` path. It then asserts that the upload temp file was moved.
2. **Connect (MT-AGENT-20).** It starts the installed agent over SSH exec
   `--stdio` with `reconnect_agent` and round-trips I/O through a session.
3. **Reattach (MT-AGENT-24).** It disconnects with a counter running in a
   daemon-backed session. After the reconnect it expects the same session id,
   a counter past its pre-drop value, and a counter that keeps advancing.
4. **Update rollback (#5219).** `windows_ssh_host_tests/rollback.rs` checks
   that a failed backup, restore or install copy/move exits non-zero through
   the `DefaultShell`. It installs a working agent and then a binary that
   cannot start, and expects `RolledBack` with the original exe back at the
   install path and still running. A leftover `termihub-agent.previous.exe`
   next to a broken install must be restored by the next deploy.

A third walkthrough, `bash_default_shell_deploy_install_connect_reattach`
(#5523), runs steps 1 to 3 with Git Bash as the `DefaultShell`. The deploy
must run every step as an encoded `powershell.exe` command (#5449). The
install path it reports is stored as the agent path through the
`ConnectionManager` (#5522), in the forward-slash `C:/…` form, and the
connect then launches the stored path from Git Bash. This leg has no
spaced-path step: the encoded deploy refuses an install path with a space.

Binary resolution (cache, bundle or download, plus the release-signature
check) needs a Tauri `AppHandle`. The test therefore uploads a locally built
`termihub-agent.exe`, and everything from the upload on is the production path.

[`scripts/internal/run-windows-ssh-host-suite.sh`](../scripts/internal/run-windows-ssh-host-suite.sh)
`<cmd|powershell|bash>` builds the agent and sets
`HKLM\SOFTWARE\OpenSSH\DefaultShell`. It then brings the fixture up
(`--agent-binary`) and runs that shell's test with
`TERMIHUB_REQUIRE_WINDOWS_SSH=1`, then the agent-side suite below (not on the
`bash` leg, which runs its core SSH tests and the deploy test only). It fails
when an expected test skipped or did not run. On exit it removes the key from
the `ssh-agent` service and restores the service, tears the fixture down and
restores the previous `DefaultShell`.
The script needs an elevated Git Bash on Windows.

A second phase covers what a Windows-hosted agent opens from that host:
[`agent/tests/native_sshd_agent_backends.rs`](../agent/tests/native_sshd_agent_backends.rs)
drives a real `--stdio` agent against the same fixture.

1. **SSH session through the agent (MT-AGENT-26).** I/O round-trips, a resize
   keeps the session alive, and closing it ends the session daemon process.
2. **The agent host's credentials (MT-AGENT-27).** Key auth with the default
   path `~/.ssh/id_rsa`, resolved under the agent's `%USERPROFILE%`, and
   `authMethod = agent` through the Windows `ssh-agent` service, which the
   recipe starts with the fixture key loaded.
3. **Docker engine over its named pipe (MT-AGENT-28, engine half).**
   `docker.list_containers` reaches the runner's engine with no `DOCKER_HOST`.
   A container session stays manual: the Docker backend needs a Linux image,
   and hosted Windows runners run only Windows containers. The recipe skips
   this one test, with a warning, when no engine answers.

The same SSH tests run against the macOS/Linux native sshd too (`eval` the
fixture's exports, then `cargo test -p termihub-agent --test
native_sshd_agent_backends`); there the agent-auth test starts its own
`ssh-agent`.

The daemon-recovery tests in
[`agent/tests/local_agent_integration.rs`](../agent/tests/local_agent_integration.rs)
(buffer replay after a reattach or reconnect, a fresh agent recovering a dead
agent's session, shell state and a running loop surviving the swap) run on
Windows over named pipes as well, in the post-merge `Agent Live Tests (Windows,
serial)` job. Only the exactly-once replay count stays unix-only, because
ConPTY repaints its screen.

The [`windows-ssh-host.yml`](../.github/workflows/windows-ssh-host.yml) lane
runs the recipe once per shell: nightly, on manual dispatch, and post-merge on
`develop` pushes that touch the deploy/connect paths (never on a PR, #5461). Like the other nightly lanes, its schedule only starts
once the workflow is on `main`. Off Windows, or without
`TERMIHUB_WINDOWS_SSH_DEFAULT_SHELL`, the tests print `SKIPPED:` and pass.

### Linux polkit D-Bus path (#3553)

The Linux OS re-auth verifier's result mapping is unit-tested against a fake
authority; the **real** D-Bus transport
([`polkit/dbus.rs`](../src-tauri/src/credential/os_auth/polkit/dbus.rs):
`EnumerateActions`, `CheckAuthorization` with a `system-bus-name` subject,
`CancelCheckAuthorization` on timeout) is covered headlessly by
[`tests/docker/polkit/`](../tests/docker/polkit/). A Debian container runs a
system bus + `polkitd` (no desktop session), and the `termihub-polkit-probe`
workspace member — which compiles the shipped `authority.rs` + `dbus.rs` by
path, so no Tauri build is needed — is driven as an unprivileged user through:

| Scenario                                         | Expected                                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `polkitd` not running                            | `ServiceUnavailable`                                                                    |
| Policy file not installed (AppImage / portable)  | not registered; `check` → `ActionNotRegistered`                                         |
| Shipped `com.termihub.app.policy` installed      | registered                                                                              |
| Shipped defaults, subject outside a session      | denied (`allow_any = no`)                                                               |
| Rules file returns `YES` / `NO`                  | authorized / denied                                                                     |
| Rules `AUTH_SELF`, no agent                      | `is_challenge` (the "no agent" outcome)                                                 |
| `pkttyagent` + right / wrong password (real PAM) | authorized / denied                                                                     |
| Agent answers `Error.Cancelled` (dialog Cancel)  | `polkit.dismissed`                                                                      |
| Agent never answers, 3 s prompt bound            | `TimedOut`; `dbus-monitor` sees polkit accept the verifier's `CancelCheckAuthorization` |

Run it from any OS with Docker (it builds the probe in a
`rust:<.github/rust-version>-slim-trixie` container and names everything after
this checkout's `TERMIHUB_TEST_PROJECT`):

```bash
tests/docker/polkit/run.sh          # keeps the cargo cache volumes for fast reruns
tests/docker/polkit/run.sh --clean  # also removes the image and volumes (CI)
```

It runs in the `polkit-dbus` job of the
[`integration-fixtures.yml`](../.github/workflows/integration-fixtures.yml) lane
(nightly, and post-merge on `develop` pushes touching `tests/docker/**`, the polkit
module or the policy file) — not in the per-PR lane, since it needs a system bus. The real desktop
agents' dialogs (GNOME Shell, KDE) remain a manual check — MT-CRED-14 on the
[release-gating checklist](#release-gating-manual-checklist).

### Real OS keychain: deferred backup-restore import (#4659)

A backup restore into the OS-keychain store defers its credential import until
the startup swap succeeded (#4414). Unit tests use the `keyring` mock or a fake
store. The seal service is injected through `OsKeychainStore::with_index_and_seal`
(no `cfg!(test)`, #5163), so unit tests run the shipped deferring store and cover
both arms; the `unseal_and_write` failure branches (store or seal key unavailable,
wrong or invalid key id, truncated seal) have named fake-store tests in
[`backup/tests_deferred_import.rs`](../src-tauri/src/backup/tests_deferred_import.rs).
The real path —
the seal key in the OS credential store, the import applied after the swap, the
key deleted afterwards, and a failed swap leaving the keychain unchanged — is
covered by the opt-in tests in
[`backup/tests_real_keychain.rs`](../src-tauri/src/backup/tests_real_keychain.rs).

They touch the keyring only when `TERMIHUB_REAL_KEYCHAIN_TESTS=1`; otherwise
they return immediately. They write under run-unique service names (never the
real `termiHub` / `termiHub-backup-restore` entries) and a drop guard deletes
every entry, even when an assertion fails. Run them through the wrapper, which
provides a throwaway store and fails unless both tests ran:

```bash
scripts/internal/real-keychain-tests.sh     # macOS, Linux
scripts\internal\real-keychain-tests.cmd    # Windows
```

| Platform | Store used by the wrapper                                                                                                                                                           |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS    | a temporary keychain, made the default only while the tests run; the login keychain is untouched                                                                                    |
| Linux    | a private `dbus-run-session` with its own `gnome-keyring-daemon` in a temporary directory, unlocked with a random non-empty password (an empty one creates no `default` collection) |
| Windows  | the user's Credential Manager (no throwaway store), with the guarantees above                                                                                                       |

On macOS the wrapper also runs the two `#[ignore]`d framework smoke tests,
`credential::hw_key::macos` (an unsigned binary's hardware-key probe reports the
missing entitlement) and `credential::os_auth::macos` (the LocalAuthentication
preflight returns without prompting), and fails unless both ran (#5163). Neither
shows UI, so they run headlessly on the runner.

Also on macOS, the wrapper runs the OS keychain store tests in
[`commands/credential_real_keychain_tests.rs`](../src-tauri/src/commands/credential_real_keychain_tests.rs)
(#5514) under a per-run keychain namespace (`TERMIHUB_DEV_NAME=ci-<run>`, so the
service is `termiHub-dev-ci-<run>`; the tests refuse any other namespace): a
read of a never-written key, set/get/delete, choosing the OS keychain store and
switching to a master password, back, and to `none`, and a leftover item another
binary wrote (`/usr/bin/security`, the shape an earlier, differently signed
build leaves), which must read as absent, not block a switch, and be replaced
when the same account is saved (#5527, both the dev-build and the release item
policy). An update test re-signs a copy of the test binary ad-hoc (a new code
directory hash, as every ad-hoc signed update has; a release signed with the stable identity
of #5545 keeps its designated requirement instead) and runs one ignored
helper test in it: the copy cannot read what the original saved, gets the
recovery message, and saves over it. They disable keychain user interaction,
so no access prompt appears.

CI runs the wrapper on every leg of the `Run Tests` job (`code-quality.yml`; the
`.cmd` twin on Windows) — on every PR touching Rust and every push to `develop`,
so ubuntu, macOS and Windows grade the real-keychain path continuously,
reusing the already-built lib test binary. The end-to-end check in the real app
(MT-CRED-18) is automated in the integration lane by
[`test_os_credential_store.py`](../tests/system/tests/test_os_credential_store.py),
see [OS credential stores in the harness](#os-credential-stores-in-the-harness-4929).

### OS credential stores in the harness (#4929)

[`test_os_credential_store.py`](../tests/system/tests/test_os_credential_store.py)
drives the built app through its UI and reads the OS credential store directly
with [`termihub_harness/os_store.py`](../tests/system/termihub_harness/os_store.py).
It replaced the guided-manual checks MT-CRED-01/02/03 (a saved password lands in
the OS store under the app's service and account `<connection-id>:password`)
and MT-CRED-18 (a backup restore imports its credentials after the startup swap
and leaves no `termiHub-backup-restore` seal key; a failed swap, forced by
locking the restored `connections.json`, keeps everything unchanged). A suite
opts in with `os_credential_store = True`; the harness opens the store before
the app launches and closes it afterwards. Each store gives the app a fresh
keychain namespace (`TERMIHUB_DEV_NAME=ci-<hex>`): the test-bridge app is an
isolated build (#5478), so its items live under `termiHub-dev-ci-<hex>` and
`termiHub-backup-restore-dev-ci-<hex>`, never under the installed app's names
or another run's.

[`test_os_credential_store_first_save.py`](../tests/system/tests/test_os_credential_store_first_save.py)
(#5514) automates the first-save flow on a fresh profile: Save credentials
opens the storage chooser, **OS Keychain** is chosen, the password lands in the
OS store and resolves on connect, the store switches to a master password and
back, then to `none` (which removes the item), and no step may log an OS
keychain read failure. It runs in the integration lane on all three platforms.

| Platform | Store                                                                                                                                 | Secret value checked                     | Failed-swap lock                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------- |
| macOS    | a temporary keychain made the per-user default; runs only in CI or with `TERMIHUB_REAL_KEYCHAIN_TESTS=1`, otherwise the suite skips   | no: presence only (reading would prompt) | `chflags uchg`                      |
| Linux    | a private D-Bus session bus with its own `gnome-keyring-daemon` in a temporary directory; needs `gnome-keyring` and `libsecret-tools` | yes, with `secret-tool lookup`           | `sudo -n chattr +i`                 |
| Windows  | the user's Credential Manager under run-unique connection ids, deleted afterwards; seal keys are found by listing target names only   | yes, with `CredReadW`                    | a held handle that shares read only |

The backup is made in master-password mode: a backup with credentials taken
from the OS keychain asks the OS to verify the user (Touch ID, Windows Hello,
polkit), which no CI runner can answer. The switch to OS-keychain mode then
migrates the password into the OS store.

### Shell-integration artifacts in the harness (#4963)

[`test_shell_integration_artifacts.py`](../tests/system/tests/test_shell_integration_artifacts.py)
seeds four shell-integration entries, clicks **Settings → Open in termiHub → Add to
Finder** (File Explorer / your file manager on the other platforms), and reads back
what the OS file manager reads
([`termihub_harness/shell_artifacts.py`](../tests/system/termihub_harness/shell_artifacts.py)).
**Remove from Finder** must then remove every artifact and leave foreign entries
byte-for-byte.

| OS      | Asserted artifacts                                                                                                                       | Isolation                                                   | Replaces  |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------- |
| Windows | HKCU `Directory`, `Directory\Background` and `*` shell keys: one `termiHub` submenu, names, icons, `command` lines, `Extended` flag      | real HKCU: CI or `TERMIHUB_ALLOW_REAL_SHELL_REGISTRATION=1` | MT-SHI-04 |
| macOS   | `~/Library/Services/<name>.workflow`: `NSServices` menu item and file types, the Run Shell Script spawn command                          | `HOME` points at a scratch dir                              | MT-SHI-05 |
| Linux   | XDG launcher, Nautilus scripts (0755), KDE service menu, Thunar actions in `uca.xml`; foreign script, launcher, menu and action are kept | `XDG_DATA_HOME` / `XDG_CONFIG_HOME` (`sandbox_profile`)     | MT-SHI-06 |

On macOS only the app's Rust `dirs` lookups follow `HOME`; Foundation and
WebKit keep the real home, so the app still starts normally. Windows has no
per-user redirect for HKCU, and install/uninstall replace every `termihub*`
Explorer key, so it never runs on a developer machine without the opt-in. The
suites that write real registration (this one on Windows, the moved-binary
suite on macOS and Windows) hold one inter-process lock, so xdist workers on a
runner cannot clobber each other. The guided MT-SHI-04/05/06 prompts keep one
glance each: the OS actually renders the menu from these artifacts.

### External-app hand-offs in the harness (#4932)

[`test_external_app_handoffs.py`](../tests/system/tests/test_external_app_handoffs.py)
grades what the app hands to programs it does not own, without installing or
starting any of them. A suite lists the tools to shim in
`external_app_shims = ("code", "xdg-open")`; the harness then writes a
recording launcher per tool (an `sh` script, or a `.cmd` file on Windows) into a
temporary directory and puts it first on the **app's** `PATH` only
([`termihub_harness/external_shims.py`](../tests/system/termihub_harness/external_shims.py)).
Each launcher logs its argv and exits 0; `code --version` answers so the app
detects VS Code, and `code --wait <file>` appends an edit to the file first, so
the SFTP re-upload is visible on the server. No OS default handler changes and
the developer's own VS Code or file manager never runs.

| Hand-off                                         | Graded by                                                                                                           | Replaces               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Open in VS Code (file, folder, SFTP file)        | the `code` shim's argv; for SFTP the edited copy reaching the server                                                | MT-FB-04/14/15/22      |
| Open in File Manager (toolbar, folder row, .app) | Linux: the `xdg-open` shim. Windows: Explorer's open folders (`Shell.Application`). macOS: no error, `.app` not run | MT-FB-21/32            |
| Set up SSH agent tab                             | the tab's `Agent pid` line (macOS/Linux); the elevated command in the PowerShell tab (Windows, CI or opt-in only)   | MT-SSH-09              |
| Forwarded X11 window (`test_ssh.py`)             | `xdotool search` on the Xvfb display (Linux)                                                                        | MT-XPLAT-03, MT-SSH-15 |

macOS opens folders through `/usr/bin/open`, which has no `PATH` lookup, and
hosted runners refuse Finder automation, so a local run can add the Finder
front-window check with `TERMIHUB_ALLOW_FINDER_QUERY=1` (it triggers the
Automation permission prompt). The Windows Set up SSH agent case raises a UAC
prompt, so outside CI it runs only with `TERMIHUB_ALLOW_ELEVATION_PROMPT=1`.

### Network-dependent grades (#4961)

[`test_plugin_discovery_https.py`](../tests/system/tests/test_plugin_discovery_https.py)
(MT-APP-03) is the one integration suite that needs the internet: the app
fetches the real plugin index from GitHub and installs a pinned package,
`tests/fixtures/plugins/clock-widget-1.0.0.termihub-plugin` at the commit that
added it, by its raw URL and SHA-256, into the instance's isolated config dir.
It runs in the nightly lane on every OS (the `integration` marker; per-PR CI
never reaches the network).

Before the app fetches anything, the test probes the same URL from the harness
([`termihub_harness/https_probe.py`](../tests/system/termihub_harness/https_probe.py)).
No answer (DNS, TLS, connect or timeout failure) or an HTTP 5xx/429 is a GitHub
outage: the test skips with a `network unavailable: cannot reach …` reason,
the one skip `tests/system/skip-allowlist.d/` admits for this module. Any other answer is
graded, so a 404 (a deleted index, a wrong default URL) fails the lane.

The default index URL points at `main`. Until `main` ships plugin discovery
(the test asks `main` for its `plugin_index.rs`), a develop or release-candidate
grade loads the same index path from `develop` through the custom index URL
setting; once `main` ships it, the default index must load from `main`.

### Real OS input grades (#4935)

The bridge drives the app with synthetic DOM events, which never pass through
the OS keyboard layout, window focus or the OS pointer.
[`termihub_harness/os_input`](../tests/system/termihub_harness/os_input/)
injects **real** OS input instead, always aimed at the test instance's **PID**
(the maintainer runs an installed termiHub beside it, so nothing ever targets
termiHub by name):

| OS      | Keys                                         | Pointer                      | Window / app                                                      |
| ------- | -------------------------------------------- | ---------------------------- | ----------------------------------------------------------------- |
| Linux   | `xdotool` (XTEST) on the CI Xvfb display     | `xdotool`                    | `xdotool search --pid`; `openbox` started by the suite for focus  |
| macOS   | `CGEventPostToPid` (routed by PID)           | HID-tap `CGEvent`            | `CGWindowList` by owner PID; reopen / quit Apple events by PID    |
| Windows | `SendInput` into the PID's foreground window | `SetCursorPos` + `SendInput` | `EnumWindows` + `GetWindowThreadProcessId`; `SetForegroundWindow` |

A by-name target (app name, bundle id, title) is refused before anything runs.
Input that goes to whatever has focus (XTEST, `SendInput`, any pointer event)
is **global**: it runs only on a GitHub runner or with
`TERMIHUB_OS_INPUT_GLOBAL=1`, and every event is preceded by a check that the
frontmost window belongs to the test instance or a harness-owned helper window.
Without either the suites skip on a developer machine.

On the macOS and Windows legs of the nightly lane the three suites run in a
step of their own at `-n 1`, after the bulk step's two-worker session has
exited (#5031). Global input goes to whatever window is in front, and every test
app is pinned always-on-top at the same spot (#957), so under two workers the
other worker's app took the foreground: the tab tear-off released its tab onto
that app and never tore off. The step has its own skip-guard lanes,
`os-input-macos` and `os-input-windows`, and runs even when the bulk step
failed. Linux needs no split: its bulk lane already runs one worker.

Two guards keep the grades exclusive (#5467). An OS-input suite fails, never
skips, in a session with more than one xdist worker. The develop nightly of
2026-11-11 ran the suites that way: a scheduled run reads the default branch's
copy of the workflow, and that copy did not have the split yet. Before every
calibration, the harness also waits up to 10 s for any other termiHub process
to exit. That covers an app leaked by an earlier session or a crashed worker,
a parallel worker's app and an installed termiHub. If one is still alive, the
grade fails with `ForeignAppAlive`, which names each PID, who launched it and
whether that pytest process still runs. The guard only reads the process
table: it never signals a foreign process or sends it input. The
frontmost-window refusal (`GlobalInjectionRefused`) is unchanged, and it now
also names a foreign termiHub that holds the foreground.

**One failure per environment refusal, no reruns (#6148).** The OS-input step
runs with `--reruns 0`: a grade is honest on its first attempt. Some failures
are the same for every test of the step: global input not allowed on this
host, a foreign termiHub alive (`ForeignAppAlive`), or a host that cannot inject
at all (a missing tool or permission, or a shared xdist session; on CI also
whatever `unavailable_reason` reports). They are `EnvironmentRefusal`s. The
first one ends the session after that test, with one message naming the lane
(`os-input-macos` / `os-input-windows`) and the cause, instead of failing every
grade the same way. A per-test miss is not a refusal and does not stop the
session: a calibration that found no window, or another app's window in front
at one moment. A cover such as a system alert is still stepped around (#6143).
Linux runs these files inside its bulk lane, so a refusal there never stops
that session. After every OS-input test, a native dialog of the test instance
that the test left open (`#32770`, an `NSSavePanel` sheet, a GTK chooser) is
closed with Escape, so it cannot sit over the next test's window.

**Running the grades locally.** They inject real keys and pointer events, so on
a developer machine they skip unless you opt in. Close other apps on that
display, quit any other termiHub, then run:

```bash
TERMIHUB_OS_INPUT_GLOBAL=1 ./scripts/test-system-py.sh --debug -m integration \
  tests/test_os_input_desktop.py tests/test_os_input_keyboard.py -n 1
```

Keep your hands off the keyboard and pointer while it runs. macOS also needs
the Accessibility permission for the terminal that runs pytest.

A screen point comes
from the element's DOM rect, calibrated by one trusted `pointermove` the
`osInputProbe` bridge verb records, so title bars and window-manager offsets
need no guessing. That verb also returns `isTrusted`, which proves the input
came from the OS.

| Suite                                                                            | Grades                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`test_os_input_keyboard.py`](../tests/system/tests/test_os_input_keyboard.py)   | MT-NIN-15 (dead keys: US-International on Linux and Windows, Option combos on macOS), German AltGr+E → € and the ^ dead key (Linux), MT-NIN-31 (real Caps Lock), MT-KB-01..04 (copy/paste shortcuts, plain Ctrl+C on macOS/Linux), terminal select-all (Cmd+A / Ctrl+Shift+A selects the output, plain Ctrl+A reaches the shell on Windows/Linux, #6267), the command-palette chords (Cmd+P and Cmd+Shift+P / Ctrl+Shift+P from a terminal and the editor, Escape closes; bare Ctrl+P stays previous-history on Linux, #6267), MT-NIN-20 (focus after an app switch), MT-NIN-21 (focus after the native Save dialog), MT-NIN-23 (keys reach only the focused one of two windows), MT-SHI-02 (spawn raises the window), MT-LOCAL-08 (macOS key repeat) |
| [`test_os_input_pointer.py`](../tests/system/tests/test_os_input_pointer.py)     | MT-NIN-07 (tab tear-off), MT-CONN-01 (connection into a folder), MT-FB-20 (editor tab to another panel), MT-UI-26/27/28/30 and MT-NIN-30 (right-click), MT-NIN-22 (one click into an inactive window focuses the clicked pane)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [`test_os_input_tearoff.py`](../tests/system/tests/test_os_input_tearoff.py)     | Tab tear-off across windows (#7064): a tab dropped onto another window moves there with its session; torn off onto the desktop it opens under the pointer, clamped onto the work area; the only tab of a secondary window moves that window, or joins main and the window closes                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [`test_os_input_macos_app.py`](../tests/system/tests/test_os_input_macos_app.py) | MT-WIN-01..04 (Dock reopen, Cmd+Q, Dock / AppleScript quit and Log Out, as Apple events by PID)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

The dead-key grade (MT-NIN-15) once lost its Enter on the Windows runner about
one run in three (#5024). It was not the app: the frontend sent every key, the
Enter included, to the session in order. The grade then shared the step with
TestPerformance on a second xdist worker, whose 40 PowerShell sessions write
the runner's shared PSReadLine history. The grade's PowerShell did not run the
line, and its prompt showed the other app's `echo PERF05-40` (a PSReadLine
history prediction). Since #5031 the OS-input suites run in
their own `-n 1` step, and the grade passes there on Windows.

On a missed calibration move, the Windows and macOS backends name the window
under the pointer and list every window on the desktop. On macOS the active app
is not what a pointer event hits: another process's always-on-top window can
sit over the test window while the test app is active, so the macOS listing
comes from `CGWindowList`, front to back (#5467). That is how a DevTools window,
opened by an unconsumed Ctrl+Shift+C in the debug test app, was found (#4993).

Still guided: MT-NIN-16 (OS emoji picker) and the IME candidate window
(MT-NIN-10..14) — native UI no input injection can judge.

MT-NIN-21 (#4982) drives the real native Save dialog with keys: Cmd/Ctrl+S on a
scratch editor opens it (a sheet on macOS, the GTK file chooser on Linux, the
common file dialog on Windows). The harness finds it by the test instance's PID
only — a new top-level window of that PID, or an Accessibility sheet on its
window on macOS — and on Linux and Windows types only once the dialog holds the
focus. Escape cancels it; the grade then types `one` and checks the Monaco
caret moved. A second Cmd/Ctrl+S gets a full path (on macOS through the panel's
Go to Folder field, Cmd+Shift+G, and then the name), Enter saves, the tab takes
the saved name, and `two` typed next lands at the caret and in the saved file.
On macOS the dialog's keys go through the HID tap (global, CI or opt-in only):
keys posted to the app's PID never reached the save panel, and Escape left the
sheet open.

MT-NIN-22 and MT-NIN-23 need one window of several in front (#4979). MT-NIN-22
clicks into the right shell of the termiHub window while a harness helper app is
in front: on Linux the suite's openbox focuses the clicked window, so the keys
typed next must land in the right pane only; on macOS the first click may only
activate the window, so the keys must land in the pane the app shows focused.
MT-NIN-23 raises each of two termiHub windows in turn **by its OS window
handle** (`windowactivate` on X11, `SetForegroundWindow` on Windows, the
Accessibility raise action on the window matched by frame on macOS) and proves
with `osInputProbe`'s `hasFocus` that only that window's webview holds the
focus before typing.

On Linux each OS-input suite starts its own openbox and stops it afterwards. An
openbox that exited leaves the root window's `_NET_SUPPORTING_WM_CHECK` behind,
so the harness checks that the window it names still answers before it treats a
window manager as running. Trusting the root property alone made every suite
after the first run without a window manager: no click-to-focus, and
`termihub spawn` could not raise the window. That is why the injected click did
not move the focus in #4935.

MT-LOCAL-08 (macOS key repeat) posts its autorepeat key-downs at the HID tap,
not to the PID (#4980). AppKit drops every autorepeat key-down posted with
`CGEventPostToPid`, in a plain `NSTextView` as much as in WKWebView. At the HID
tap they arrive as repeats, and press-and-hold left enabled swallows them just
as it swallows a held physical key: a probe window on the runner image inserted
one character out of 31 with press-and-hold on, all 31 with it off, and all 31
when it set `ApplePressAndHoldEnabled=false` after its window and webview
existed (termiHub's timing). The accent picker window itself never opens on a
hosted runner, so the grade is the swallowed repeats, not the window.

### Native file drop grades (#4936)

Tauri catches an OS file drag in the native window and hands the page four
window events (`tauri://drag-enter`, `-over`, `-drop`, `-leave`) with physical
webview coordinates; `useOsFileDrop` hit-tests them against its drop zones. Two
suites grade the two halves:

- **The app half, on every OS.** `OsDropUi` emits exactly those events through
  the bridge's `emitEvent` verb (a global emit reaches every window's
  `onDragDropEvent` listener, so no extra verb is needed) at an element's
  physical point: the drop highlight, the pane under the cursor, the quoting,
  the copy and the upload run unchanged.
- **The native half, on Linux.** `termihub_harness/os_input/xdnd` starts GTK
  windows the harness owns: a drag **source** offering files as
  `text/uri-list`, and a drop **target** that records the URIs and copies the
  files into its own folder. The real pointer (XTEST, by PID, refused unless
  the frontmost window is the test instance or one of these partners) drags
  between them and the app, through WebKitGTK's XDND drop target and the
  app's GTK drag source (`drag_out_start`). CI installs `python3-gi` and
  `gir1.2-gtk-3.0` for them.
- **The native half, on macOS and Windows (#4998).**
  `termihub_harness/os_input/native_dnd` starts the same two partners as
  native windows: AppKit through pyobjc on macOS (an `NSDraggingSource`
  writing file URLs, a view registered for `public.file-url`), Win32 through
  ctypes on Windows (`DoDragDrop` of a shell data object, an `IDropTarget`
  reading `CF_HDROP`). The real pointer (HID-tap events / `SendInput`, held to
  the same PID and frontmost checks) drags between them and the app, through
  WKWebView's / WebView2's drop target and the `drag` crate's
  `NSDraggingSession` / `DoDragDrop` backend. The suite runs in the OS-input
  step (`-n 1`, the desktop to itself).

| Suite                                                                                | Grades                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`test_os_file_drop.py`](../tests/system/tests/test_os_file_drop.py)                 | MT-NIN-01 (three awkward names quoted per platform; the shell receives exactly those paths), MT-UI-34 (the highlight follows the cursor between two panes and the drop lands only in the pane under it; nothing on the tab bar), MT-NIN-05 (drop onto the file browser copies), MT-FB-30 (5000 entries stay virtualised and accept a drop)                                                                                                                  |
| [`test_os_file_drop_xdnd.py`](../tests/system/tests/test_os_file_drop_xdnd.py)       | real XDND drops onto the terminal and the file browser (MT-NIN-01/05 natively, the X11 half of MT-NIN-04), MT-NIN-02 (a real drop over the far one of two split panes lands only there, at devicePixelRatio 2 in the display-grades job), MT-NIN-06 (a row dragged out lands in the other app's folder; dragged back over termiHub it neither highlights nor inserts), MT-FB-31 (a file, a file+folder selection and an SFTP folder with its tree drag out) |
| [`test_os_input_native_drag.py`](../tests/system/tests/test_os_input_native_drag.py) | the same native grades on macOS and Windows: real drops onto the terminal and the file browser (MT-NIN-01/05), MT-NIN-02 (a real drop released over the right, then the left, of two split panes lands only there; the devicePixelRatio is printed, #6269), MT-NIN-06, MT-FB-31 for local rows (a file and a file+folder selection); the SFTP drag-out needs the Docker fixtures and stays on Linux                                                         |
| [`test_vnc_file_transfer.py`](../tests/system/tests/test_vnc_file_transfer.py)       | MT-RD-10 (two files and a folder dropped on a tunnelled VNC session: the overlay names the folder and SSH host, the tree uploads, a second drop keeps both); MT-RD-11/12 (a direct VNC connection's linked SSH file route: picker preselect and host warning, upload, no route after delete, password asked only on action and saved)                                                                                                                       |

MT-NIN-02 (a drop hits the pane under the cursor on a scaled display) runs in
the `display-grades` job's Linux step at `GDK_SCALE=2`, so devicePixelRatio is 2
(issue #4997): the synthetic hit-testing grade plus two real XDND drops, one
released over the far one of two split panes. The step sets
`TERMIHUB_EXPECT_DEVICE_PIXEL_RATIO=2`, which fails it if the scale did not
take, and keeps the XDND partner windows unscaled. Tauri's drop `position` is
device pixels only on Windows; on Linux (GTK) and macOS (AppKit) it is already
CSS pixels. So `useOsFileDrop` divides by `devicePixelRatio` on Windows alone
(`dropPositionToCss`, unit-tested per platform), and the synthetic drops emit
the same per-platform units.

On macOS and Windows the same split-pane drop runs natively in the OS-input
step (`test_os_input_native_drag.py`, #6269): an AppKit / OLE partner drags a
file onto the right pane and then the left, so the AppKit-points and
Win32-device-pixel paths through `dropPositionToCss` are graded end to end. The
hosted runners' displays are unscaled, so there it is the unscaled case; the
Retina case is the `GDK_SCALE=2` Linux grade plus this one, and a lane that
sets `TERMIHUB_EXPECT_DEVICE_PIXEL_RATIO` fails it if the scale did not take.

Still guided: MT-NIN-03 (two displays with
different scale factors) and MT-NIN-04 under Wayland (XTEST cannot drive a
Wayland drag), which also covers dragging a row out under Wayland. Docker and
agent drag-outs stage through the backend (unit-tested) and then use the same
native drag as the local and SFTP cases.

### Live WSL distro lane (Windows, #4008)

The WSL backend's pure logic is unit-tested on every platform, but the regular
Windows test leg has no distribution installed, so every live WSL test there
self-skips. [`wsl_live_tests.rs`](../core/src/backends/wsl_live_tests.rs) drives
the **real** `wsl.exe`, ConPTY session and `\\wsl$` share instead:

| Test                                                                          | Proves                                                                                                           |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `live_wsl_list_dir_reports_symlinks_and_targets`                              | file, directory and dangling links are flagged over the UNC share, with their targets (#1523)                    |
| `live_wsl_init_script_is_created_0600_with_exact_content_and_never_clobbered` | the distro-side init script is mode `0600` with the exact content, and a second create is refused (#2837)        |
| `live_wsl_session_sources_init_script_silently_self_cleans_and_tracks_cwd`    | a real session shows only the `source` line, installs the hook, deletes the script and emits OSC 7 on `cd`       |
| `queued_copy::live_wsl_queued_folder_copy_round_trips_windows_and_wsl`        | a folder with a queued (above-threshold) file copies Windows → `//wsl$/<distro>/…` → Windows, byte-exact (#3567) |

Without a distribution the tests print `SKIPPED:`; with
**`TERMIHUB_REQUIRE_WSL=1`** a missing one is a hard failure (the WSL twin of
`TERMIHUB_REQUIRE_DOCKER`). `TERMIHUB_WSL_DISTRO` pins the distribution,
otherwise the first installed one is used. Run them on a Windows machine with
WSL:

```bash
cargo test -p termihub-core --no-default-features --features "wsl,local-transfer" \
  --lib backends::wsl::live_tests:: -- --test-threads=1
```

The [`wsl-live.yml`](../.github/workflows/wsl-live.yml) lane installs WSL 2 +
Debian 12 on `windows-latest` with
[`Vampire/setup-wsl`](https://github.com/Vampire/setup-wsl), wrapped by
`.github/actions/setup-wsl-debian`. That action downloads the Debian file with
`scripts/internal/fetch-wsl-distro.sh` (resumable, retried, SHA-256 pinned,
cached) and tries the install twice. If the runner cannot provide WSL, the run
shows a `WSL environment failure` annotation instead of a test failure (#5317).
The lane runs the tests under `TERMIHUB_REQUIRE_WSL=1` — nightly, on manual dispatch, and
post-merge on `develop` pushes that touch the WSL backend, the shell-integration commands or
the local transfer executor. It never runs on a PR (#5461): installing WSL plus a
Windows build of the core crate costs several minutes.

Its second job, `wsl-spawn-grades` (#4962), drives the desktop app through the
Python harness against **two** distributions: it imports Alpine's minirootfs
(pinned by SHA-256) next to Debian and runs
`tests/system/tests/test_external_spawn.py::TestWslSpawnGrades`. MT-SHI-01:
`termiHub spawn --pick` lists every distribution and the picked non-default one
opens at the `/mnt/` form of the location. MT-SHI-03: `spawn --kind wsl` opens
the default distribution (the first `wsl.exe --list` reports) at `/mnt/c/…`,
and `--connection <id>` of a saved WSL connection opens that connection's
distribution. Each tab's distribution is read from the `ID=` in its
`/etc/os-release`. Under `TERMIHUB_REQUIRE_WSL=1` fewer than two distributions
fails the grades; elsewhere they skip (the bulk lanes budget the two skips). To
run them on a Windows machine with two distributions:

```bash
./tests/system/pytest.sh -m integration -k TestWslSpawnGrades -v
```

### In-app update rehearsal (#6275)

[`update-rehearsal.yml`](../.github/workflows/update-rehearsal.yml) proves the in-place update
path end to end without a release and without the real updater key. It runs after `develop`
pushes that touch the updater path and weekly as a scheduled lane (Saturdays, dispatched by
`scheduled-dispatch.yml`; the heartbeat fails when it has no green `develop` run for 8
days, see #7308); never per PR.

| Step | What runs                                                                                                                                                                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Key  | `update-rehearsal.sh keygen`: a **throw-away** minisign key in the runner's temp dir, with the pinned release signer. No secret is read.                                                                                                                                                                                 |
| N    | `update-rehearsal.sh build`: the test app (test bridge on) at `0.0.1`, with a `--config` fragment from `update-rehearsal.mjs config`: the throw-away public key and `http://127.0.0.1:<port>/latest.json`. Linux: an AppImage. macOS: a `.app`, ad hoc signed (`codesign -s -`). Windows: an MSI.                        |
| N+1  | The same build at `0.0.2`.                                                                                                                                                                                                                                                                                               |
| Feed | `update-rehearsal.sh stage`: on macOS packs N+1 as the `.app.tar.gz` the updater unpacks, signs N+1 through `updater-signing.sh`, writes `latest.json` with `updater-manifest.mjs` (one-target `--platforms` file), writes a tampered manifest the checker must refuse, deletes the key, installs N in a scratch folder. |
| UI   | `tests/system/tests/test_update_rehearsal.py` (`--update-rehearsal`): a tampered manifest is refused with nothing installed, then the signed N+1 installs in place and the app restarts on it with the same profile. On macOS the whole bundle is swapped and stays unquarantined.                                       |

Two jobs: `appimage` (`ubuntu-latest`, Xvfb) and `app` (`macos-latest`, its own desktop). The
macOS bundle is built on the runner and the app downloads N+1 itself, so nothing is quarantined
and Gatekeeper is never asked; the dialog of a real notarised update stays a
[#5760](https://github.com/armaxri/termiHub/issues/5760) observation.

Third job: `msi` (`windows-latest`, its own desktop, steps under Git Bash, #6298). N's MSI is
installed per machine under Program Files (`update-rehearsal-msi.ps1`; `runneradmin` with UAC
off, so the passive `msiexec` the updater starts elevates silently) and N+1's expected
`termihub.exe` comes from an administrative extract. The Windows Installer restarts the app
after the MSI without this process's environment, so the test build carries its `TERMIHUB_*`
variables as percent-encoded `--termihub-env=NAME=VALUE` arguments in `LAUNCHAPPARGS` and reads
them back first thing at startup (`src-tauri/src/utils/installer_identity.rs`). That seam is
compiled into **test-bridge builds only**: a release build never takes its environment from its
arguments and keeps refusing the in-place update to an isolated instance
(`ReleasePageReason::IsolatedInstance`). The harness finds the restarted app by the carried
bridge port on its command line.

```bash
gh workflow run update-rehearsal.yml --ref develop
```

The suite binds to what the app does, not to its wording (#7308): the refusal is the
`update-install-error` notice with `data-kind="signature"` (an `AppUpdateErrorKind`), never a
toast text. The app offers no second download of a version whose signature it refused (#6898),
so the signed install starts after a restart of `N`.

The staging half runs locally and per PR in `check-script-headless.sh` on dummy bundles, for
both the AppImage and the `.app` target. The MSI staging needs the Windows Installer, so it runs
only in the `msi` job.

### Per-PR app-shell smoke (#2065)

To give the merge gate _some_ app-boot coverage without the nightly lane's build
cost, the frontend Vitest job runs a lightweight shell-mount smoke
([`src/App.smoke.test.tsx`](../src/App.smoke.test.tsx)). It mounts the whole
`App` component tree in jsdom against the default store state and asserts every
top-level region (activity bar, terminal view, status bar, sidebar) renders and
the `ErrorBoundary` did not trip. This catches a **broad boot/wiring break** — a
bad import, a removed provider, a hook that throws on mount, a store selector
that crashes on the initial state — on every frontend PR (in the Frontend Tests shards, #5465) and on all three
OSes post-merge (#3325 — see docs/contributing.md → "CI lanes"). It runs in a fraction of a second: a single
React-DOM `createRoot` mount, no app build, no Docker, all Tauri IPC stubbed in
[`src/test/setup.ts`](../src/test/setup.ts). It deliberately asserts only the
coarse shell (fast, non-flaky); backend hydration and deep behavior stay with
the per-component tests and the nightly integration lane. The real per-platform
boot under CSP (#2059,
[`tests/system/tests/test_csp.py`](../tests/system/tests/test_csp.py)) remains a
nightly integration check — the two are complementary, not a substitute.

### Windows Agent CI Coverage

The remote agent (`agent/`) is built and tested on Windows via dedicated CI jobs:

- **Build + test** ([`agent.yml`](../.github/workflows/agent.yml)): the `build-windows` job (post-merge only, on push to `develop`/`main` — #3325) runs on `windows-latest`, builds the agent for `x86_64-pc-windows-msvc` (native MSVC — cross-rs cannot build the MSVC ABI), and runs `cargo test -p termihub-agent -p termihub-core --all-features`. The full workspace test suite (a superset of those tests) also runs on `windows-latest` via the [`code-quality.yml`](../.github/workflows/code-quality.yml) `tests` matrix — on every PR that changes Rust, and post-merge.
- **Release artifact** ([`release.yml`](../.github/workflows/release.yml)): the `agent-binaries-windows` job ships `termihub-agent-windows-x64.exe` and `termihub-agent-windows-arm64.exe` (cross-compiled from the x64 runner) alongside the Linux and macOS agent binaries on every tagged release.
- **No VC++ runtime dependency** (#4175): both jobs build the agent with the Visual C++ runtime linked statically and fail if the `.exe` imports `VCRUNTIME*.dll` / `MSVCP*.dll` ([`verify-no-vcruntime.ps1`](../scripts/internal/verify-no-vcruntime.ps1) `-Exe`).

#### Live-agent-TCP tests run serially on Windows (#2495, #3615)

16 live-agent-TCP tests — 15 in `agent/tests/local_agent_integration.rs` and 1 in `agent/tests/tcp_listener_readiness.rs`, all named `live_agent_tcp_*` — each spawn a real `termihub-agent --listen` process and drive it over TCP. They flaked **only on the Windows CI leg** with a random `Os { code: 10060, kind: TimedOut }`: the shared Windows test legs cold-start many agents at once **and** run them alongside the rest of the suite, oversubscribing the runner's few cores until an agent answers past even a generous deadline. Transport fixes (#2492, #2494) and per-process/aggregate concurrency gates (#2501, #2528) reduced but never eliminated it. The root cause is environmental, so the fix is isolation:

- **The shared Windows legs skip them.** Code Quality's `Run Tests (windows-latest)` and `agent.yml`'s post-merge `build-windows` set `CI_RUST_TESTS_SPLIT_SERIAL=1`, which makes [`ci-rust-tests.sh`](../scripts/internal/ci-rust-tests.sh) `bulk`/`heavy` pass `--skip live_agent_tcp_`.
- **A dedicated, blocking job runs exactly them, serially.** Code Quality's **`Agent Live Tests (Windows, serial)`** job runs `ci-rust-tests.sh serial`, i.e. only the `live_agent_tcp_*` tests with `--test-threads=1` (one agent cold-start at a time, nothing else on the runner) and `TERMIHUB_TEST_TIMING=1`, so a failure names the slow phase (gate wait, cold start or first RPC). It runs post-merge only (#5465): on every push to `develop`/`main` and on `workflow_dispatch`, never on a PR. Its non-blocking predecessor was green on 29 of 29 non-cancelled runs before it was made blocking.
- **It cannot go green by running nothing.** The `serial` phase sums libtest's results and fails if any selected test was ignored or if fewer than `SERIAL_MIN_TESTS` ran — 24 on Linux/macOS, 26 on Windows (see `SERIAL_MIN_TESTS_DEFAULT` in the script for the breakdown). The `live_agent_tcp_` prefix is a naming contract: a new live-agent test must use it (or it runs in the shared parallel leg again), and bump `SERIAL_MIN_TESTS` when you add one.
- **Linux and macOS are unchanged**: the variable is unset there, so these tests run in the normal `bulk` phase.

Reproduce the Windows split locally with `CI_RUST_TESTS_SPLIT_SERIAL=1 scripts/internal/ci-rust-tests.sh list -p termihub-agent -p termihub-core` (proves bulk + heavy + serial partition the suite exactly) and `scripts/internal/ci-rust-tests.sh serial -p termihub-agent`.

> **Platform caveat (ADR-5):** the Python bridge system-test harness runs on all three OSes, but its Docker-backed **infrastructure** fixtures (SSH/telnet/serial containers) run against a Linux Docker daemon, and the smoke test's UI checks use `tauri-driver`, which has no macOS WKWebView driver. Windows **agent** verification is therefore limited to unit/integration tests (the jobs above) plus the guided-manual [`test_real_hardware.py`](../tests/system/tests/test_real_hardware.py) on a real Windows host. There is no automated end-to-end coverage of the Windows agent over a live SSH connection.

## Coverage Goals

Coverage is gated by a **fail-on-decrease ratchet** (see [Coverage ratchet](#coverage-ratchet)):
the frontend, `core`, `agent`, `src-tauri`, `plugin-runner`, `plugin-api` and `rdp-sidecar`
line coverage may not drop below the committed baseline. The guideline levels below are targets to grow toward, not gates:

- **Rust Backend**: aim for high line coverage (guideline ~80%) — ratcheted per crate
- **React Components**: aim for ~70% coverage — ratcheted, plus the vitest floors in `vitest.config.ts`
- **E2E Critical Paths**: cover all main user flows

### Measuring coverage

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
  thresholds once, #5465) counts both `.ts` and `.tsx` — the include glob was
  `src/**/*.ts`, which silently excluded every React component from the
  percentage; it is now `src/**/*.{ts,tsx}`.
- CI runs the unified report in the [`coverage.yml`](../.github/workflows/coverage.yml)
  workflow **nightly on `develop`**, on every push to `main` (release commits) and on
  demand (`gh workflow run coverage.yml --ref <ref>`), and uploads the merged lcov +
  summary as an artifact. It is not per PR (#3325) and, since #4119, not per merge to
  `develop` either: GitHub fires a `schedule` only on the default branch (`main`), so
  [`scheduled-dispatch.yml`](../.github/workflows/scheduled-dispatch.yml) dispatches it
  on `develop` at 07:23 UTC once that file is on `main`, and until then a `develop` push
  dispatches it when its newest `develop` run is older than 28 h (#4277). The job is
  **blocking**: a ratchet failure reds the nightly `develop` (or `main`) run, which
  covers every merge since the previous night — bisect the day's merges, not just the
  newest PR.
- The nightly integration lanes contribute too — see
  [Integration coverage](#integration-coverage-nightly-fixtures-lane) and
  [Harness coverage](#harness-coverage-nightly-bridge-harness-lane) below.
- `release-check.sh` / `release-check.cmd` run the same script, so a coverage drop (or a
  missing `cargo-llvm-cov`) fails the release gate.

### Coverage ratchet

`scripts/internal/coverage-ratchet.mjs` (called at the end of `coverage.sh`/`.cmd`) grades
the **unit-test** line coverage of these components against
[`scripts/coverage-baseline.json`](../scripts/coverage-baseline.json):

| Component       | Source files                                              |
| --------------- | --------------------------------------------------------- |
| `frontend`      | `src/**` (vitest lcov)                                    |
| `core`          | `core/**`                                                 |
| `agent`         | `agent/**`                                                |
| `src-tauri`     | `src-tauri/**`                                            |
| `plugin-runner` | `plugin-runner/**` (plugin sandbox, IPC, loader; #4341)   |
| `plugin-api`    | `plugin-api/**` (the frozen plugin ABI; #4341)            |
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
  the `Unified Coverage (Windows)` job of the same workflow, `win32` (#5160) — Windows holds
  the most platform-only code (ConPTY, named pipes, Credential Manager, LPAC, WSL), which the
  Linux number never sees. Both jobs run `./scripts/coverage.sh --split`: the workspace Rust
  tests in the Run Tests legs' partition (`scripts/internal/ci-rust-tests.sh` bulk, heavy and
  serial phases under `CI_RUST_TESTS_COVERAGE=1`), so the contention-sensitive and
  live-agent-TCP tests keep their thread caps. The phases run under `cargo llvm-cov nextest`
  with the nextest `ci` profile (#5349, on Linux since #5428), so a hung test fails by name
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

### Integration coverage (nightly fixtures lane)

Paths that only the live-fixture suites reach (`core/tests` against the Docker
fixtures — SSH/SFTP/telnet/FTP/VNC/RDP backends, reconnect, transfer) never run
in the unit suite, so without this they would read as uncovered (TOOL-005, see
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
  [`integration-fixtures.yml`](../.github/workflows/integration-fixtures.yml) run
  the `core/tests` suite under `cargo llvm-cov` and upload
  `integration-coverage/integration.lcov` (14-day retention);
  [`scheduled-dispatch.yml`](../.github/workflows/scheduled-dispatch.yml)
  dispatches it on `develop` daily (#4277), which also makes the nightly run
  `develop`'s copy of the workflow (#4449). The lane's own cron grades `main` only
  (weekly) and is not instrumented. PR-triggered fixture runs stay a plain
  `cargo test`, so PR runtime is unchanged.
  [`release-candidate.yml`](../.github/workflows/release-candidate.yml) calls
  this lane with `measure_coverage: true` for the
  [release coverage summary](#release-coverage-summary-advisory). That artifact
  sits on the candidate run, which the nightly merge step never reads.
- **Activation:** scheduled runs execute the workflow files of the default
  branch (`main`), so `scheduled-dispatch.yml`'s cron fires only once that file
  is on `main`. Until then every `develop` push dispatches this lane when its
  newest instrumented `develop` run is older than 28 h, and the lane heartbeat
  fails when none succeeded within 36 h (see
  [Scheduled lanes](contributing.md#scheduled-lanes-stay-dark-until-they-reach-main)).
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
- <a id="overlay-freshness-gate"></a>**Overlay freshness gate (#5346):** the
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

### Harness coverage (nightly bridge harness lane)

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
  ([`vite-coverage-plugin.mjs`](../scripts/internal/vite-coverage-plugin.mjs),
  `istanbul-lib-instrument`). It instruments `src/**` (the files vitest measures)
  before esbuild strips the types, so the recorded locations are already
  TypeScript source lines and no source-map remapping is needed. With the flag
  unset the plugin list is empty and the instrumenter is never loaded: the dev
  and release bundles are byte-identical to a build without the plugin. The
  backend is built under `cargo llvm-cov show-env`, which instruments only the
  workspace crates.
- **Collection:** with `TERMIHUB_HARNESS_COVERAGE_DIR` set,
  [`termihub_harness/coverage.py`](../tests/system/termihub_harness/coverage.py)
  runs just before every app shutdown (suite teardown, `app.restart()`, or a
  bridge closing first). It reads each window's `window.__coverage__` through
  the bridge's `readCoverage` verb (in 4 MiB chunks) into
  `frontend/<suite>-<window>-<pid>-<id>.json`. When `LLVM_PROFILE_FILE` is set it
  then asks the app to quit normally (`exitApp` → the test-bridge-only
  `test_exit_app` command → `AppHandle::exit(0)`), because a killed process never
  writes its `.profraw`. The harness waits up to 20 s and then kills it as
  before. Without the variable, nothing changes.
- **Report:** `harness-coverage.sh report` converts the dumps to lcov
  ([`istanbul-to-lcov.mjs`](../scripts/internal/istanbul-to-lcov.mjs):
  repo-relative `src/**` paths, the same shape as vitest's lcov), exports the
  backend profiles with `cargo llvm-cov report`, and writes `harness.lcov` plus
  `harness-coverage.json`, which records the commit that was measured. Every
  dump holds the whole frontend's location maps, so the converter folds them in
  one at a time and never holds more than one parsed dump (#6712). When the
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

### Release coverage summary (advisory)

A release run shows the unified coverage and the integration coverage gap for the
**exact release commit** (#3658). Both come from runs keyed to that commit, so no
file is stale and nothing is re-run:

- **Unit:** `coverage-unified/unit.lcov` from the `coverage-unified` artifact of
  the newest [`coverage.yml`](../.github/workflows/coverage.yml) push (or
  dispatch) run on the commit.
- **Integration:** `integration.lcov` from the `integration-coverage` artifact of
  the instrumented fixtures lane that
  [`release-candidate.yml`](../.github/workflows/release-candidate.yml) runs.
- **Bridge harness: nightly only.** The release gate runs the harness lane
  uninstrumented (#3657), so no `harness-coverage-<sha>` artifact normally
  exists for the release commit, and the summary notes "harness coverage: nightly
  only". The harness lane's coverage appears in the Coverage workflow on
  `develop`/`main` instead. If an artifact does exist for the sha, it is merged
  after the fixtures lane with its own gap section.

[`scripts/internal/release-coverage-summary.mjs`](../scripts/internal/release-coverage-summary.mjs)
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

## Testing Best Practices

### 1. Test Pyramid

```text
        /\
       /  \     Few E2E tests (slow, expensive)
      /____\
     /      \   More integration tests
    /________\
   /          \ Many unit tests (fast, cheap)
  /____________\
```

**Ratio**: ~70% Unit, ~20% Integration, ~10% E2E

### 2. Test Naming

```javascript
// Good
it("should create local bash terminal when user clicks new connection");

// Bad
it("test1");
```

### 3. AAA Pattern (Arrange, Act, Assert)

```javascript
it("should send terminal input to backend", async () => {
  // Arrange
  const terminal = render(<Terminal sessionId="123" />);
  const input = "echo test";

  // Act
  await userEvent.type(terminal, input);

  // Assert
  expect(mockBackend.sendInput).toHaveBeenCalledWith(input);
});
```

### 4. Isolate Tests

- Each test should be independent
- Clean up after tests (close connections, clear state)
- Use beforeEach/afterEach hooks

### 5. Mock External Dependencies

```typescript
// Mock Tauri APIs
vi.mock("@tauri-apps/api/tauri", () => ({
  invoke: vi.fn(),
}));

// Mock file system
vi.mock("@tauri-apps/api/fs", () => ({
  readTextFile: vi.fn().mockResolvedValue("mock content"),
}));
```

#### A typed fake backend instead of string-matched `invoke` mocks (#6151)

Do not mock `invoke` with `if (cmd === "local_stat")` branches: a renamed or
retyped command keeps such a test green. Use `fakeBackend()` from
`src/test/fakeBackend.ts`. Its handlers are keyed by the generated `Commands`
map (`src/types/commands.generated.ts`): each one receives the arguments the
frontend sends and must return the result type it reads.

```typescript
const backend = fakeBackend({
  local_stat: ({ path }) => fileEntry(path),
  local_read_file: () => "contents",
});
// …
expect(backend.callsTo("local_read_file")).toEqual([{ path: "/a.txt" }]);
```

A command without a handler rejects and fails the test when it finishes, so a
test lists every command its code reaches; put what a component asks on mount in
one shared object and spread it (`CONNECTION_EDITOR_MOUNT` in
`src/test/connectionEditorBackend.ts`, `FILE_BROWSER_MOUNT` in
`src/test/fileBrowserBackend.ts`). `backend.handle({ … })` adds or replaces
handlers mid-test, and `backend.clearCalls()` forgets the calls so far.

The map is generated from every production `invoke` call by
`node scripts/internal/gen-command-types.mjs`. Run it after adding, renaming or
retyping an `invoke`; `scripts/check.sh`, the Code Quality job and
`gen-command-types.test.mjs` fail while it is stale.

#### IPC wire-contract fixtures (MOCK-005)

A hand-typed `invoke` response only proves the frontend handles what the test
author _thinks_ the backend sends. For the main IPC wrappers, use the golden
JSON in `src/test/fixtures/wire/` instead. The `ipc_wire_fixtures` Rust test
(`src-tauri/src/ipc_wire_fixtures.rs`) serializes the real DTOs into those
files. `src/services/wireContract.test.ts` feeds them to the wrappers and pins
the output: null vs absent keys, enum strings, numbers and flattened maps.

After a serde change to one of those DTOs, regenerate the fixtures and commit
them:

```bash
cargo test -p termihub --lib ipc_wire_fixtures
```

The `code-quality` CI job fails if the fixtures are stale. A regenerated
fixture that changes the wire shape then fails the frontend suite until the
frontend handles the new shape.

The same test writes `tests/visual/harness/builtinConnectionTypes.json`, the
built-in connection types the visual harness's connection editor captures
render (#6663). It comes from the desktop registry, so a backend schema change
regenerates it and the same CI gate fails until it is committed. The local
shell list and the WSL distributions (WSL registers only on Windows) use fixed
inputs, so every platform generates the same file.

### 6. Component-test timeout (Windows CI flake, #1025)

The global Vitest `testTimeout` is raised to **15000ms** in `vitest.config.ts`
(the default is 5000ms). The React-DOM `createRoot` component tests are otherwise
instant — immediately-resolving mocks, no real timers — but the `windows-latest`
CI runner has been observed spending 240s+ on environment setup alone, starving
those tests enough to trip the 5s default (originally seen in
`HttpMonitorPanel.race.test.tsx`). The larger budget absorbs that runner jitter
without masking genuine hangs. If a test legitimately needs to run longer, prefer
a per-`it` override (`it("…", async () => { … }, 30000)`) over lowering the global.

### 7. Time and timers: the clock seam and fake timers (#6150)

Frontend code reads the time and schedules timers through one seam,
`clock` from `src/utils/clock.ts`: `clock.now()` instead of `Date.now()`,
`clock.monotonic()` instead of `performance.now()`, and
`clock.setTimeout` / `clock.setInterval` (with the matching `clear*`) instead
of the raw timers. The default clock looks the globals up at call time, so
`vi.useFakeTimers()`, `vi.setSystemTime()` and `vi.spyOn(Date, "now")` keep
working. A test that needs a scripted clock installs one with
`installClock({ now: () => 1_000 })` and calls the returned restore function
in `afterEach`.

Tests do not wait on the wall clock. Instead of
`await new Promise((r) => setTimeout(r, 50))`, turn on `vi.useFakeTimers()` in
`beforeEach` (and `vi.useRealTimers()` in `afterEach`) and advance virtual time
with `await vi.advanceTimersByTimeAsync(ms)`; `vi.waitFor` advances fake timers
while it polls. To let pending promises settle without any timer, use
`flushAsync()` / `flushMacrotask()` from `src/test/flushAsync.ts`.

ESLint enforces both: it rejects the raw clock and timers in production code
and the `new Promise(… setTimeout …)` sleep in tests. Files that still do
either are grandfathered in `scripts/internal/clock-baseline.json`. The list
only shrinks: `src/test/clockLint.test.ts` fails when a listed file no longer
needs its entry, so delete the entry in the same change that migrates the file.

## Test Scripts for package.json

```json
{
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "test:ui": "vitest --ui",
    "test:coverage": "vitest run --coverage",
    "test:visual": "playwright test -c tests/visual/playwright.config.ts"
  }
}
```

System / E2E tests are not a `package.json` script — they run through the Python
bridge harness via `./scripts/test-system-py.sh` (see
[tests/system/README.md](../tests/system/README.md)).

## Debugging Tests

### System-harness debugging

Run the Python harness with `--debug` to keep the app window visible and stream
bridge traffic, and pass pytest flags through for a single test:

```bash
./scripts/test-system-py.sh --debug -k terminal_creation -x -s
```

### Vitest UI

```bash
pnpm test:ui
```

Opens interactive test runner in browser with:

- Live test results
- Component inspection
- Coverage visualization

### VS Code Integration

Install the recommended VS Code extensions (already configured in `.vscode/extensions.json`):

- **Vitest**: Run and debug tests from the editor with inline results
- **Test Explorer UI**: Visual test tree in the sidebar

## Performance Testing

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

For detailed profiling instructions, baseline metrics, and memory leak detection, see the [Performance Profiling section in Contributing](contributing.md#performance-profiling).

### Plugin sandbox hardening (nightly)

The out-of-process plugin host (plugin OS-sandbox phase 8, #4190) has its own
nightly lane, [`plugin-sandbox-nightly.yml`](../.github/workflows/plugin-sandbox-nightly.yml)
(develop daily, dispatched by [`scheduled-dispatch.yml`](../.github/workflows/scheduled-dispatch.yml)
so it runs develop's copy of the workflow (#4847); main weekly on its own cron):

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
  runner, #4260), helper cold start ≤ 150 ms p95 and idle RSS ≤ 15 MiB.
  "Latency added" is measured against a test-only in-process baseline: the test
  opens the same plugin with the runner's own loader and calls it directly
  (termiHub itself has no in-process path since ADR-19). The relative throughput
  ("% of in-process") is reported only, because the in-process echo is a memory
  copy. Run locally:

  ```bash
  cargo test -p termihub-core --features plugin --release \
    --test plugin_runner_perf -- --ignored --nocapture
  ```

## Accessibility Testing

```javascript
import { axe, toHaveNoViolations } from "jest-axe";
expect.extend(toHaveNoViolations);

it("should have no accessibility violations", async () => {
  const { container } = render(<Terminal />);
  const results = await axe(container);
  expect(results).toHaveNoViolations();
});
```

## Comprehensive System Tests

termiHub includes a comprehensive test infrastructure with a Docker container fleet (SSH variants, jump-host, telnet, serial, SFTP stress, network fault injection, and more) and Rust integration tests that exercise the app's backends directly. See the [concept document](concepts/implemented/comprehensive-test-infrastructure.html) for the full design.

### Quick Start

```bash
# Start all containers (Docker or Podman — auto-detected)
docker compose -f tests/docker/docker-compose.yml up -d
# Or with Podman:
podman compose -f tests/docker/docker-compose.yml up -d

# Run all Rust integration tests
cargo test -p termihub-core --all-features -- --nocapture

# Run a specific test suite
cargo test -p termihub-core --all-features --test ssh_auth -- --nocapture

# Include fault injection tests (requires fault profile)
docker compose -f tests/docker/docker-compose.yml --profile fault up -d
cargo test -p termihub-core --all-features --test network_resilience -- --nocapture --test-threads=1

# Include SFTP stress tests (requires stress profile)
docker compose -f tests/docker/docker-compose.yml --profile stress up -d
cargo test -p termihub-core --all-features --test sftp_stress -- --nocapture

# Include the VNC servers (requires vnc profile) + drive the vnc backend.
# The vnc profile brings up the plain VncAuth server (vnc-server) and the
# VeNCrypt X509Vnc / X509Plain TLS servers (vnc-vencrypt-server,
# vnc-vencrypt-plain-server), all of which the full suite needs.
docker compose -f tests/docker/docker-compose.yml --profile vnc up -d
cargo test -p termihub-core --features vnc --test vnc -- --nocapture

# Include the RDP servers (requires rdp profile) + drive the rdp backend through
# the real sidecar, which must be built first (workspace-excluded crate).
./scripts/build-rdp-sidecar.sh
docker compose -f tests/docker/docker-compose.yml --profile rdp up -d --wait rdp-server
cargo test -p termihub-core --features rdp-sidecar --test rdp -- --test-threads=1

# Include the FTP/FTPS server (requires ftp profile) + backend-independent smoke
docker compose -f tests/docker/docker-compose.yml --profile ftp up -d --wait ftp-server
bash tests/docker/ftp-server/smoke-test.sh   # lists /pub over plain/explicit/implicit FTPS

# Multi-hop traceroute chain (requires traceroute profile, Linux host, #4964).
# router1 proxies ARP for <net A>.200, so `traceroute -n <net A>.200` from the
# host shows router1, router2, then the target, with no host route or root.
# The harness exports this checkout's subnets (TERMIHUB_TEST_TRACE_NET_A/B/C).
docker compose -f tests/docker/docker-compose.yml --profile traceroute up -d --build

# Stop all containers
docker compose -f tests/docker/docker-compose.yml --profile all down
```

The Traceroute tool needs no privilege on Linux: without `CAP_NET_RAW` the core
falls back to `IP_RECVERR` on its UDP probe socket (the `tracepath` method), so
the integration lane grades MT-NET-16 as a normal user. The chain's three /24
networks live in `10.231.0.0/16`, three per checkout (`dev_local.traceroute_networks()`
and `scripts/internal/dev-local-env.sh`), so parallel checkouts never overlap. Off
Linux the suite skips: Docker Desktop and Podman machines keep the bridge inside
a VM, so the host cannot route to it.

> **Podman users:** The test system scripts auto-detect Podman when Docker is not available.
> You can also force a specific runtime: `CONTAINER_CMD=podman ./scripts/test-system-linux.sh`

### Test Suites

| Suite                   | File                                                | Docker Containers                                                                                                                                         | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSH Auth                | `core/tests/ssh_auth.rs`                            | ssh-password:2201, ssh-keys:2203                                                                                                                          | Password, 6 key types, 5 passphrase keys, wrong credentials, wrong passphrase                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| SSH Two-Factor          | `core/tests/ssh_mfa.rs`                             | ssh-mfa:2216                                                                                                                                              | Real OpenSSH partial success (`AuthenticationMethods password,keyboard-interactive publickey,keyboard-interactive`, fixed OTP `424242`, #3384): password or key accepted as the first factor, then only the OTP is prompted; a correct code logs in, a wrong one is the typed `SecondFactorFailed` (proving the `KiMode::SecondFactor` path the in-process russh server cannot reach), a wrong password is `AuthFailed` with no prompt. Port via `TERMIHUB_TEST_SSH_MFA_PORT` (2216) — see [Parallel test isolation](#parallel-test-isolation)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| SSH Compat              | `core/tests/ssh_compat.rs`                          | ssh-legacy:2202                                                                                                                                           | Legacy OpenSSH 7.x compatibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| SSH Advanced            | `core/tests/ssh_advanced.rs`                        | bastion:2204, restricted:2205, tunnel:2207                                                                                                                | Jump host, restricted shell, TCP tunneling. SSH-JUMP-07 (#3688) stops and restarts the bastion under two live sessions and asserts both reconnect through one new shared gateway session (pool refcount + the bastion's own sshd process table); a drop guard restores the bastion if an assertion fails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| SSH Banner              | `core/tests/ssh_banner.rs`                          | ssh-banner:2206, ssh-password:2201                                                                                                                        | Pre-auth banner text, no-banner on standard server, banner on failed auth                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| SSH Agent Forwarding    | `core/tests/ssh_agent_forward.rs`                   | bastion:2204 (+ the internal jump target)                                                                                                                 | ssh-agent forwarding (#1699) through termiHub's connector: a private `ssh-agent`'s key is listed by `ssh-add -l` on the bastion and on the ProxyJump target; no local agent connects cleanly; forwarding off exposes nothing. Unix only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Agent ssh-agent Relay   | `agent/tests/agent_forward_integration.rs`          | bastion:2204                                                                                                                                              | The real `termihub-agent` over `--stdio` (#1719) and `--listen` TCP (#1727) relays the test desktop's ssh-agent (`agent.forward.*`) to an SSH session; `ssh-add -l` on the bastion lists its key; no desktop agent is a clean no-op. Unix only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Agent Files-Only SSH    | `agent/tests/ssh_files_only_integration.rs`         | ssh-sftp-only:2215                                                                                                                                        | The real `termihub-agent` over `--stdio` opens an SSH session to a host that refuses the shell (`ForceCommand internal-sftp`, #4081): the session daemon keeps it up files-only, the test desktop hears `connection.filesOnly` on create and again on attach, and `connection.files.list` works on the session id. Unix only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Agent-Hosted Tunnels    | `agent/tests/tunnel_integration.rs`                 | ssh-tunnel-target:2207                                                                                                                                    | The agent's tunnel registry runs local (`-L`), remote (`-R`) and dynamic (`-D`, SOCKS5) forwards over a real SSH session and relays traffic through each (#2185, #2198); the `-R` journey also grades its stats, that `stop` closes the server-side listener, and that a server-side disconnect fires the death signal (#5169). Own test binary so its trust-all host-key verifier cannot race the agent's unattended-connect unit tests (#4288)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Remote Forward          | `core/tests/tunnel_remote_forward.rs`               | ssh-tunnel-target:2207                                                                                                                                    | The shared `-R` engine (`RemoteForwarder`, #5169): bytes sent into the server-side listener (driven by a second session's `direct-tcpip` open of the server's own loopback port) reach a local echo target and back, and `get_stats` counts them; `stop` and drop end the forward loop and close the server-side listener (`cancel-tcpip-forward`); the death signal fires when the server ends the connection                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Telnet                  | `core/tests/telnet.rs`                              | telnet:2301                                                                                                                                               | Connect, output subscribe, login flow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| VNC                     | `core/tests/vnc.rs`                                 | vnc-server:2501, vnc-vencrypt-server:2502, vnc-vencrypt-plain-server:2503 (profile `vnc`)                                                                 | Live RFB path of the `vnc` graphical backend against real servers serving a static four-quadrant pattern. **Plain VncAuth** (vnc-server, x11vnc, #1681/#1713): connect + VncAuth, decode a real framebuffer end to end (asserts each quadrant's colour), input/clipboard round-trip over the wire, wrong-password rejection, and the same pattern decoded at **16-bit color** over Tight/ZRLE and Raw and at lossy **Tight quality** levels (VNC-08, #3464), and a **dynamic resolution** session whose `SetDesktopSize` x11vnc refuses as prohibited — reported by `resize`, session kept (VNC-10, #3463), and a **requested full frame** that repaints the static desktop for a subscriber that missed the first one (VNC-17, #4017). **VeNCrypt X509 over TLS** (vnc-vencrypt-server, TigerVNC Xvnc, #1714/#1770): connect + decode with `tlsVerify=insecure` (accept self-signed) and `tlsVerify=ca` (trust the fixture CA), exercising the vendored `vnc-rs` fork's VeNCrypt X509Vnc negotiate → TLS handshake → VNC-password → decode path against a real server. The same fixture covers **remote resolution** over RFB ExtendedDesktopSize (VNC-09, #3463): a fixed 800x600 session is resized right after the handshake and a dynamic one follows `resize`, then the fixture is restored to 1024x768 (VNC-06/07/09/11 are serialized because they share that desktop). **Multi-monitor** (#3696): Xvnc accepts a two-screen `SetDesktopSize` and reports both screens (VNC-11); x11vnc keeps its single screen and the session degrades to it (VNC-12). **Extended Clipboard** (#3472): the Xvnc fixture owns a non-Latin-1 selection that must arrive intact as UTF-8 (VNC-13). **Certificate trust** (#4004): the default `tlsVerify=system` refuses the fixture's self-signed leaf in the TLS handshake (VNC-14). **VeNCrypt X509Plain** (vnc-vencrypt-plain-server, the same image with `-SecurityTypes VeNCrypt,X509Plain`, #4004): TLS then a username/password stage (`testuser`/`testpass`, checked by Xvnc through PAM) connects and decodes (VNC-15); a wrong password is rejected (VNC-16). **Tight JPEG pass-through** (`core/tests/vnc_jpeg.rs`, vnc-jpeg-server:2504, TigerVNC Xvnc + VncAuth serving a smooth gradient and looping a server-side copy of it, #4821): JPEG rects arrive carrying their compressed source, the decoded gradient matches within a JPEG tolerance, and the CopyRect over it resolves bit-exactly to the decoded pixels (VNC-18). Requires the `vnc` compose profile; ports via `TERMIHUB_TEST_VNC_PORT` (default 2501) / `TERMIHUB_TEST_VNC_VENCRYPT_PORT` (default 2502) / `TERMIHUB_TEST_VNC_VENCRYPT_PLAIN_PORT` (default 2503) / `TERMIHUB_TEST_VNC_JPEG_PORT` (default 2504) — see [Parallel test isolation](#parallel-test-isolation)                                                                                                                                                                                                                                                                                                                         |
| RDP                     | `core/tests/rdp.rs`                                 | rdp-server:2601 (xrdp), :2602 (NLA), :2603 (xrdp, slow-path input) (profile `rdp`)                                                                        | Live path of the `rdp` graphical backend **through the real `termihub-rdp-helper` sidecar** (#3609): TLS logon with the Client Info credentials and the first decoded frame at the requested dynamic size (RDP-01), a fixed 1024x768 resolution honoured by the server (RDP-02), a dynamic resize over Display Control that xrdp applies with a Deactivation-Reactivation Sequence and a 6-byte Deactivate All PDU, run twice with the session surviving both reactivations (RDP-03, #3611), a wrong password ending the session without a desktop and the sidecar exiting on its own (xrdp, RDP-04) or being reported as the typed `AuthFailed` after a CredSSP rejection (NLA, RDP-04b, #3612), a clipboard text round trip over CLIPRDR (RDP-05), the untrusted-certificate prompt + accept (RDP-06), an NLA logon (RDP-08), a **two-monitor layout** sent as `TS_UD_CS_MONITOR` at connect (combined 2048x768 desktop; `xrandr` inside the container confirms two monitors) and re-laid to three monitors over Display Control (RDP-09, #3696), **audio output redirection** (rdpsnd, #1764/#4004): opted in, the session still logs on with no usable audio device and xrdp's chansrv logs the client's advertised formats (RDP-10, which then ends the shared session because xrdp 0.10's chansrv exits on a later non-audio disconnect); by default no formats are advertised (RDP-11, with a chansrv-liveness control), **input** — a pointer move, a left click and the `a` key arrive at the session's X server, read back from the fixture's `xev -root` probe and `xdotool` (RDP-12, #4004), **clipboard images** over CF_DIB both ways, checked pixel by pixel on the server's `image/bmp` selection and the client's RGBA (RDP-13), **clipboard files**: a server copy of three files is surfaced as a sanitized list and each file fetched over CLIPRDR file streams on paste, nothing is surfaced by default or when the session's chansrv has dropped file streams, and the session survives (RDP-14), **drive redirection** (RDPDR, #1757/#4086) through chansrv's FUSE mount under `~testuser/thinclient_drives`: list/read/write/rename/mkdir/delete from the server land in the shared folder, symlinks out of the share are refused, and no drive is announced by default (RDP-15), **clipboard file serve** (#1778/#4086): the shared folder is offered once the CLIPRDR handshake completes, a server paste lists it under `thinclient_drives/.clipboard` and reads each file over CLIPRDR file streams, and view-only / default sessions offer nothing (RDP-16), and after every session a **PID check** that no sidecar child of the test process is left running — also when the backend is dropped without a disconnect (RDP-07). Frames are asserted pixel-wise against each server's solid desktop colour. Requires the `rdp` compose profile and a built sidecar (`./scripts/build-rdp-sidecar.sh`, or `TERMIHUB_RDP_HELPER`); ports via `TERMIHUB_TEST_RDP_PORT` (default 2601) / `TERMIHUB_TEST_RDP_NLA_PORT` (default 2602) — see [Parallel test isolation](#parallel-test-isolation) |
| SFTP Stress             | `core/tests/sftp_stress.rs`                         | sftp-stress:2210                                                                                                                                          | Large files, deep trees, symlinks, special filenames, permissions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| SFTP Op Errors          | `core/tests/sftp_ops_errors.rs`                     | ssh-keys:2203                                                                                                                                             | Refused chmod/chown on root-owned `/etc/passwd` and symlink into a read-only folder are `PermissionDenied`, a missing file is `NotFound`, a created symlink points at its target (OpenSSH argument order), and a copy onto itself or of a folder into itself is refused without touching the file (#5320)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Network Resilience      | `core/tests/network_resilience.rs`                  | network-fault:2209                                                                                                                                        | Latency, packet loss, throttle, disconnect, jitter, corruption                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Monitoring              | `core/tests/monitoring.rs`                          | ssh-password:2201                                                                                                                                         | CPU, memory, disk stats, stats under load                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Monitoring Fault        | `core/tests/monitoring_fault.rs`                    | network-fault:2209                                                                                                                                        | `docker pause` of a live monitored SSH host: Stale → Reconnecting → Live                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Agent Deploy SFTP       | `src-tauri/src/utils/remote_exec.rs`                | ssh-password:2201                                                                                                                                         | Uploads a file over SFTP and reads it back, exercising the agent auto-deploy `block_in_place` path from `spawn_blocking` (#828/#837). In the desktop crate: `cargo test -p termihub --lib agent_deploy`. Pinned to password auth; port is per-checkout offset aware (`TERMIHUB_TEST_SSH_PASSWORD_PORT`, else `2201 + TERMIHUB_TEST_PORT_OFFSET`), so parallel checkouts hit their own container (#2448) — see [Parallel test isolation](#parallel-test-isolation)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Elevated Save SFTP      | `src-tauri/src/files/sftp.rs`                       | ssh-sudo:2212, ssh-nosudo:2213, ssh-sftp-only:2215                                                                                                        | Live `SftpSession::write_file_content_elevated` over real SSH (#1494/#1328): correct password → `Success` (root-owned file rewritten, owner/mode preserved), wrong password → `IncorrectPassword`, no-sudo → `Other`, and the same wrong/right-password and not-in-sudoers outcomes as the German-locale `deuser`/`denosudo` after proving the remote locale is `de_DE.UTF-8` (#4437); every path confirms no `/tmp/termihub-*` temp leaks. Also read-only detection of the root-owned file on both hosts (#1325), the SFTP-only fallback on ssh-sftp-only (#1330) and, in `session/manager/tests/log_secrecy.rs`, that the sudo password never reaches the app log (#1328). In the desktop crate: `cargo test -p termihub --lib files::sftp::tests::`. Ports via `TERMIHUB_TEST_SSH_SUDO_PORT` (2212) / `TERMIHUB_TEST_SSH_NOSUDO_PORT` (2213) / `TERMIHUB_TEST_SSH_SFTP_ONLY_PORT` (2215) — see [Parallel test isolation](#parallel-test-isolation)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Agent Self-Update       | `agent/tests/self_update_integration.rs`            | alpine (one case; self-managed)                                                                                                                           | Live-agent self-update auto-apply-on-idle (#1401/#1534): a real `--allow-self-update` child agent polls a `wiremock` GitHub mock, driving poll -> download -> SHA-256-verify -> binary-swap -> re-exec. Asserts the deferred apply re-execs and returns, the `coordinated` gate stages without applying, an active session (shell + real Docker) is never cut, and a failed apply keeps `pending_update`. Unix-only; the Docker case (`active_docker_session_is_never_interrupted`) is `#[ignore]`d and runs in the nightly `agent-docker-integration` lane (TIN-008), self-skipping only as a safety net.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Deferred Update Hook    | `agent/tests/deferred_update_hook_integration.rs`   | none                                                                                                                                                      | The env-gated pending-update hook (#1546) against a real child `--listen` agent: armed, it announces `agent.update_available` on attach (and on every re-attach) and makes `agent.request_deferred_update` take the **deferred/busy** branch with an active session; unarmed, it stages nothing, announces nothing, and rejects the apply. Also pins that the hook can never swap the agent binary (by inode on Unix; on Windows, that the last-disconnect apply fails closed and keeps the record). No Docker and no network. The live cases are `live_agent_tcp_`-prefixed, so Windows runs them in the serial live-agent job (#5218). See [Agent deferred-update E2E hook (#1546)](#agent-deferred-update-e2e-hook-1546)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Docker Deferred Update  | `agent/tests/docker_deferred_update_integration.rs` | alpine (self-managed)                                                                                                                                     | The deferred-update apply-on-last-disconnect cycle (#1519) driven through the `agent.request_deferred_update` RPC against a real **Docker** container session: staging a real newer binary while the session is busy **defers** (`applied: false`) and leaves the binary untouched; closing the last session performs a genuine **binary swap + re-exec** and the agent returns on the same port; the successful apply leaves no `pending_update` (#1551). The missing intersection of the self-update (idle-poll swap) and hook (never-swap) suites. Unix-only; `#[ignore]`d and run in the nightly `agent-docker-integration` lane (TIN-008), self-skipping only as a safety net when Docker is unavailable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| SSH Banner (system)     | `tests/system/tests/test_ssh_banner.py`             | ssh-banner:2206                                                                                                                                           | Pre-auth banner / MOTD display (ported from `ssh-banner.test.js`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| SSH Keys (system)       | `tests/system/tests/test_ssh_keys.py`               | ssh-keys:2203                                                                                                                                             | Key-based auth flows (ported from `ssh-keys.test.js`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| SSH Agent Auth (system) | `tests/system/tests/test_ssh_agent_auth.py`         | ssh-keys:2203 (Linux), throwaway loopback `sshd` (macOS)                                                                                                  | MT-SSH-07 (#4953): `agent` auth connects through a private `ssh-agent -D -a <tmp sock>` holding a 0600 copy of the key; the app gets only that `SSH_AUTH_SOCK`, never the developer's agent. Skipped on Windows (the app only uses the system OpenSSH agent pipe)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| SSH Infra (system)      | `tests/system/tests/test_ssh.py`                    | ssh-password:2201, ssh-keys:2203                                                                                                                          | Password/key auth, password-prompt modal, connection failure, session output, monitoring show/hide (ported from `ssh.test.js`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| SSH Jump Host (system)  | `tests/system/tests/test_ssh_jump_host.py`          | ssh-jumphost-bastion:2204 + ssh-jumphost-target (internal)                                                                                                | MT-SSH-44 through the real UI (#3688): two tabs reach the internal target through one inline bastion hop (`JumpHostUi`), the bastion container is stopped and started (`BastionControl`), both tabs auto-reconnect, and the bastion's process table shows exactly one gateway session carrying both. Skips cleanly without a container runtime                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| VNC UI (system)         | `tests/system/tests/test_vnc.py`                    | vnc-server:2501, vnc-vencrypt-server:2502, vnc-jpeg-server:2504 (profile `vnc`, brought up on demand by the suite); off Linux the scripted server (#7323) | A VNC session through the real UI (TIN-006): the tab opens and mounts its canvas, and the `sampleCanvas` bridge verb checks that each quadrant of the four-quadrant pattern shows the server's colour; the status bar shows `1024×768`. A window resize rescales the canvas locally (Fit, x11vnc keeps its size). A **dynamic-resolution** session in Match Window follows the tab on TigerVNC (#3556). Stopping the container shows the "Session ended" overlay (Auto-Reconnect off) or the reconnecting overlay (on); after a restart the session reconnects and paints the pattern again. Tight JPEG rects are decoded in the webview and a CopyRect over them shows the gradient (#4821). Without a container runtime (the macOS/Windows nightly legs) the scripted VNC server stands in for all but the VeNCrypt suite (#7323)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| RDP UI (system)         | `tests/system/tests/test_rdp.py`                    | rdp-server:2601/2602 (profile `rdp`, brought up on demand by the suite)                                                                                   | An RDP session through the real UI (#4004): an editor-created connection goes active, the canvas paints the session's solid red desktop, the status bar shows `host:port` and the size; a canvas click and a key press reach the X server (the fixture's input probe), CLIPRDR text round-trips through the clipboard panel, the untrusted-certificate prompt is accepted, a dynamic Match Window session follows the window and a fixed 1024×768 16-bit one keeps its size, an outage shows "Session ended" / the reconnecting overlay and the session recovers, and an unreachable host / a wrong NLA password rest on "Could not connect" / "Authentication failed". Needs a built sidecar (the Linux app build recipe builds it); skips without one or without a container runtime                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| RDP sidecar (system)    | `tests/system/tests/test_rdp_sidecar.py`            | none: the scripted `rdp_test_server` (`rdp-sidecar/examples/`) on a loopback port                                                                         | The RDP sidecar on **every OS** (#5175), no container: the connection editor's **Test** through the real sidecar against the sidecar's own scripted RDP server (#5271) — an accepted untrusted certificate logs on (the server sees the form's user), a rejected one sends no credentials, an unreachable port fails without a review (#4320, #4510); a **live tab** (#5426): an editor-created connection goes active, the canvas paints the scripted desktop's solid colour, and a click at the canvas centre and the `a` key reach the server as RDP input events; and **helper integrity** (#1762, #5098): the test app embeds the built sidecar's SHA-256 (`build-system-test-app.sh`), and without `TERMIHUB_RDP_HELPER` a genuine helper on `PATH` runs while a tampered copy is refused before it dials. Needs the sidecar and the example built (the app build recipe builds both on every OS); the macOS/Windows lanes allowlist no "RDP sidecar not built" skip                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Win Shells (system)     | `tests/system/tests/test_windows_shells.py`         | none                                                                                                                                                      | PowerShell / cmd.exe selection, rendering, input, the shell selector, and WSL sessions (cwd / `/mnt` path translation). Windows-only; WSL cases skip without WSL2 (ported from `windows-shells.test.js`, #975)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Projection (system)     | `tests/system/tests/test_projection_bridge.py`      | none                                                                                                                                                      | Projection substrate assertions over the bridge (#2164): snapshot-on-attach, intent → diff (baseVersion/version + JSON-Patch ops + resulting view), forced gap → resync re-baseline, multi-subscriber identical version sequence, intent rejection. Drives the test-only `diag.counter` region. See [Projection-assertion harness (#2164)](#projection-assertion-harness-2164)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### Skip Behavior

All Rust integration tests that need a fixture gate on it at runtime (`require_docker!` in `core/tests`, `termihub_core::test_fixtures::require` elsewhere). If the dependency is missing, the test prints a `SKIPPED:` line and returns early (no failure), so you can run `cargo test` without Docker and only the tests requiring containers are skipped. A lane that provisions the dependency sets a require flag that turns the skip into a failure:

| Flag                          | Covers                                                                                                                                                             | Set by                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `TERMIHUB_REQUIRE_DOCKER`     | Docker fixtures, the Docker daemon, image pulls and container starts (core, agent and desktop suites)                                                              | `integration-fixtures.yml`, the `agent-docker-integration` job                                 |
| `TERMIHUB_REQUIRE_LOCAL_SSHD` | The headless agent-reconnect tests (`russh_reconnect_tests`): a local `sshd`, the `ssh` client and the prebuilt `termihub-agent` (`cargo build -p termihub-agent`) | `code-quality.yml` → _Run Rust tests (contention-sensitive suites)_ on Linux and macOS (#4338) |

#### Agent Docker-probe skip hatch (#2495)

On every `initialize` the agent probes Docker (`docker info`, bounded by a 2 s
timeout) to decide whether it advertises Docker container sessions. The
live-agent integration tests (`agent/tests/local_agent_integration.rs`,
`agent/tests/tcp_listener_readiness.rs`) spawn many agent processes at once, and
one `docker info` child per connection oversubscribed the Windows CI runners
(the `os error 10060` flake). Two environment variables tune the probe:

| Variable                           | Effect                                                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `TERMIHUB_AGENT_SKIP_DOCKER_PROBE` | `1`/`true`/`yes` → skip the probe and report Docker **unavailable** without spawning a child. Any other value or unset → probe. |
| `TERMIHUB_DOCKER_PROBE_TIMEOUT_MS` | Override the probe timeout in milliseconds (default 2000).                                                                      |

- **Test/CI only (audit finding WA-CI-028).** The integration-test harness sets
  `TERMIHUB_AGENT_SKIP_DOCKER_PROBE=1` on each agent it spawns. None of those tests needs Docker.
- **Ignored by release builds.** The skip variable is only honoured under
  `debug_assertions` (every `cargo test` / dev build) or with the agent's
  `test-hooks` cargo feature — the same gate as the deferred-update hook below.
  A default `cargo build --release` agent always runs the real probe, so a stray
  variable on a user's host can never silently hide Docker support.
- **Unit tests skip unconditionally** (`cfg(test)`, CI-013 / #3350), with no
  variable needed; the probe itself is covered by shim-binary tests that call it
  directly.

#### Agent deferred-update E2E hook (#1546)

The desktop's agent-update banner has two branches, and the **agent** decides
which one a test sees: with sessions open, "Apply now" is _deferred_; idle, it
applies. A live agent under test never took the deferred branch, because it never
held a `pending_update` — `state.json` is read once at startup, the only runtime
seeder is `#[cfg(test)]` (so absent from the shipped binary), a staged update is
not replayed on attach, and the real signal comes only from the 24-hour
self-update timer behind `--allow-self-update`.

`TERMIHUB_AGENT_TEST_PENDING_UPDATE` closes that gap. Set it on the agent process
and the agent stages a `pending_update` at startup and emits an
`agent.update_available` notification to **every** client that attaches — the
same notification, over the same channel, as a real self-update detection:

| Variable                                    | Value                                                                                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `TERMIHUB_AGENT_TEST_PENDING_UPDATE`        | The version to advertise (e.g. `1.2.3`), or `1`/`true`/`yes` for the default `99.99.99`. Unset, empty, `0`/`false`/`no` → hook disarmed. |
| `TERMIHUB_AGENT_TEST_PENDING_UPDATE_BINARY` | Optional. Path recorded as the staged binary. **Only set this if you want a real binary swap** — see below.                              |
| `TERMIHUB_AGENT_TEST_PENDING_UPDATE_SHA256` | Optional. Expected SHA-256 of the staged binary (AGT-004). Needed for a real swap; unset, the apply fails closed at the digest check.    |

Notes worth knowing before you use it:

- **Test-only, and env-only.** Deliberately not a CLI flag, so it can never
  appear in `--help` or in a desktop-built SSH exec command. Unset, the agent's
  behaviour is unchanged and the code path is never entered.
- **Compiled out of release builds (audit finding AGT-008).** The hook is only
  present under `debug_assertions` (every `cargo test` / dev build) or when the
  `test-hooks` cargo feature is enabled — a default `cargo build --release` ships
  neither the hook nor the env lookup. A **release** agent for the system tests
  therefore has to be built with the feature: `stage_remote_agent_binary` (the
  harness) builds it with `scripts/internal/build-system-test-agent.sh`, which
  passes `--features test-hooks` and fails unless the TEST-ONLY key ended up in
  the binary. Building a release agent by hand for the armed container needs the
  same flag. A previously built musl agent is reused only if it embeds that key,
  so a stale non-`test-hooks` build is rebuilt instead of failing the real swap
  at AGT-005 (#4092). To stage it outside a test, run
  `uv run --frozen python -m termihub_harness.stage_agent` from `tests/system`:
  it calls `stage_remote_agent_binary` itself. The nightly fixture step does this
  so it can pre-build the `agent`-profile images before the tests start (#4479).
- **It does not swap the binary.** The default staged path points at a file the
  agent never writes. A `pending_update` is live — closing the last session fires
  a real deferred apply — so this matters: the apply fails, logs, and keeps the
  record (#1401), and the agent keeps running. Point
  `…_BINARY` at a real binary only if a swap + re-exec is what you are testing.
- **A real swap passes every production gate (#4083).** The apply still runs
  confinement (AGT-003), the digest check (AGT-004, from `…_SHA256`) and the
  signature check (AGT-005, from the `<binary>.sig` sidecar). A release
  `test-hooks` agent additionally trusts the committed **TEST-ONLY** key in
  `agent/keys/test-only/` (see its README), so a test can sign its staged binary;
  there is no skip-signature path. Shipped agents never embed that key:
  `scripts/internal/assert-no-test-signing-key.sh` fails any `agent.yml` /
  `release.yml` build that does, and any local `scripts/build-agents.*` /
  `scripts/build.sh` agent built without `--features test-hooks` (#4554). Once the staged binary is the running one, the
  hook stands down instead of re-staging it. It recognises that by the running
  binary matching the staged file or hashing to `…_SHA256`; the digest is what
  still holds after the re-execed agent removed the applied upload (#4526).
- **It survives an agent restart.** The #1551 startup sweep drops a
  `pending_update` the running agent has already applied. The default version is
  newer than any real release and the staged path cannot match the running
  executable, so both of that sweep's tests agree the record is unapplied and it
  is kept. Override the version with something _not_ newer than the agent and you
  opt out of this: the sweep will correctly drop it on the next startup.

`agent/tests/deferred_update_hook_integration.rs` drives all of the above against
a real child agent, including the unarmed (production) case.

The desktop-UI consumer is `tests/system/tests/test_agent_update_apply_now_live.py`
(#1520): it arms a **dedicated** deployed-agent container,
`remote-agent-pending-update` (compose profile `agent`, host port 2214), by
building the `remote-agent` image with `PENDING_UPDATE_VERSION` set — which bakes
`PermitUserEnvironment yes` and `~testuser/.ssh/environment` so the env var reaches
the desktop-launched `termihub-agent --stdio` process (the var can never be a CLI
flag). It is a separate service from `remote-agent` on purpose: the on-attach
update announcement would otherwise surface a banner in the banner-_surfacing_
suite, whose gating tests assert none appears until they announce one.

A third build of the same image, `remote-agent-kbdint` (compose profile `agent`,
host port 2217), sets the `KBDINT_ONLY` build arg: its sshd accepts **only**
keyboard-interactive auth (PAM asks `Password:` as a keyboard-interactive prompt).
`tests/system/tests/test_ssh_kbd_interactive.py` connects a remote agent whose
auth method is "Keyboard-Interactive" to it and answers the in-app SSH
Authentication dialog (#3377, #4005).

A fourth, `remote-agent-update-swap` (compose profile `agent`, host port 2218),
builds the image's `update-swap` target on top of the armed one (#4083): it stages
a copy of the deployed agent with a trailer appended (new bytes and SHA-256, same
version), signs it with the TEST-ONLY key exactly as release CI signs, and arms the
hook with its path and digest. `tests/system/tests/test_agent_update_real_swap_live.py`
drives the full #1352 journey against it: Apply Now deferred while busy → the last
tab closes → the agent really swaps its binary and re-execs → reconnect shows the
version badge and re-attaches a background session that a second agent connection
held across the swap. A run swaps the container's installed agent, so the fixture
force-recreates it.

**Where the deployed-agent suites run (#4092).** They need a runtime that hosts
Linux containers and a cross-built static-musl agent. On the nightly integration
lane that is the **ubuntu** leg only: it builds the agent with
`build-system-test-agent.sh --install-cross` (pinned cross-rs, stock image, as in
`agent.yml`), and with `CI` set a failed build **errors** rather than skipping —
before #4092 a missing `cross` silently skipped every one of these suites there.
Without the native sshd fixture the macOS and Windows legs skip them up front
with "no container runtime" / "daemon runs windows containers": the hosted
macOS runner has no Docker and the Windows runner's daemon runs Windows
containers. With it, the plain suites run against a host agent instead
(#5424, #5511), and the variants on macOS (#5444). Locally, any host with Docker or
Podman and `cross` (`scripts/setup-agent-cross.sh`) runs them.

The applier's tab close in the real-swap test is the `connection.close` that lets
the deferred update apply, so the agent re-execs before it answers: the desktop's
close RPC goes unanswered until its 60 s request timeout. The tab still closes at
once (the frontend closes it before the backend call, and the remote proxy ignores
the close result), and `close_session` no longer holds the session map while it
waits, so other session operations are not blocked behind it.

#### Projection-assertion harness (#2164)

The stateless-UI projection substrate (#2149) pushes per-region **versioned diff
frames** over a Tauri IPC channel: a client subscribes to a region and gets a
`snapshot` baseline, then an ordered stream of `diff` frames as intents mutate
it; a detected version gap is recovered by a `resync` that re-baselines from a
fresh snapshot. Those frames never touch the DOM or the Zustand store, so the
bridge's usual introspection verbs cannot see them. The projection-assertion
harness closes that gap:

- **App side** — a page-scoped `ProjectionRecorder` (`src/testbridge/projectionRecorder.ts`)
  subscribes through the **real** transport + `ProjectionClient` cache and buffers
  every raw frame, exposed via six bridge verbs
  (`projectionSubscribe`/`Dispatch`/`State`/`DropNext`/`Resync`/`Unsubscribe`). A
  **forced gap** is produced honestly: `dropNext` swallows the next delivered diff
  before it reaches the client, so the following diff trips the real gap → resync
  path — exactly what a lost/reordered frame triggers in production.
- **Harness side** — `ProjectionHarness` (`tests/system/termihub_harness/projection.py`)
  wraps those verbs with polling (`wait_for_frame_count` / `wait_for_version`) and
  frame-shape / version-sequence assertions (`assert_snapshot`, `assert_diff`,
  `assert_version_sequence`). It is **reusable**: a Phase-2 domain (tunnels,
  layout, session) mixes it in and asserts _its_ projection the same way, rather
  than re-rolling frame assertions.

Phase 1 migrates no domain onto the substrate, so `test_projection_bridge.py`
drives a **test-only diagnostic region** (`diag.counter`) with `diag.*` intent
routes. It is installed **only** in test-bridge mode
(`src-tauri/src/commands/projection_diag.rs`, gated on `TERMIHUB_TEST_BRIDGE_PORT`
in the app's `setup`, beside the real tunnel pilot); it is also compiled out of
release builds entirely (behind the `test-bridge` cargo feature, SEC-005), so
production launches register neither the diagnostic routes nor the region. Run it
locally — it needs no Docker:

```bash
./scripts/test-system-py.sh -m integration -k projection_bridge
```

#### Python system-test harness — cross-platform shells (#886)

Fixture files the local UI suites need in the home directory are written **directly on the host disk** by `ShellFsUi` (`tests/system/termihub_harness/ui/shell_fs.py`): the app runs on the same host and inherits the runner's home, so `Path.home()` is the directory a fresh shell and file browser show. The suite then waits for the entry with `FilesUi.wait_for_file_row`, which refreshes the browser on a bounded poll. Fixture setup must not type commands into a just-started shell: on a loaded Windows runner a fresh PowerShell can still be blank when the command is sent, so it never runs (#4025).

When the shell itself is the behaviour under test, the command still has to be valid in the host's default shell, which on Windows is **PowerShell** (no `printf`/`rm -f`/`touch`). `ShellCommands` (`tests/system/termihub_harness/shell.py`, exposed as `ShellFsUi.shell`) emits the POSIX **or** PowerShell form for the host.

The cwd/`pwd`/path checks are cross-platform too (#902): `ShellCommands` builds the `pwd`-equality markers (POSIX `[ "$(pwd)" = … ]` vs PowerShell `if ((Get-Location).Path -eq …)`), supplies per-platform scratch directories for the cwd-following tests (`/tmp`,`/etc` vs `$env:TEMP`,`$env:WINDIR`) and starting-directory values, and `is_absolute_path()` accepts a POSIX root, a Windows drive, or a UNC path — so `test_local_shell.py` and the cwd-aware `test_file_browser_local.py` tests run on every platform with no `@skip_on_windows` gate.

### Parallel Test Isolation

Several checkouts of termiHub can run **all** of their test environments at the
same time on one machine — the full Docker container set, the Python bridge
harness, the Rust integration tests, the serial fixtures, and the E2E driver —
without any cross-checkout side effects. Every shared host resource (container
names, published ports, Docker networks, the `tauri-driver` port, the virtual
serial device paths) is derived from a single per-checkout config file so two
checkouts never contend for the same resource.

#### Disk cost per checkout

Ports and container names are isolated, but **disk is shared** — it is what
actually caps how many checkouts fit on one machine. Each checkout carries its
own `target/`, and nothing is shared between them. Measured on macOS
(aarch64, rustc 1.93) with the workspace `[profile.dev] debug = 0` set in the
root `Cargo.toml`:

| Checkout state                                   | `target/debug` |
| ------------------------------------------------ | -------------- |
| Cold (never built)                               | 0              |
| After `cargo build --workspace` (or `setup.sh`)  | **3.3 GB**     |
| After the test binaries are built (`cargo test`) | **5.0 GB**     |

So budget **~5 GB per checkout** — a primed-but-untested checkout starts at
3.3 GB and grows toward 5 GB as soon as its suites run. Five parallel checkouts
need ~25 GB of free disk, ten need ~50 GB.

> Without the `[profile.dev]` setting these were **6.7 GB / 9.4 GB** — Cargo's
> default `debug = true` emits full DWARF for every crate in the dependency
> graph ([#1537](https://github.com/armaxri/termiHub/issues/1537)).
>
> `debug = 0` is a deliberate trade: dev/test builds emit **no debug info**, so
> a panic backtrace names its frames but gives **no file/line for them**. The
> panic site itself is still reported with file and line — that comes from
> `#[track_caller]`, not from debug info — so a failing test still points at
> where it blew up. If you need full backtraces or a step-debugger for a
> session, build with `RUSTFLAGS="-C debuginfo=2"` (or `=1` for file/line
> only); the disk cost above then reverts for that checkout.

Two things worth knowing before provisioning N checkouts:

- **A cold checkout pulls its whole `target/` the first time anything builds
  it** — including the first time a test run builds it. Several cold checkouts
  can therefore exhaust the disk mid-run and fail builds in **every** checkout
  at once, including ones that were already working. If builds start failing
  across unrelated checkouts, check free space before reading any diff.
- **Reclaim with `cargo clean`** in an idle checkout (at the cost of a full
  rebuild). Never `git clean -xfd` — `dev.local.json` is gitignored, so that
  would delete this checkout's isolation config (see below).

#### Setup

Each checkout owns a gitignored `dev.local.json`. Create it from the committed
template and edit the values:

```bash
cp default.dev.local.json dev.local.json
```

| Key                | Default    | Purpose                                                                                                                                                       |
| ------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dev_port`         | `1420`     | Vite dev-server port (HMR uses `dev_port + 1`). Honoured by `./scripts/dev.sh` **and** by a bare `pnpm tauri dev`.                                            |
| `dev_agent_port`   | `2222`     | Local `sshd` port `./scripts/dev.sh` starts for the dev agent (Unix only). **Only `dev.sh` starts it** — `pnpm tauri dev` does not.                           |
| `dev_name`         | —          | Label for the dev-agent connection entry in the termiHub sidebar (optional).                                                                                  |
| `compose_project`  | `termihub` | Docker Compose project name for the test containers. Namespaces every **container, network and volume**, so parallel checkouts never share a container.       |
| `test_port_offset` | `0`        | Integer added to **every** published / looked-up test infrastructure port. Keep it a multiple of `1000` and unique per checkout so port ranges never overlap. |

Every key is optional. An **omitted** key (or no `dev.local.json` at all) falls
back to the default above — which reproduces the historical single-checkout
behaviour exactly (project `termihub`, ports `2201…`, etc.), so CI and a lone
checkout need no config.

#### Recommended per-checkout values

Give each parallel checkout a distinct row:

| Checkout | `dev_port` | `dev_agent_port` | `compose_project` | `test_port_offset` |
| -------- | ---------- | ---------------- | ----------------- | ------------------ |
| dev0     | `1420`     | `2222`           | `termihub-test-0` | `0`                |
| dev1     | `1430`     | `2232`           | `termihub-test-1` | `1000`             |
| dev2     | `1440`     | `2242`           | `termihub-test-2` | `2000`             |
| dev3     | `1450`     | `2252`           | `termihub-test-3` | `3000`             |

Note the different step per key: `test_port_offset` jumps by **1000** (it is
added to _every_ base test port; the scheme is collision-free **not** because
`1000` exceeds the `2201…8080` base-port span — it does not — but because no two
base ports differ by an exact multiple of `1000`, so no checkout's offset port
ever lands on another checkout's. Keep that invariant in mind when adding a base
port); `dev_port` and
`dev_agent_port` step by **10** (`dev_port` reserves `dev_port + 1` for Vite HMR);
and `compose_project` just increments its numeric suffix (a name, not a port
range). With offset `1000` the SSH containers move to `3201…3211`, telnet to
`3301`, and the network-tools HTTP target to `9080`; offset `2000` moves them to
`4201…`, `4301`, `10080`; offset `3000` to `5201…`, `5301`, `11080`.

Rather than hand-editing values, copy a ready-made row from the committed
examples — one fully-filled, non-colliding file per checkout:

```bash
cp examples/dev0.dev.local.json dev.local.json   # or dev1 / dev2 / dev3
```

#### Running the app in a parallel checkout

Both launch paths honour this checkout's `dev_port`, so neither one collides
with checkout 0's dev server:

```bash
./scripts/dev.sh     # preferred
pnpm tauri dev       # same dev port, but no dev agent
```

Prefer **`./scripts/dev.sh`**. It is the only one that also starts this
checkout's `dev_agent_port` `sshd` and registers the dev-agent connection, frees
a stale `dev_port`, and takes a one-off port override (`./scripts/dev.sh 1499`).

`pnpm tauri dev` is isolated by construction rather than by convention
([#1588](https://github.com/armaxri/termiHub/issues/1588)): it routes through
`scripts/internal/tauri.mjs`, which resolves `dev_port` and merges a matching
`build.devUrl` over the static `http://localhost:1420` in `tauri.conf.json`.
Both halves have to agree — Vite binds the port, Tauri loads the URL — so the
wrapper and `vite.config.ts` read the same resolver. Before that, `pnpm tauri dev`
bound **1420 in every checkout**, silently squatting on checkout 0's dev server;
it only ever failed loudly when something already held the port.

#### What is isolated, and how

`dev.local.json` resolves into a canonical set of environment variables that
every entry point honours. The resolver lives in three mirrored forms:

- **Shell:** `scripts/internal/dev-local-env.sh` — sourced by `test.sh`,
  `test-system*.sh`, and the E2E runner; exports `COMPOSE_PROJECT_NAME`,
  `TERMIHUB_TEST_PORT_OFFSET`, the per-service `TERMIHUB_TEST_*_PORT` values, the
  serial device paths, and `TERMIHUB_TAURI_DRIVER_PORT`. It is POSIX-sh only, so
  it can be sourced from **bash or zsh** (the macOS default shell) with the same
  result — `source "$(git rev-parse --show-toplevel)/scripts/internal/dev-local-env.sh"`
  from an interactive zsh works. Before #5144 zsh aborted on a bash-only
  `${!var}` with `bad substitution`, leaving every port at dev0's value;
  `scripts/internal/dev-local-env.test.mjs` now sources it under both shells.
- **Python:** `termihub_harness.dev_local` — read by the bridge-harness Docker
  fixtures so the harness publishes/looks up the same offset ports and runs
  `compose` under the same project name.
- **Node:** `scripts/internal/dev-local.mjs` — read by `vite.config.ts` and the
  `pnpm tauri` wrapper to resolve `dev_port`.
- **Rust:** `termihub_core::test_fixtures` (`core/src/test_fixtures.rs`) — read
  by every crate's integration tests (`core/tests/common` includes the file;
  the agent and desktop tests enable the `fixture-test-support` feature), so a
  plain `cargo test` in any checkout targets that checkout's fixture ports and
  containers (#4338). Ports and container names come from one resolved value,
  so they cannot disagree.

All four apply the same precedence: an explicit **environment variable** wins,
then the `dev.local.json` key, then the built-in default. So `dev.sh` keeps
overriding via `TERMIHUB_DEV_PORT`, and a checkout with no `dev.local.json` — a
fresh clone, or CI — behaves exactly as it always did. The Python and Rust
resolvers refuse that fallback in a parallel `dev*/termiHub` tree (another
`dev<N>/termiHub` next to this one): there a missing or malformed
`dev.local.json` is an error rather than a silent collision with checkout 0.
Set `TERMIHUB_TEST_PORT_OFFSET` or `TERMIHUB_ALLOW_DEFAULT_DEV_LOCAL=1` to opt
out.

| Resource                         | Base (offset 0)                                                  | Derivation                                                                    |
| -------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Docker container / network names | `termihub-*` / `termihub-*-net`                                  | Prefixed with `compose_project` (`COMPOSE_PROJECT_NAME`).                     |
| SSH / telnet / HTTP host ports   | `2201–2218`, `2301`, `8080`                                      | `base + test_port_offset`, published by `tests/docker/docker-compose.yml`.    |
| VNC host ports                   | `2501` (VncAuth), `2502` (VeNCrypt), `2503` (VeNCrypt X509Plain) | `base + test_port_offset`, published by `tests/docker/docker-compose.yml`.    |
| RDP host ports                   | `2601` (xrdp), `2602` (NLA), `2603` (slow-path input)            | `base + test_port_offset`, published by `tests/docker/docker-compose.yml`.    |
| FTP / FTPS host ports            | `2401`, `2402`, PASV `30000–30069`                               | `base + test_port_offset`, published by `tests/docker/docker-compose.yml`.    |
| Quick-start (E2E) host ports     | `2230` (SSH), `2323` (telnet)                                    | `base + test_port_offset`, published by `examples/docker/docker-compose.yml`. |
| SSH-tunnel test ports            | `18081–18088`                                                    | `base + test_port_offset`.                                                    |
| Virtual serial device paths      | `/tmp/termihub-serial-{a,b}`                                     | Suffixed with `compose_project`.                                              |
| `tauri-driver` (E2E) port        | `4444`                                                           | `4444 + test_port_offset`.                                                    |

Container and network names come from `TERMIHUB_TEST_PROJECT`, while the compose
_project_ that owns them is whatever `-p` / `COMPOSE_PROJECT_NAME` the bring-up
used. When this checkout's fixed-name fixtures are already up under another
project from the same compose file (a bare `docker compose up` names the project
after the directory, `docker`), the harness adopts that project for its compose
commands instead of failing on "container name … is already in use" (#4017).
Mixed or foreign-file owners are left alone and compose fails as usual.

The Rust integration tests reach the jump-host target through its **Compose
service-name network alias** (`ssh-jumphost-target`, `ssh-jumphost-bastion`),
which is stable across projects, and the network-fault container is addressed via
`compose exec` under the active project — so namespacing the containers does not
break them.

#### OS keychain isolation (#5478)

Config, logs and the launch socket follow the profile directory; the OS
keychain does not (macOS login Keychain, Windows Credential Manager and the
Linux Secret Service are per user, not per profile). So every keychain name the
app uses is resolved through `credential::keychain_namespace` and is suffixed in
any **debug build** and any **test-instance build** (`--features test-bridge`,
even in release mode):

| Build                                          | Credential service        |
| ---------------------------------------------- | ------------------------- |
| Release (the installed app)                    | `termiHub` (unchanged)    |
| Dev/test build, no instance name               | `termiHub-dev`            |
| `./scripts/dev.sh` in a checkout with dev_name | `termiHub-dev-<dev_name>` |

The same suffix applies to the backup-restore seal keys
(`termiHub-backup-restore`), the biometric-unlock wrapping key
(`termiHub-biometric-unlock`) and the OS-enforced biometric key
(`termiHub-biometric-unlock-v2`). `scripts/dev.sh` / `scripts/dev.cmd` export
`dev.local.json`'s `dev_name` as `TERMIHUB_DEV_NAME`; release builds ignore that
variable. An already-set, non-empty `TERMIHUB_DEV_NAME` in the environment
takes precedence over `dev_name`, so a one-off instance can pick its own
namespace (`TERMIHUB_DEV_NAME=probe ./scripts/dev.sh`). A dev or test instance can therefore choose OS keychain storage or
enable biometric unlock without reading, overwriting or deleting the installed
app's entries, and parallel checkouts do not share entries with each other.

#### Verifying isolation

```bash
# Render the compose file with a checkout's project + offset applied:
COMPOSE_PROJECT_NAME=termihub-test-1 TERMIHUB_TEST_SSH_PASSWORD_PORT=3201 \
  docker compose -f tests/docker/docker-compose.yml config | grep -E 'name:|published'

# Bring this checkout's isolated containers up / down (the scripts do this for you):
docker compose -p termihub-test-1 -f tests/docker/docker-compose.yml up -d ssh-password
docker compose -p termihub-test-1 -f tests/docker/docker-compose.yml down
```

#### Note: sharing vs. isolating containers

The **Agent Deploy SFTP** test
(`agent_deploy_sftp_upload_round_trips_over_real_ssh`) targets the `ssh-password`
container on `TERMIHUB_TEST_SSH_PASSWORD_PORT` (default `2201`, or `2201 +
test_port_offset` once the resolver is sourced). It self-skips when that port is
unreachable, and every upload uses a UUID-suffixed remote path, so even checkouts
that **share** one container never collide on the remote `/tmp` file. With a
per-checkout `test_port_offset` each checkout instead gets its **own** container,
which is required for the mutating fixtures — e.g. the network-fault tests apply
`tc` qdisc faults to the whole container, so two checkouts must not share it.

> The per-checkout `dev_agent_port` `sshd` that `./scripts/dev.sh` starts is **not**
> used by the agent-deploy test: it is key-auth only (`PasswordAuthentication no`),
> so it is incompatible with the password-auth path the test pins to.

#### Pre-run stale-fixture reaper (self-healing from a crash)

A normal run tears its containers down via the run script's `EXIT` trap, but a
crash, a `SIGKILL`, or `--keep-infra` bypasses that trap and leaves this
checkout's containers running — where they pin the Docker VM and cause flaky
failures on the **next** run. Both entry points therefore reap this checkout's
stale fixture containers **before** bring-up, so a normal run self-heals:

- the Python harness (`ComposeFixture.ensure` → `reap_stale_fixtures`, run once
  per pytest process), and
- `scripts/test-system-linux.sh` (just before `compose up`).

The reap is scoped **strictly** to this checkout via the
`com.docker.compose.project=<compose_project>` label, so with up to ten parallel
checkouts it never touches a sibling's containers or any unrelated Docker
workload. The app's own `termihub-<ts>-<pid>` connection containers are **not**
reaped here — they carry no compose label and no per-checkout identifier, so they
cannot be scoped safely (session-SFTP orphans are covered separately by
`test_session_sftp_no_orphan_on_quit.py`).

### Per-Machine Test Scripts

Platform-specific orchestration scripts that start Docker containers, run all applicable tests, and tear down infrastructure:

```bash
# macOS (unit + Rust integration tests)
./scripts/test-system-mac.sh
./scripts/test-system-mac.sh --with-all --keep-infra

# Linux (unit + Rust integration tests)
./scripts/test-system-linux.sh
./scripts/test-system-linux.sh --with-fault --with-stress

# Windows (via WSL or Git Bash)
./scripts/test-system-windows.sh
```

> UI/infrastructure E2E coverage moved to the Python bridge harness — run it
> with [`./scripts/test-system-py.sh`](../scripts/test-system-py.sh) (see
> [tests/system/README.md](../tests/system/README.md)).

Common flags: `--skip-build`, `--skip-unit`, `--skip-serial`, `--with-fault`, `--with-stress`, `--with-all`, `--keep-infra`.

### Network Resilience Tests

The network resilience suite (`network_resilience.rs`) must run single-threaded because tests modify shared container state via `docker exec`:

```bash
cargo test -p termihub-core --all-features --test network_resilience -- --nocapture --test-threads=1
```

Each test uses a `FaultGuard` that automatically resets faults on drop (including panics).

## Smoke Testing

The smoke test script (`scripts/smoke-test.sh` / `.cmd`) provides a quick post-install verification that the built app launches, renders its UI, and shuts down cleanly. It is intended to run after `pnpm tauri build` or after installing a release binary.

### Usage

```bash
# Linux — built binary
./scripts/smoke-test.sh ./src-tauri/target/release/termihub

# macOS — installed app bundle
./scripts/smoke-test.sh /Applications/termiHub.app

# Windows — built binary
scripts\smoke-test.cmd src-tauri\target\release\termihub.exe
```

### What It Checks

| Check | Description            | Linux/Windows (WebDriver)                | Linux/Windows (fallback) | macOS                 |
| ----- | ---------------------- | ---------------------------------------- | ------------------------ | --------------------- |
| 1     | App launches           | WebDriver session create                 | Process start            | Run bundle executable |
| 2     | Window/UI visible      | Activity bar element found               | Process stable after 10s | IPC marker in app log |
| 3     | Create local shell     | Click new-connection, fill form, connect | Skipped                  | Skipped               |
| 4     | Terminal I/O           | Send `echo smoke-test-ok`, verify output | Skipped                  | Skipped               |
| 5     | Open Settings          | Click activity-bar-settings              | Skipped                  | Skipped               |
| 6     | Open connection editor | Click new-connection button              | Skipped                  | Skipped               |
| 7     | Clean shutdown         | WebDriver session delete                 | SIGTERM + verify exit    | SIGTERM + verify exit |

### Platform Details

- **Linux/Windows with tauri-driver**: Full 7-check suite using W3C WebDriver protocol via `curl` (no Node.js required). Requires `tauri-driver` installed (`cargo install tauri-driver`).
- **Linux/Windows without tauri-driver**: Falls back to process-based checks — verifies app launches, stays alive, and exits cleanly. UI interaction checks (3-6) are skipped.
- **macOS**: Reads the process name from the bundle's `Info.plist` (`CFBundleExecutable`, which is `termihub` — lowercase, unlike the display name) and runs `Contents/MacOS/<executable>` directly, so the script owns the PID. Check 2 waits for the frontend's first IPC call (`Loading connections and folders`) to appear in the durable app log (`~/Library/Logs/<CFBundleIdentifier>/termihub.log`), the same signal the release smokes use; an `osascript` System Events window query is added as a best-effort extra and skipped when Automation permission is unavailable (e.g. hosted CI runners). The script refuses to run while any instance of the app is already running, so quit termiHub first. UI interaction checks (3-6) are skipped because tauri-driver does not support macOS (no WKWebView driver). See [E2E platform constraint](testing.md#platform-support).

### Release Install Smokes (CI)

Every published release is install- and launch-smoked on hosted runners by five
reusable workflows that the Release workflow calls before `mark-latest`, so a failing
smoke keeps the release from becoming GitHub's latest release: Linux x64 and arm64 (which run this
script headless under Xvfb; arm64 also checks the `.rpm` payload, #4934, and x64 installs
the `.rpm` with `dnf` in a Fedora container, #7227), macOS arm64 + Intel (DMG), Windows x64 (MSI), and the
Windows arm64 agent binary (checksum, provenance, `--version`). The
macOS and Windows smokes do not use this script — they launch the installed app and
wait for its frontend's first IPC call to reach the backend in the durable app log,
which works without WebDriver or System Events access. See
[Release Install Smokes](contributing.md#release-install-smokes) for what
each one asserts.

## Related Documentation

- [Contributing](contributing.md) — Development setup, building, workflow, coding standards, and performance profiling
- [Test bridge protocol](test-bridge.md) — how the Python harness drives the app
- [Tauri Testing Guide](https://tauri.app/v1/guides/testing/)
- [React Testing Library](https://testing-library.com/react)
- [Vitest](https://vitest.dev/)

---

## Manual Testing

Manual test procedures for verifying user-facing features before releases and after major changes. The project rule is **automate where possible**: an item stays manual only when it genuinely cannot be automated (a real OS store or window, real hardware, a paint-timing or subjective visual grade).

### Manual test triage (TIN-015, #3681)

All 169 legacy YAML items in `tests/manual/` were triaged in #3681. (That YAML corpus and its runner were retired in #919; see [Retirement of the YAML corpus](#retirement-of-the-yaml-corpus-919).) (The previous version of this section claimed 100 items; the files actually held 169, including a duplicate `MT-SER-06`.)

| Decision                                           | Items   | What happened                                                                                      |
| -------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| Already automated (vitest / Rust / bridge harness) | 62      | Deleted from the YAML; the pointer is in the triage table below                                    |
| Automated in #3681                                 | 9       | Deleted; new vitest / harness tests (see the table)                                                |
| Walked by a guided-manual pytest                   | 41      | Deleted from the YAML; the guided suite is on the release checklist                                |
| Automatable, tracked by a follow-up issue          | 46      | Kept in the YAML with `automation_issue: <N>`; deleted once its issue lands (see the triage table) |
| Genuinely manual                                   | 11      | Kept in the YAML with `release_gate: true` + `manual_reason`; on the release checklist             |
| **Total triaged**                                  | **169** | Snapshot of the #3681 triage; the remainder became guided-manual pytests in #919                   |

Manual-test counts are deliberately **not** committed here, so PRs that add or
automate different manual tests never conflict on a shared count row (#4070,
after #3721). The `@pytest.mark.manual` tests are the only source of truth; list
them with `./pytest.sh --collect-only -q -m manual` from `tests/system/`.

Follow-up issues of the #3681 triage: #3682 (serial socat echo fixture — #859 was closed by removing the unreachable container fixture, not by adding one), #3683 (serial prefixes), #3684 (Windows agent host fixture), #3685 (Windows agent CI), #3686 (agent wake/park UI), #3687 (SSH small items — done), #3688 (jump-host reconnect fixture — done: MT-SSH-44 is covered by `core/tests/ssh_advanced.rs` SSH-JUMP-07 and `test_ssh_jump_host.py`), #3689 (connection management — done; its last item MT-CONN-34 is covered by `test_connection_sync.py` via #4000, emptying the `connection-management` category), #3690 (credential auto-lock seam — landed: MT-CRED-04 is now covered by fake-clock unit tests in `src-tauri/src/credential/auto_lock.rs`), #3691 (portable launch), #3692 (network tools fixtures), #3693 (layout / restore — done: MT-TAB-11/12/16 and MT-UI-10/11/12/14/15/37 are covered by `App.openSavedFile.test.tsx`, `test_split_views.py`, `test_settings.py` and `test_session_restore_ui.py`, emptying the `tab-management` category), #3694 (file-browser CWD follow — done: MT-FB-08/09/10 are covered in `FileBrowser.test.tsx`, emptying the `file-browser` category; #3695 later refilled it with two OS-native drag items). The per-feature prose walkthroughs that used to follow were triaged the same way in #3695; see [Per-feature walkthrough triage](#per-feature-walkthrough-triage-3695). The other two follow-ups the audit named were already done: #1230 (monitoring auto-reconnect) is covered by fault-injection tests over a scripted `MonitoringTransport` in `core/src/backends/ssh/monitoring.rs` (`collect_loop_emits_stale_reconnecting_then_live_on_recovery`, `collect_loop_emits_offline_when_reconnect_exhausted`), and #1336 (FTP transfer queue) by the live `core/tests/ftp_transfer.rs` / `ftp_reconnect.rs` integration tests.

<details>
<summary>Triage table: every former YAML item → decision → pointer or issue</summary>

| Item            | Name                                                                                    | Decision             | Pointer / issue                                                                                                                     |
| --------------- | --------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| MT-CONN-01      | Drag connection onto folder                                                             | Automated (#4935)    | test_os_input_pointer.py::test_drag_connection_into_folder                                                                          |
| MT-CONN-08      | Import connections from file                                                            | Automated (#4122)    | test_native_dialogs.py::test_import_connections_adds_the_connection                                                                 |
| MT-CONN-09      | Export connections to file                                                              | Automated (#4122)    | test_native_dialogs.py::test_export_connections_writes_a_json_file                                                                  |
| MT-CONN-13      | Import encrypted — correct password                                                     | Automated (#4122)    | test_native_dialogs.py::test_encrypted_export_import_round_trip (+ Rust round-trip in manager_move_credential_tests.rs)             |
| MT-CONN-17      | SSH key browse button opens file dialog                                                 | Automated (already)  | src/components/Settings/KeyPathInput.test.tsx (Browse opens at ~/.ssh)                                                              |
| MT-CONN-18      | SSH key browse — select file populates path                                             | Automated (already)  | KeyPathInput.test.tsx 'Browse dialog success reports the chosen path upward'                                                        |
| MT-CONN-19      | SSH key browse — cancel leaves field unchanged                                          | Automated (already)  | KeyPathInput.test.tsx 'Browse dialog cancel leaves the value untouched'                                                             |
| MT-CONN-23      | Add File — select existing JSON                                                         | Automated (#4122)    | test_native_dialogs.py::test_add_external_connection_file                                                                           |
| MT-CONN-24      | Drag external connections into local folders                                            | Automated (#3689)    | manager_move_credential_tests.rs (external → main folder survives reload) + connectionDropTarget.test.ts                            |
| MT-CONN-33      | Delete multiple selected connections                                                    | Automated (#3689)    | ConnectionList.multiselect.test.tsx 'Ctrl+Click two of three, context-menu Delete, confirm'                                         |
| MT-CONN-34      | Connection changes sync across parallel instances                                       | Automated (#4000)    | test_connection_sync.py::test_external_add_and_delete_sync_into_running_app                                                         |
| MT-CONN-32      | Drag connection out of folder to root                                                   | Automated (#3689)    | src/utils/connectionDropTarget.test.ts 'root drop (MT-CONN-32)'                                                                     |
| MT-CRED-01      | Windows Credential Manager stores credentials                                           | Automated (#4929)    | test_os_credential_store.py::test_saved_password_lands_in_the_os_credential_store                                                   |
| MT-CRED-02      | macOS Keychain stores credentials                                                       | Automated (#4929)    | test_os_credential_store.py::test_saved_password_lands_in_the_os_credential_store                                                   |
| MT-CRED-03      | Linux Secret Service stores credentials                                                 | Automated (#4929)    | test_os_credential_store.py::test_saved_password_lands_in_the_os_credential_store                                                   |
| MT-CRED-04      | Master-password store auto-locks after the timeout                                      | Automated (#3690)    | src-tauri credential/auto_lock.rs fake-clock tests (expiry locks the store + emits both events)                                     |
| MT-XPLAT-03     | X11 forwarding on macOS/Linux                                                           | Automated (#4932)    | test_ssh.py::TestSshX11Display::test_forwarded_x11_client_opens_a_window_on_the_local_display                                       |
| MT-SVC-04       | FTP server basic transfer                                                               | Automated (already)  | tests/system/tests/test_embedded_services.py::test_ftp_file_transfer                                                                |
| MT-SVC-05       | TFTP server read request                                                                | Automated (already)  | test_embedded_services.py::test_tftp_file_transfer                                                                                  |
| MT-SVC-06       | Auto-start on application launch                                                        | Automated (this PR)  | test_embedded_services.py::test_auto_start_server_runs_after_app_restart                                                            |
| MT-FB-04        | Open in VS Code from file browser                                                       | Automated (#4932)    | test_external_app_handoffs.py::test_open_in_vscode_hands_the_local_file_to_code (dup of MT-FB-14)                                   |
| MT-FB-07        | WSL tab — file browser shows WSL path                                                   | Automated (already)  | src/components/Sidebar/FileBrowser.test.tsx (WSL UNC path) + test_windows_shells.py::test_wsl_file_browser_follows_cwd              |
| MT-FB-08        | PowerShell tab — file browser shows Windows home                                        | Automated (#3694)    | FileBrowser.test.tsx useFileBrowserSync 'shows the Windows home … (MT-FB-08/09)'                                                    |
| MT-FB-09        | Switch back to WSL — file browser returns                                               | Automated (#3694)    | FileBrowser.test.tsx useFileBrowserSync 'shows the Windows home … (MT-FB-08/09)'                                                    |
| MT-FB-10        | Bash tab — file browser shows home directory                                            | Automated (#3694)    | FileBrowser.test.tsx useFileBrowserSync 'shows home, not the previous tab's path … (MT-FB-10)'                                      |
| MT-FB-12        | New File button in SFTP mode                                                            | Automated (already)  | tests/system/tests/test_sftp_infra.py::test_sftp_new_file_via_browser                                                               |
| MT-FB-14        | Open in VS Code — local mode                                                            | Automated (#4932)    | test_external_app_handoffs.py::test_open_in_vscode_hands_the_local_file_to_code                                                     |
| MT-FB-15        | Open in VS Code — SFTP edit and re-upload                                               | Automated (#4932)    | test_external_app_handoffs.py::test_open_in_vscode_over_sftp_uploads_the_edit_back                                                  |
| MT-FB-16        | VS Code not installed — menu item hidden                                                | Automated (#4928)    | test_file_browser_local.py::test_vscode_menu_item_matches_availability + FileBrowser.os-integration.test.tsx                        |
| MT-FB-21        | Open OS file manager at the current local folder                                        | Automated (#4932)    | test_external_app_handoffs.py::test_open_in_file_manager_opens_folders_never_an_app                                                 |
| MT-FB-22        | Open the current local folder as a VS Code workspace                                    | Automated (#4932)    | test_external_app_handoffs.py::test_open_folder_in_vscode_hands_the_folder_to_code                                                  |
| MT-FB-23        | Open-folder-in-VS-Code action tracks availability                                       | Automated (#4928)    | test_file_browser_local.py::test_open_folder_vscode_toolbar_matches_availability + FileBrowser.os-integration.test.tsx              |
| MT-FB-20        | Editor tab drag-and-drop between panels                                                 | Automated (#4935)    | test_os_input_pointer.py::test_drag_editor_tab_between_panels                                                                       |
| MT-KB-01        | macOS: Cmd+C copies terminal selection                                                  | Automated (#4935)    | test_os_input_keyboard.py::test_copy_paste_shortcuts_and_plain_ctrl_c                                                               |
| MT-KB-02        | macOS: Cmd+V pastes into terminal                                                       | Automated (#4935)    | test_os_input_keyboard.py::test_copy_paste_shortcuts_and_plain_ctrl_c                                                               |
| MT-KB-03        | Windows/Linux: Ctrl+Shift+C copies terminal selection                                   | Automated (#4935)    | test_os_input_keyboard.py::test_copy_paste_shortcuts_and_plain_ctrl_c                                                               |
| MT-KB-04        | Windows/Linux: Ctrl+Shift+V pastes into terminal                                        | Automated (#4935)    | test_os_input_keyboard.py::test_copy_paste_shortcuts_and_plain_ctrl_c                                                               |
| MT-KB-05        | Large paste confirmation dialog                                                         | Automated (this PR)  | TerminalRegistry.saveAndPaste.test.tsx 'large paste confirmation (MT-KB-05)' + LargePasteDialog.test.tsx                            |
| MT-KB-06        | Keyboard shortcuts overlay via chord                                                    | Automated (already)  | keybindings.test.ts chord + F1; useKeyboardShortcuts.test.ts 'opens the shortcuts overlay'; ShortcutsOverlay.test.tsx               |
| MT-KB-07        | Keyboard settings panel                                                                 | Automated (already)  | src/components/Settings/KeyboardSettings.test.tsx (record, chord, reset) + keybindings.test.ts checkConflict                        |
| MT-KB-08        | Platform-aware modifier keys                                                            | Automated (already)  | src/services/keybindings.test.ts (platform defaults, macDefault)                                                                    |
| MT-KB-09        | Windows/Linux: Ctrl+W in shell deletes a word (not Close tab)                           | Automated (#4928)    | keybindings.test.ts 'does not match close-tab for Ctrl+W' + terminalInputRouting.test.ts shell-reserved pass-through                |
| MT-KB-10        | Windows/Linux: Ctrl+B reaches tmux prefix on remote SSH session                         | Automated (#4928)    | keybindings.test.ts Ctrl+B pass-through + terminalInputRouting.test.ts shell-reserved pass-through                                  |
| MT-KB-11        | Windows/Linux: Ctrl+\ sends SIGQUIT (does not split panel)                              | Automated (#4928)    | keybindings.test.ts 'does not match split-right for Ctrl+\\' + terminalInputRouting.test.ts shell-reserved pass-through             |
| MT-KB-12        | Pass-through toggle in Settings disables shell-key forwarding                           | Automated (#4928)    | terminalInputRouting.test.ts passthrough off + useKeyboardShortcuts.test.ts 'terminal-focus pass-through'                           |
| MT-KB-13        | macOS: Cmd+F opens Monaco find in an editor tab, terminal search in a terminal tab      | Automated (#4928)    | useKeyboardShortcuts.test.ts context-aware find routing (#787)                                                                      |
| MT-KB-14        | Editor-delegation toggle reverts to global-first behavior                               | Automated (#4928)    | useKeyboardShortcuts.test.ts 'reverts to global-first behavior…' + KeyboardSettings.test.tsx                                        |
| MT-LOCAL-03     | WSL connection — no welcome banner flash                                                | Guided-manual pytest | test_guided_shells_and_tools.py::test_wsl_tab_opens_without_banner_flash                                                            |
| MT-LOCAL-05     | SSH connection — no setup command flash                                                 | Automated (#4931)    | test_output_flash_and_flood.py::test_ssh_connect_paints_no_setup_flash                                                              |
| MT-LOCAL-09     | Enter key submits commands (default CR line ending)                                     | Automated (already)  | tests/system/tests/test_enter_submits_command.py + src-tauri line_ending.rs::bare_enter_stays_cr_by_default                         |
| MT-LOCAL-08     | macOS key repeat works                                                                  | Automated (#4980)    | test_os_input_keyboard.py::test_macos_key_repeat_has_no_accent_picker                                                               |
| MT-NET-10       | Ping — live latency chart and stats                                                     | Automated (already)  | tests/system/tests/test_network_tools_live.py::test_ping_streams_stats_and_chart                                                    |
| MT-NET-11       | Ping — TCP fallback notice                                                              | Automated (this PR)  | PingPanel.live-stats.test.tsx 'shows the TCP fallback notice…' + core ping.rs                                                       |
| MT-NET-12       | Port Scanner — results stream in                                                        | Automated (already)  | test_network_tools_live.py::test_port_scan_finds_open_port                                                                          |
| MT-NET-13       | Port Scanner — large-range warning                                                      | Automated (already)  | src/components/NetworkTools/PortScannerPanel.large-scan.test.tsx (now a confirm modal)                                              |
| MT-NET-14       | DNS Lookup — A record resolution                                                        | Automated (already)  | test_network_tools_live.py::test_dns_resolves_localhost                                                                             |
| MT-NET-15       | DNS Lookup — multiple record types                                                      | Automated (this PR)  | `test_network_tools_live.py::test_dns_record_types_against_stub` + core `dns.rs` stub tests (#3692)                                 |
| MT-NET-16       | Traceroute — hops stream in                                                             | Automated (#4964)    | test_network_tools_traceroute.py::test_traceroute_hops_stream_in_and_complete (two-router Docker chain, Linux)                      |
| MT-NET-17       | HTTP Monitor — periodic checks and chart                                                | Automated (already)  | test_network_tools_live.py::test_http_monitor_check_and_chart                                                                       |
| MT-NET-18       | HTTP Monitor — sidebar monitor row                                                      | Automated (already)  | test_network_tools_live.py::test_http_monitor_shows_in_sidebar                                                                      |
| MT-NET-19       | Remote agent — network.open_ports via JSON-RPC                                          | Automated (this PR)  | `test_network_tools_agent_live.py` + agent `live_agent_tcp_tool_run_open_ports_*` (#3692)                                           |
| MT-NET-21       | Ping / HTTP Monitor — readable latency chart (uPlot)                                    | Guided-manual pytest | test_guided_shells_and_tools.py::test_latency_charts_are_readable (trace + ms read-out machine-checked, #4930)                      |
| MT-NET-22       | Traceroute / Port Scanner — error on unresolvable host (Stop works)                     | Automated (already)  | TraceroutePanel.error.test.tsx + PortScannerPanel.error.test.tsx + TraceroutePanel.footer.test.tsx                                  |
| MT-NET-20       | Port Scanner — CIDR / multi-target scan                                                 | Automated (already)  | core/src/network/port_scan.rs (CIDR / comma-list parse + per-host results)                                                          |
| MT-PORT-01      | Portable mode activates via portable.marker                                             | Automated (already)  | src-tauri/tests/portable_launch.rs (per PR) + test_portable_mode.py::TestPortableMarker (nightly)                                   |
| MT-PORT-02      | Portable mode activates via data/ directory                                             | Automated (already)  | src-tauri/tests/portable_launch.rs (per PR) + test_portable_mode.py::TestPortableDataDir (nightly)                                  |
| MT-PORT-03      | Installed mode shows no badge                                                           | Automated (already)  | PortableBadge.test.tsx + PortableModeSettings.test.tsx + portable.rs::detect_mode_at_installed_when_empty                           |
| MT-PORT-04      | Config export and import via Settings                                                   | Automated (#4122)    | test_native_dialogs.py::test_portable_export_to_directory + ::test_portable_import_from_directory                                   |
| MT-AGENT-04     | Setup commands injected into terminal                                                   | Automated (already)  | src-tauri/src/terminal/agent_install.rs::posix_plan_preserves_legacy_commands                                                       |
| MT-AGENT-07     | Connect after setup                                                                     | Automated (already)  | tests/system/tests/test_remote_agent_live.py::test_connect_shows_available_shells                                                   |
| MT-AGENT-08     | Agent reconnect: spinner overlay shown while auto-reconnecting                          | Automated (already)  | tests/system/tests/test_agent_reconnect_ui.py::test_agent_reconnect_ui_cycle                                                        |
| MT-AGENT-09     | Agent reconnect failure: error message in overlay                                       | Automated (already)  | agent_manager/tests.rs::golden_vector_agent_backoff_sequence_then_give_up + TerminalDisconnectOverlay.test.tsx                      |
| MT-AGENT-10     | Agent session auto-retries with spinner while agent is unavailable                      | Automated (already)  | terminalConnectionPlan.test.ts + TerminalConnectionOverlay(.timeout).test.tsx (stale: no longer retries indefinitely)               |
| MT-AGENT-11     | Waiting-for-agent state: session auto-starts when agent connects                        | Tracked issue        | #3686                                                                                                                               |
| MT-AGENT-12     | Agent update dialog does not hang when SSH is unresponsive                              | Automated (already)  | core/src/backends/ssh/auth.rs::connect_times_out_on_silent_server                                                                   |
| MT-AGENT-13     | Double-clicking a stopped background agent shell turns the state dot green              | Tracked issue        | #3686                                                                                                                               |
| MT-AGENT-14     | Reattaching via Active Sessions preserves scrollback buffer                             | Automated (already)  | agent local_agent_integration.rs buffer replay + Terminal.agent-reattach-scrollback.test.tsx                                        |
| MT-AGENT-15     | Build the Windows agent binary natively (MSVC)                                          | Automated (#3685)    | `agent.yml` build-windows runs `build-agents.cmd --native`, asserts exe/sidecar/summary                                             |
| MT-AGENT-16     | Reconnecting a destroyed background session restarts it (no endless loop)               | Automated (already)  | Terminal.reconnect-fresh.test.tsx + appStore.terminalReconnect.test.ts                                                              |
| MT-AGENT-17     | Reconnecting after the agent connection is destroyed re-establishes the agent           | Tracked issue        | #3686                                                                                                                               |
| MT-AGENT-18     | Deploy + install agent to a Windows host (cmd.exe default shell)                        | Automated (#3684)    | `windows-ssh-host.yml` → windows_ssh_host_tests `cmd_default_shell_deploy_install_connect_reattach`                                 |
| MT-AGENT-19     | Deploy + install agent to a Windows host (PowerShell default shell)                     | Automated (#3684)    | `windows-ssh-host.yml` → windows_ssh_host_tests `powershell_default_shell_deploy_install_connect_reattach`                          |
| MT-AGENT-20     | Connect (--stdio) to a freshly installed Windows agent                                  | Automated (#3684)    | windows_ssh_host_tests `*_deploy_install_connect_reattach` (connect leg, both shells)                                               |
| MT-AGENT-21     | Windows agent binary ships with releases                                                | Automated (already)  | .github/workflows/release-windows-smoke.yml (downloads + verifies the Windows agent)                                                |
| MT-AGENT-22     | PowerShell session through the Windows agent (ConPTY spawn / resize / teardown)         | Automated (#3685)    | agent `live_agent_tcp_windows_powershell_session_echo_resize_close_reaps_shell`                                                     |
| MT-AGENT-23     | cmd.exe session through the Windows agent (ConPTY spawn / resize / teardown)            | Automated (already)  | core local_shell.rs::windows_cmd_spawn_echo_resize_teardown (Windows CI)                                                            |
| MT-AGENT-24     | Background session on a Windows agent survives disconnect/reconnect (named-pipe daemon) | Automated (#3684)    | windows_ssh_host_tests reattach leg + local_agent_integration.rs daemon-recovery tests over named pipes                             |
| MT-AGENT-25     | File browser through a Windows agent (local filesystem, forward-slash paths)            | Automated (#3685)    | core `files/local.rs` tilde list/stat tests + read/write round-trip (Windows CI)                                                    |
| MT-AGENT-26     | SSH / Docker jump session originating from a Windows agent                              | Automated (#3684)    | `windows-ssh-host.yml` → native_sshd_agent_backends.rs `ssh_session_through_agent_round_trips_resizes_and_closes_cleanly`           |
| MT-AGENT-27     | SSH jump-host backend from a Windows-hosted agent (default key / agent auth)            | Automated (#3684)    | native_sshd_agent_backends.rs `*_authenticates_with_the_default_key` / `*_authenticates_with_the_ssh_agent`                         |
| MT-AGENT-28     | Docker backend via named pipe from a Windows-hosted agent                               | Guided-manual pytest | test_real_hardware.py::test_windows_agent_docker_container_session                                                                  |
| MT-AGENT-29     | Cancel an in-progress agent setup aborts the upload and rolls back                      | Tracked issue        | #3686                                                                                                                               |
| MT-AGENT-30     | Agent tab that drops while still spawning shows waiting/reconnecting feedback           | Tracked issue        | #3686                                                                                                                               |
| MT-SER-01       | Powerline glyphs render in SSH with agnoster                                            | Automated (#4937)    | test_native_capture_grades.py::test_nerd_font_glyphs_render_from_the_bundled_font                                                   |
| MT-SER-02       | Glyphs render on clean Windows without Nerd Font                                        | Automated (#4937)    | test_native_capture_grades.py::test_nerd_font_glyphs_render_from_the_bundled_font (Windows leg: no Nerd Font)                       |
| MT-SER-03       | Serial port not found shows descriptive error overlay                                   | Automated (already)  | core session/serial.rs error classification + TerminalConnectionOverlay.test.tsx serial not-found hint                              |
| MT-SER-04       | Serial port permission denied shows dialout hint                                        | Automated (already)  | serial.rs EACCES + permission_hint_mentions_dialout_on_linux + overlay test                                                         |
| MT-SER-06       | Serial port scan prefixes appear in Settings → General                                  | Automated (#3683)    | SerialPortSettings.test.tsx badge / per-prefix toggles + settingsRegistry Serial category                                           |
| MT-SER-07       | Disabling a prefix removes its ports from the serial dropdown                           | Automated (#3683)    | core session/serial.rs disabled-prefix tests (scan + serial2-enumerated ports)                                                      |
| MT-SER-08       | Adding a custom prefix discovers matching ports                                         | Automated (#3683)    | core serial.rs custom_prefix_discovers_matching_ports + SerialPortSettings.test.tsx delete                                          |
| MT-SER-05       | Serial port busy shows 'already in use' hint                                            | Automated (already)  | serial.rs EBUSY classification + overlay 'serial busy hint' test                                                                    |
| MT-SER-09       | Connect to a virtual serial port, echo data, and handle disconnect                      | Automated (#3682)    | tests/system/tests/test_serial.py::TestSerialLiveEcho (host socat fixture)                                                          |
| MT-SER-10       | Losing the serial/COM port flips the tab out of green and notifies                      | Automated (already)  | serial.rs::reader_drops_sender_and_closes_channel_on_fatal_error + live TestSerialLiveEcho (#3682)                                  |
| MT-SER-06 (2nd) | Per-connection line ending controls what serial sends on Enter and paste                | Automated (already)  | src-tauri session/line_ending.rs + manager/tests.rs::send_input_normalizes_to_session_line_ending + lineEndings.test.ts             |
| MT-SSH-01       | Agnoster theme renders without black rectangle                                          | Automated (#4937)    | test_native_capture_grades.py::test_agnoster_prompt_has_no_black_rectangle                                                          |
| MT-SSH-02       | Default bash prompt renders correctly                                                   | Automated (#4937)    | test_native_capture_grades.py::test_ansi_16_colours_paint_their_palette_colour / test_256_colour_swatches_paint_without_gaps        |
| MT-SSH-03       | Local shell ANSI colors unaffected                                                      | Automated (#4937)    | test_native_capture_grades.py::test_ansi_16_colours_paint_their_palette_colour / test_256_colour_swatches_paint_without_gaps        |
| MT-SSH-07       | SSH agent auth still works                                                              | Automated (#4953)    | test_ssh_agent_auth.py::test_ssh_agent_auth_connects (private ssh-agent; Linux + macOS, skipped on Windows)                         |
| MT-SSH-09       | Set up SSH agent button opens PowerShell                                                | Automated (#4932)    | test_external_app_handoffs.py::test_setup_ssh_agent_button_runs_the_agent_setup_in_a_tab                                            |
| MT-SSH-14       | Docker SSH + X11 connection works                                                       | Automated (already)  | core/tests/ssh_x11.rs::x11_forwarding_delivers_channel_to_local_server                                                              |
| MT-SSH-15       | X11 app window appears on local display                                                 | Automated (#4932)    | test_ssh.py::TestSshX11Display::test_forwarded_x11_client_opens_a_window_on_the_local_display                                       |
| MT-SSH-16       | DISPLAY variable set correctly                                                          | Automated (#3687)    | test_ssh.py::TestSshX11Display::test_x11_session_sets_forwarded_display                                                             |
| MT-SSH-18       | X11 graceful degradation without X server                                               | Automated (#3687)    | core/tests/ssh_x11.rs::x11_forwarding_degrades_gracefully_without_x_server                                                          |
| MT-SSH-23       | High values show warning/critical colors                                                | Automated (this PR)  | src/components/StatusBar/monitoringSeverity.test.ts + PerCoreCpuBars.test.tsx                                                       |
| MT-SSH-24       | Disconnect overlay view mode: browse scrollback after dismiss                           | Automated (#3687)    | test_ssh.py::TestSshServerDisconnect::test_view_mode_keeps_scrollback_and_enter_reconnects                                          |
| MT-SSH-25       | View mode: Enter reconnects, as the banner says (#7439)                                 | Automated (#3687)    | test_ssh.py::TestSshServerDisconnect::test_view_mode_keeps_scrollback_and_enter_reconnects                                          |
| MT-SSH-26       | Reconnect failure shows error details                                                   | Automated (already)  | TerminalDisconnectOverlay.test.tsx 'error (reconnect failed) state'                                                                 |
| MT-SSH-36       | Connecting overlay shown while SSH session is being established                         | Automated (already)  | TerminalConnectionOverlay.test.tsx 'renders spinner and Connecting heading…'                                                        |
| MT-SSH-37       | Failed SSH connection shows error overlay with Retry                                    | Automated (already)  | TerminalConnectionOverlay.test.tsx 'shows error box and Retry + Cancel…'                                                            |
| MT-SSH-38       | Pasting multi-line Windows text into SSH does not insert blank lines                    | Automated (already)  | src-tauri session/line_ending.rs::crlf_collapses_to_single_lf + mixed_endings_collapse_to_one_each                                  |
| MT-SSH-39       | Line-ending setting changes what Enter sends and is overridable per connection          | Automated (#3687)    | src/components/Terminal/Terminal.line-ending.test.tsx                                                                               |
| MT-SSH-40       | Unreachable SSH host fails fast and tunnel Stop is prompt while connecting              | Automated (already)  | core ssh/auth.rs::connect_times_out_on_silent_server + tunnel_manager.rs::stop_before_build_completes…                              |
| MT-SSH-41       | Jump-host connections show a hop badge with full-path tooltip                           | Automated (already)  | src/components/Sidebar/ConnectionList.jump-badge.test.tsx                                                                           |
| MT-SSH-42       | Status bar shows the hop chain for the active jump-host terminal                        | Automated (already)  | src/components/StatusBar/StatusBar.jump-host.test.tsx                                                                               |
| MT-SSH-43       | Jump-host context menu: Open Jump Host Terminal & Show Connection Path                  | Automated (already)  | src/components/Sidebar/ConnectionList.jump-menu.test.tsx                                                                            |
| MT-SSH-44       | Jump-host reconnection re-establishes the chain through the shared gateway              | Automated (#3688)    | core/tests/ssh_advanced.rs SSH-JUMP-07 + test_ssh_jump_host.py                                                                      |
| MT-SSH-45       | Cancel aborts a slow/blocked SSH connect instead of waiting the timeout                 | Automated (already)  | core ssh/auth.rs::connect_aborts_when_token_cancelled + jump_host.rs + OpenConnectionsModal.connecting.test.tsx                     |
| MT-SSH-46       | Show Connection Path popover live-probes each hop's status                              | Automated (already)  | src/components/Sidebar/ConnectionPathDialog.test.tsx                                                                                |
| MT-TAB-06       | Drag tab to edge creates new split                                                      | Automated (#4928)    | test_layout_scrollback_ui.py::test_drag_to_edge_preserves_scrollback                                                                |
| MT-TAB-07       | Drag tab between groups                                                                 | Automated (#4928)    | test_layout_scrollback_ui.py::test_drag_to_center_preserves_scrollback / test_tab_move_across_groups_preserves_scrollback           |
| MT-TAB-08       | Save to file — native dialog opens                                                      | Automated (this PR)  | TerminalRegistry.saveAndPaste.test.tsx (default name) + pytest test_native_dialogs.py::test_save_terminal_to_file_writes_the_output |
| MT-TAB-09       | Save to file — file is written                                                          | Automated (#4122)    | test_native_dialogs.py::test_save_terminal_to_file_writes_the_output                                                                |
| MT-TAB-10       | Save to file — cancel does nothing                                                      | Automated (this PR)  | TerminalRegistry.saveAndPaste.test.tsx 'writes nothing and offers no tab when the dialog is cancelled'                              |
| MT-TAB-11       | Save to file — opens the saved file in an editor tab                                    | Automated (#3693)    | src/App.openSavedFile.test.tsx 'Open opens an editor tab for the saved file'                                                        |
| MT-TAB-12       | Save to file — Cancel does not open a tab                                               | Automated (#3693)    | src/App.openSavedFile.test.tsx 'Cancel closes the dialog and leaves the tab count unchanged'                                        |
| MT-TAB-13       | Save to file — 'Ask again' off suppresses the dialog                                    | Automated (this PR)  | TerminalRegistry.saveAndPaste.test.tsx (ask-again off / on cases)                                                                   |
| MT-TAB-14       | Save to file — width-wrapped lines are saved as logical lines                           | Automated (already)  | src/utils/terminalBuffer.test.ts 'joins soft-wrapped rows back into one logical line'                                               |
| MT-TAB-16       | Drag divider resizes split panels                                                       | Automated (#3693)    | tests/system/tests/test_split_views.py::test_dragging_the_vertical_divider_resizes_left_right_panels                                |
| MT-TAB-17       | Open in editor — captures terminal output to an unsaved Monaco tab                      | Automated (#4122)    | test_native_dialogs.py::test_open_in_editor_save_as_and_unsaved_warning                                                             |
| MT-TAB-18       | Open in editor — Save As writes the buffer and clears the unsaved state                 | Automated (#4122)    | test_native_dialogs.py::test_open_in_editor_save_as_and_unsaved_warning                                                             |
| MT-TAB-19       | Open in editor — closing an unsaved capture warns before discarding                     | Automated (#4122)    | test_native_dialogs.py::test_open_in_editor_save_as_and_unsaved_warning                                                             |
| MT-UI-01        | No white flash on startup                                                               | Automated (#4937)    | test_native_paint_grades.py::test_cold_launch_paints_no_white_frame                                                                 |
| MT-UI-02        | No white transitions during startup                                                     | Automated (#4937)    | test_native_paint_grades.py::test_cold_launch_paints_no_white_frame                                                                 |
| MT-UI-03        | Dark theme restart — no white flash                                                     | Automated (#4937)    | test_native_paint_grades.py::test_cold_launch_paints_no_white_frame (Dark theme)                                                    |
| MT-UI-04        | System theme follows OS preference                                                      | Automated (already)  | src/themes/engine.test.ts 'resolves system mode to dark when OS prefers dark' (and light)                                           |
| MT-UI-05        | OS theme toggle — app switches automatically                                            | Automated (#4930)    | test_theme_grades.py::test_os_theme_toggle_switches_app_live                                                                        |
| MT-UI-09        | System theme applies immediately                                                        | Automated (already)  | engine.test.ts system mode + test_theme_layout.py::test_switching_theme_updates_state_and_css_variables                             |
| MT-UI-10        | Settings tab drag between panels                                                        | Automated (#3693)    | tests/system/tests/test_settings.py::test_settings_tab_drags_to_another_panel_keeping_its_icon                                      |
| MT-UI-11        | Vertical resize handle works                                                            | Automated (#3693)    | test_split_views.py::test_dragging_the_vertical_divider_resizes_left_right_panels (+ horizontal twin)                               |
| MT-UI-12        | 1px line between split panels                                                           | Automated (#3693)    | test_split_views.py::test_left_right_split_draws_a_1px_border_between_panels                                                        |
| MT-UI-13        | Single panel — border blends with sidebar                                               | Automated (#4930)    | test_theme_grades.py::test_single_panel_border_blends_with_sidebar                                                                  |
| MT-UI-14        | Horizontal split border                                                                 | Automated (#3693)    | test_split_views.py::test_left_right_split_draws_a_1px_border_between_panels                                                        |
| MT-UI-15        | Vertical split border                                                                   | Automated (#3693)    | test_split_views.py::test_top_bottom_split_draws_a_1px_border_between_panels                                                        |
| MT-UI-16        | No black bar at bottom of terminal                                                      | Automated (#4930)    | test_layout_grades.py::test_no_black_bar_at_terminal_bottom                                                                         |
| MT-UI-19        | App icon in dock/taskbar                                                                | Automated (#4933)    | release smokes: release-smoke-bundle-icon.sh (.icns, hicolor), release-smoke-exe-icon.ps1, lifecycle window-icon check              |
| MT-UI-26        | Right-click shows context menu by default on macOS/Linux                                | Automated (#4935)    | test_os_input_pointer.py::test_right_click_platform_default_and_quick_copy_paste                                                    |
| MT-UI-27        | Quick Copy/Paste copies selected text on right-click                                    | Automated (#4935)    | test_os_input_pointer.py::test_right_click_platform_default_and_quick_copy_paste                                                    |
| MT-UI-28        | Quick Copy/Paste pastes when no text is selected                                        | Automated (#4935)    | test_os_input_pointer.py::test_right_click_platform_default_and_quick_copy_paste                                                    |
| MT-UI-29        | Right-Click Behavior setting persists across restarts                                   | Automated (this PR)  | tests/system/tests/test_ui_state.py::test_right_click_behavior_persists_across_an_app_restart                                       |
| MT-UI-30        | Switching back to Context Menu restores right-click menu                                | Automated (#4935)    | test_os_input_pointer.py::test_right_click_platform_default_and_quick_copy_paste                                                    |
| MT-UI-31        | Box-drawing characters render without gaps                                              | Automated (#4937)    | test_native_capture_grades.py::test_box_drawing_strokes_are_continuous                                                              |
| MT-UI-32        | Zoom overlay follows panel focus switching                                              | Automated (already)  | src/store/appStore.test.ts 'follows zoom to the new panel's active tab…'                                                            |
| MT-UI-33        | Zoom overlay follows tab switching within the zoomed panel                              | Automated (already)  | appStore.test.ts 'follows zoom to any tab type when switching in the same panel'                                                    |
| MT-UI-34        | OS file drop targets the individual pane under the cursor                               | Automated (#4936)    | test_os_file_drop.py::test_drop_targets_only_the_pane_under_the_cursor                                                              |
| MT-UI-35        | Terminal right-edge scrollbar shows only when scrollback exceeds viewport               | Automated (#4930)    | test_layout_grades.py::test_vertical_scrollbar_only_with_scrollback_and_same_in_both_modes                                          |
| MT-UI-36        | Vertical scrollbar is the same in normal and horizontal-scroll modes                    | Automated (#4930)    | test_layout_grades.py::test_vertical_scrollbar_only_with_scrollback_and_same_in_both_modes                                          |
| MT-UI-37        | Open tabs and layout are restored after an app restart                                  | Automated (#3693)    | tests/system/tests/test_session_restore_ui.py::test_tabs_split_and_groups_are_restored_after_restart                                |
| MT-UI-38        | Disabling Restore Last Session starts the app fresh                                     | Automated (already)  | src/store/appStore.lastSession.test.ts + appStore.restoreMode.test.ts                                                               |
| MT-UI-39        | Disconnect overlay explains the exit cause and suppresses for user kills                | Automated (already)  | src/components/Terminal/TerminalDisconnectOverlay.test.tsx (+ .exitInfo.test.tsx)                                                   |

</details>

### Per-feature walkthrough triage (#3695)

Until #3695 this section also carried **107 per-feature prose walkthroughs**
(one heading per PR, about 3,200 lines). They were PR-verification notes, not
part of the release gate. Each was triaged with the #3681 rules and removed:

| Decision                                                                 | Walkthroughs |
| ------------------------------------------------------------------------ | -----------: |
| Automated already: deleted, pointer below                                |           20 |
| Partly automated; the automatable rest is tracked by a follow-up issue   |           42 |
| Partly automated; the genuinely manual rest is on the release gate       |           20 |
| Partly automated; automatable gaps tracked and a manual rest on the gate |           25 |
| **Total before → after**                                                 |  **107 → 0** |

- **Release gate.** The genuinely manual residue (OS-native windows and dialogs,
  real hardware or hosts, visual paint) became **40 new `release_gate: true`
  YAML items**, since ported to guided-manual pytests (#919; see the
  [checklist](#release-gating-manual-checklist)). Two residues were
  already walked by guided tests in `test_external_app.py`; five colour/legibility
  checks were merged into MT-UI-40, and duplicate shell-integration steps into
  MT-SHI-05/06.
- **Follow-up issues (automatable gaps).** #4004 (remote desktop), #4005 (SSH
  fixtures: agent forwarding, keyboard-interactive, macOS tunnels, X11), #4006
  (FTP/FTPS/symlink fixtures, monitoring fault injection), #4007 (file-browser
  journeys, editor permission flows), #4008 (live WSL on the Windows lane), #4009
  (agent update journeys), #4010 (external spawn, shell-integration CLI), #4011
  (app: log redaction, install smokes, CSP, guided dialogs), #4012 (persistence
  across restart), #4013 (UI vitest/bridge gaps); existing issues #3685, #3691
  and #3692 took the rest.
- **New manual steps are guided-manual pytests, not prose.** A PR whose test
  plan has a step that cannot be automated adds a `@pytest.mark.manual` test in
  `tests/system/tests/` (harness-driven setup, then a short operator prompt); an
  automatable gap gets a follow-up issue instead. No count needs updating. Do
  not add a walkthrough heading here.

<details>
<summary>Triage list: every former walkthrough → decision → pointer, issue or gate item</summary>

- **Dark theme renders the modern design-system palette (UI-001)** — Automated + Release gate. src/themes/darkTokenParity.test.ts (every dark.ts token equals its variables.css :root value; index.html pre-paint, bgPrimary and --bg-primary are #0f1117); src/themes/contrast.test.ts 'theme text contrast (WCAG 2.2 AA)' (muted/secondary text legibility); src/themes/themes.test.ts 'darkTheme' / 'lightTheme' (key completeness, light differs from dark) · gate: MT-UI-40
- **Scrollbars are persistently visible on all platforms (#3144)** — Automated + Release gate. src/styles/tokenDiscipline.test.ts 'persistent scrollbar (#3144)' › 'shows the webkit thumb at rest via the token, not transparent'; src/styles/tokenDiscipline.test.ts 'persistent scrollbar (#3144)' › 'shows the Firefox thumb at rest and drops the host-hover reveal'; … · gate: MT-UI-41
- **Multi-window journeys — automated (#1900, #1903, #1925; TIN-014 #3720)** — Automated. tests/system/tests/test_multi_window.py::TestMultiWindow::test_new_window_opens_an_addressable_second_window; tests/system/tests/test_multi_window.py::TestMultiWindow::test_closing_an_empty_window_needs_no_decision; …
- **VNC VeNCrypt / TLS authentication (#1714)** — Automated. core/tests/vnc.rs::vnc_06_vencrypt_insecure_connect_and_decode; core/tests/vnc.rs::vnc_07_vencrypt_custom_ca_connect_and_decode; core/tests/vnc.rs::vnc_14_vencrypt_system_trust_rejects_self_signed_cert; core/tests/vnc.rs::vnc_15_vencrypt_x509plain_connect_and_decode; core/tests/vnc.rs::vnc_16_vencrypt_x509plain_wrong_password_rejected
- **RDP via the IronRDP sidecar (#1747)** — Automated + Release gate. tests/system/tests/test_rdp.py (editor-created connection → active tab, canvas paints the session, click + key reach the X server, cert prompt, dynamic/fixed resolution, reconnect, could-not-connect / authentication-failed overlays); core/tests/rdp.rs::rdp_01_connect_and_first_frame; core/tests/rdp.rs::rdp_08_nla_connect_and_first_frame; core/tests/rdp.rs::rdp_12_pointer_and_keyboard_input_reach_the_server; core/src/backends/rdp_sidecar/mod.rs::missing_helper_yields_actionable_launch_error; … · gate: MT-RD-01
- **Fixed resolution and color depth (#3460, PROD-026)** — Automated. core/tests/rdp.rs::rdp_02_fixed_resolution; core/tests/rdp.rs::rdp_03_dynamic_resize; …
- **Multi-monitor sessions (#3696)** — Automated + Release gate. core/tests/rdp.rs::rdp_09_multi_monitor_layout; core/tests/vnc.rs::vnc_11_multi_monitor_layout / vnc_12_multi_monitor_degrades_to_the_server_layout; … · gate: MT-RD-02
- **Drive redirection (RDPDR, #1757)** — Automated + Release gate. core/tests/rdp.rs::rdp_15_drive_redirection_serves_only_the_shared_folder (live through xrdp's FUSE mount: list/read/write/rename/mkdir/delete land in the shared folder, symlinks out of the share refused, no drive announced by default, #4086); rdp-sidecar/src/drive.rs (15 unit tests: filesystem backend + sandbox against a temp dir); core/src/backends/rdp_sidecar/config.rs::drive_redirection_resolves_an_existing_directory · gate: MT-RD-03
- **Audio output redirection (rdpsnd, #1764)** — Automated + Release gate. rdp-sidecar/src/audio.rs (unit tests: PCM decode, format advertisement, playback restart after a channel close); rdp-sidecar/src/linux_alsa_audio_tests.rs (headless Linux: a full RDPSND session played into the ALSA `null` PCM, and silence with no device, #6293); rdp-sidecar/src/rdpsnd_fork_tests.rs; core/tests/rdp.rs::rdp_10_audio_redirection_on_headless_host_still_connects; core/tests/rdp.rs::rdp_11_audio_redirection_off_by_default · gate: MT-RD-04
- **Clipboard file transfer (CLIPRDR, #1765 receive / #1778 serve)** — Automated + Release gate. core/tests/rdp.rs::rdp_14_remote_clipboard_files_are_listed_and_fetched_on_paste (live receive: list + on-paste fetch, same-name + non-ASCII files, off by default, server without file streams); core/tests/rdp.rs::rdp_16_shared_folder_files_are_served_to_the_server (live serve: a server paste lists the shared folder under `thinclient_drives/.clipboard` and reads each file over CLIPRDR file streams, a multi-range file intact, the subfolder offered as a tree; view-only and default offer nothing, #4086); rdp-sidecar/src/clipboard.rs (unit tests: sandboxing, size/range serving, name dedup/skip rules, view-only no-offer, file offer deferred until the channel is ready) · gate: MT-RD-05
- **Clipboard images (CLIPRDR `CF_DIB`, PROD-021 / #3469)** — Automated + Release gate. core/tests/rdp.rs::rdp_13_clipboard_image_round_trips_both_ways (live, both ways); core/src/connection/clipboard_dib.rs + clipboard_image.rs (DIB↔RGBA, size caps); rdp-sidecar/src/clipboard_image_tests.rs; … ; >32 MiB cap (#4088): src-tauri/src/commands/remote_desktop_image_tests.rs::an_over_cap_host_image_returns_the_cap_error_and_sends_nothing + src/components/RemoteDesktop/RemoteDesktopClipboardImage.test.tsx (error toast) · gate: MT-RD-06
- **Delayed-render paste to the host OS clipboard (macOS, #1804)** — Automated + Release gate. src-tauri/src/macos_clipboard.rs (selection/index unit tests); src-tauri graphical_manager unit tests; src/components/RemoteDesktop/RemoteDesktopTab.clipboardFiles.test.tsx (Remote files panel + 'N file(s) ready' toast) · gate: MT-RD-07
- **Delayed-render paste to the host OS clipboard (Windows, #1814)** — Automated + Release gate. src-tauri/src/windows_clipboard.rs (CF_HDROP builder round-trip, pasteable-index selection); src-tauri graphical_manager unit tests; src/components/RemoteDesktop/RemoteDesktopTab.clipboardFiles.test.tsx · gate: MT-RD-08
- **Delayed-render paste to the host OS clipboard (Linux X11 + Wayland, #1815/#1847)** — Automated + Release gate. src-tauri/src/linux_clipboard/x11.rs::tests::xvfb_paste_fetches_on_demand_and_serves_file_uris (live X11 under a private Xvfb, read back with xclip: no fetch on copy or TARGETS, uri-list + gnome/mate pastes fetch on demand, non-ASCII name URI-encoded, unadvertised target refused; per-PR on the ubuntu leg, #4087); src-tauri/src/linux_clipboard/wayland.rs::tests::headless_sway_paste_fetches_on_demand_and_serves_file_uris (live native Wayland under a private headless sway over wlr-data-control, read back with wl-paste: no fetch on copy or type listing, uri-list + gnome pastes fetch on demand, non-ASCII name URI-encoded, unoffered type not served; per-PR on the ubuntu leg, #4004); src-tauri/src/linux_clipboard/mod.rs + wayland.rs (index selection, file:// URI encoding, uri-list/gnome/mate formatting, MIME mapping, session detection); src/components/RemoteDesktop/RemoteDesktopTab.clipboardFiles.test.tsx · gate: MT-RD-09
- **Deferred agent update (apply on last disconnect) (#1352)** — Automated. tests/system/tests/test_agent_update_real_swap_live.py::TestAgentUpdateRealSwapLive::test_apply_now_then_last_tab_close_really_swaps_and_reattaches (full app: Apply Now deferred while busy → last tab closed → real signed binary swap → reconnect shows the version badge and re-attaches the background session, #4083); agent/tests/self_update_integration.rs::active_shell_session_is_never_interrupted / active_docker_session_is_never_interrupted; agent/tests/self_update_integration.rs::deferred_strategy_auto_applies_on_idle_and_comes_back; …
- **Backend-driven agent reconnect across a prolonged transport drop (#2476/#2512)** — Automated. tests/system/tests/test_agent_reconnect_ui.py::TestAgentReconnectUi::test_agent_reconnect_ui_cycle; src/components/Terminal/TerminalDisconnectOverlay.projection.test.tsx; …
- **Layout GUI-smoke — live terminal scrollback survives a structural op (#2561)** — Automated. src/components/Terminal/TerminalView.layout-scrollback.test.tsx 'TerminalHost — a layout op preserves live terminal scrollback (#2561)'; src/store/appStore.layoutBridge.test.ts 'E2 — tab id preservation (no live-terminal remount)'; …
- **Coordinated desktop-push Update deploy (#1616)** — Automated + Tracked. agent/src/update/coordinate.rs::peers_that_disconnect_release_the_update_early / a_peer_that_never_leaves_does_not_block_the_update / the_broadcast_carries_the_notification_verbatim / the_documented_window_is_the_issues_ten_seconds; agent/tests/self_update_integration.rs::coordinated_strategy_stages_without_applying; agent/tests/self_update_integration.rs::coordinated_push_notifies_every_peer_and_applies_after_the_window (three live workers on one host: both peers notified, nothing applies inside the window while a peer stays, the shell survives, both reconnect to the new binary); … · gaps: #3685
- **Command palette (#1484)** — Automated. src/components/CommandPalette/CommandPalette.shortcut.test.tsx (Cmd+P / Ctrl+Shift+P open the palette, bare Ctrl+P does not; Cmd+Shift+P also opens it on macOS, also from a focused terminal, #5084); src/components/CommandPalette/CommandPalette.test.tsx 'shows the command's effective accelerator on its row (#4013)' / 'shows the connection-type badge on a saved connection's row (#4013)'; CommandPalette.test.tsx 'ranks a fuzzy-matched command to the top'; …
- **FTP insecure-connection warning & editor behaviors (#1338)** — Automated. src/components/DynamicForm/ConnectionSettingsForm.ftp.test.tsx 'shows the TLS warning notice only when tlsMode is none'; src/components/DynamicForm/ConnectionSettingsForm.ftp.test.tsx 'hides the TLS warning notice for FTPS'; …
- **Toast close button — light/dark rendering (#1504)** — Automated + Release gate. src/components/ui/Toast/ToastProvider.test.tsx 'renders the close button on a %s toast (#4013)' (success/error/info), 'renders no close button on a loading toast (#4013)', 'dismisses the toast when %s is pressed on the focused close button (#4013)' (Enter/Space); ToastProvider.test.tsx 'dismisses the toast immediately when the close button is clicked' · gate: MT-UI-40
- **Credential vault export / import (PROD-063, #3432)** — Automated + Tracked + Release gate. src-tauri/src/credential/vault/tests.rs::round_trip_export_then_import_into_empty_store; src-tauri/src/credential/vault/tests.rs::no_plaintext_reaches_disk_during_export_and_import; …; tests/system/tests/test_native_dialogs.py::test_credential_vault_export_import_round_trip (integration lane, native dialogs stubbed #4122, walks MT-CRED-10: sealed file, wrong passphrase refused, preview, apply, then a changed shared secret is flagged as differing, imported with Replace, and a re-preview shows the exported secret is back, #4076; green on Linux, macOS and Windows in develop nightly 38881548571)
- **Shared named credentials (#3557, PROD-065)** — Automated. src-tauri/src/credential/named/restart_tests.rs::two_connections_share_one_credential_across_restart_lock_rotate_and_delete (two connections, restart, lock/unlock, rotate to wrong and back, delete refused); src-tauri/src/credential/named/tests.rs::create_stores_secret_under_named_owner_and_lists_metadata; src-tauri/src/credential/named/tests.rs::rotate_changes_the_secret_for_every_reference; …
- **OS re-authentication and biometric unlock (#3433, PROD-064)** — Automated. src-tauri/src/credential/vault/tests.rs::keychain_export_prompts_every_time_without_caching; src-tauri/src/credential/vault/tests.rs::keychain_export_refused_when_os_verification_cancelled_or_failed; …
- **macOS — keychain export (Touch ID or login password)** — Automated + Release gate. src-tauri/src/credential/vault/tests.rs::keychain_export_allowed_after_successful_os_verification; src-tauri/src/credential/vault/tests.rs::keychain_export_prompts_every_time_without_caching; … · gate: MT-CRED-11
- **macOS — biometric unlock (Touch ID only)** — Automated + Release gate. src-tauri/src/credential/biometric_unlock_tests.rs::enable_then_unlock_round_trip; src-tauri/src/credential/biometric_unlock_tests.rs::enable_requires_the_correct_master_password_before_prompting; … · gate: MT-CRED-12
- **Windows — keychain export and biometric unlock (Windows Hello)** — Automated + Release gate. src-tauri/src/credential/vault/tests.rs::keychain_export_refused_when_os_verification_unavailable; src-tauri/src/credential/biometric_unlock_tests.rs::enable_then_unlock_round_trip; … · gate: MT-CRED-13
- **OS-enforced biometric unlock key (#3534)** — Automated + Release gate. src-tauri/src/credential/biometric_unlock_hw_tests.rs::macos_shaped_protector_verifies_first_then_creates_and_unlock_skips_the_app_prompt; src-tauri/src/credential/biometric_unlock_hw_tests.rs::windows_shaped_protector_lets_hello_replace_the_separate_verification; src-tauri/src/credential/biometric_unlock_hw_tests.rs::unavailable_protector_falls_back_to_the_app_enforced_key; src-tauri/src/credential/biometric_unlock_hw_tests.rs::legacy_enrollment_is_upgraded_on_the_next_successful_unlock; src-tauri/src/credential/hw_key/macos.rs::unsigned_binary_probe_reports_missing_entitlement (`--ignored`, real keychain, no prompt); … · gate: MT-CRED-15, MT-CRED-16
- **Linux — keychain export via polkit (#3535)** — Automated + Release gate. src-tauri/src/credential/os_auth/polkit.rs::authorized_is_the_only_success; src-tauri/src/credential/os_auth/polkit.rs::dismissed_dialog_is_cancelled; … · gate: MT-CRED-14
- **Unified backup and restore (PROD-068, #3509)** — Automated. src-tauri/src/backup/tests_restart.rs::restore_after_restart_brings_back_connections_macro_theme_and_saved_password (staged restore, restart, read back through the real stores); src-tauri/src/backup/tests.rs::round_trip_every_section_encrypted; src-tauri/src/backup/tests.rs::preview_counts_new_and_conflicting_items; …; tests/system/tests/test_backup_restore.py::TestBackupRestore::test_backup_and_restore_bring_back_a_connection_and_the_theme (integration lane, native dialogs stubbed #4122: sealed backup, delete + theme change, restore, the app's own restart followed by the harness; was MT-APP-01, #4127)
- **Backup of trusted host keys and plugins (#3515)** — Automated. src-tauri/src/backup/tests_restart.rs::restored_host_key_and_plugins_after_restart_connect_without_a_prompt (host-key verifier trusts the restored key with no prompt; plugin manager lists the restored plugin); src-tauri/src/backup/tests_trust.rs::trust_stores_round_trip_and_load_in_the_real_stores; src-tauri/src/backup/tests_trust.rs::merge_is_a_union_that_keeps_existing_keys_on_conflict; …
- **Zoomed tab repaints terminal content immediately (#1823)** — Automated + Release gate. src/components/Terminal/TerminalRegistry.test.tsx 'fits the addon and forces a full viewport repaint so reparented content shows'; src/components/Terminal/TerminalRegistry.test.tsx 'fits once the container is laid out at a sane size' · gate: MT-UI-42
- **OSC 133 command marks: gutter marks and prompt jumps (#3415)** — Automated + Release gate. tests/system/tests/test_terminal_command_marks.py::TestTerminalCommandMarks::test_marks_record_exit_codes_and_copy_exact_output[bash/zsh] (real shell: exit codes 0/1, Copy Last Command Output is exactly the seq output) / test_sh_records_no_marks; core/src/backends/local_shell_osc133_tests.rs (real bash/zsh PTY emit C … D;exit around the output, sh emits none); src/services/commandMarks.real-shell.test.ts (captured bash/zsh streams through real xterm); src/services/commandMarks.test.ts 'tracks a full A/B/C/D cycle with its exit code and output lines' / 'jumps back through prompts from the bottom, then forward again'; … · gate: MT-UI-43
- **Terminal output stays in order under scrolling output (#1849)** — Automated + Release gate. src/components/Terminal/Terminal.output-repaint.test.tsx 'forces a full-viewport refresh after appended output'; src/components/Terminal/Terminal.output-repaint.test.tsx 'still refreshes when the user has scrolled up (stale rows stay correct)'; tests/system/tests/test_windows_shells.py::test_cmd_output_paints_in_order (MT-LOCAL-30, live on Windows, #4931)
- **Terminal inline images render (SIXEL / iTerm2, PROD-057, PR #3442)** — Automated + Release gate. tests/system/tests/test_terminal_inline_images.py::TestTerminalInlineImages::test_sixel_and_iterm2_images_are_stored_without_escape_noise / test_setting_off_stores_nothing_and_prints_no_noise / test_reconnect_keeps_the_text_around_images; src/components/Terminal/inlineImages.real-addon.test.ts (real addon: SIXEL + iTerm2 stored, no escape noise, setting off stores none, reconnect snapshot keeps text only); src/components/Terminal/Terminal.inline-images.test.tsx 'loads the image addon by default with the conservative memory limits' / 'toggles the addon live when the setting changes'; … · gate: MT-UI-44
- **Shipped CSP: no violations in the editor, terminal and plugin UI (WA-CI-035, #3627)** — Automated + Tracked. src/security/cspConfig.test.ts 'carries only allow-listed directives and sources'; src/security/cspConfig.test.ts 'allows exactly this platform's plugin origin in script-src (#2266/#3627)'; …; tests/system/tests/test_csp.py (integration lane on Linux, macOS and Windows: Shiki-highlighted editor, SIXEL image, clock-widget JS plugin, each with zero violations; all 7 tests, both SIXEL paths included, green on all three OSes in the develop nightly 38881548571 (Linux job 116909259411, Windows 116909259340) and develop run 38865336234, #4076. The SIXEL image is printed twice: from a local shell and over a loopback Telnet session (#4076). On Windows the local shell runs on the sideloaded ConPTY host, because the inbox ConPTY drops a SIXEL DCS, #4121/#4129); scripts/internal/release-smoke-app-lifecycle.sh / .ps1 in the release install smokes (the shipped app's log holds no `[csp] violation:` line, which the CSP reporter logs at WARN, #4933; was MT-APP-02)
- **Browse Plugins and Install from URL (PROD-048, #3715)** — Automated. src-tauri/src/commands/plugin_fetch_tests.rs::strict_fetch_refuses_plain_http_before_any_request; src-tauri/src/commands/plugin_fetch_tests.rs::download_verified_stores_only_a_matching_file; …; tests/system/tests/test_plugin_discovery_https.py (nightly integration lane on every OS, real HTTPS to GitHub: the default index loads and lists its entries, and Install from URL with a pinned package + SHA-256 shows the untrusted banner and installs only after confirming; was MT-APP-03, #4961)
- **Right-click paste inserts the clipboard exactly once (Windows/WebView2, #2595)** — Automated + Release gate. src/components/Terminal/Terminal.native-paste.test.tsx 'does NOT let a native textarea paste reach onData/sendInput'; src/components/Terminal/Terminal.native-paste.test.tsx 'still forwards ordinary typed input via onData'; … · gate: MT-NIN-30
- **Connections sidebar renders fully on first paint (#1828)** — Automated + Release gate. src/hooks/useSectionResize.test.tsx 'never yields a hole or short array on the render where the count grows'; src/hooks/useSectionResize.test.tsx 'returns one flex value per expanded section on the initial render'; … · gate: MT-UI-45
- **Agent binary SHA-256 checksums (release dry-run, #1350)** — Automated. scripts/internal/check-script-headless.sh 'checksum sidecar' section (Shell Script Quality job: runs build-agents.sh's own write_checksum / verify_checksum_sidecars on a dummy binary, checks the format and sha256sum -c, #4011); .github/workflows/code-quality.yml cmd-scripts-windows (the same for build-agents.cmd's PowerShell line, #4032); .github/workflows/release.yml 'Verify expected asset set and release notes' (every agent asset + .sha256 + .sig must exist); .github/workflows/release.yml agent-binaries-\* jobs (sha256sum -c on each sidecar before signing); …
- **Keyboard-shortcuts menu discoverability (#1353)** — Automated. src/components/ActivityBar/ActivityBar.shortcuts.test.tsx 'offers a Keyboard shortcuts item that opens the shortcuts overlay'; src/components/ActivityBar/ActivityBar.shortcuts.test.tsx 'renders the show-shortcuts accelerator on the Keyboard Shortcuts row'; …
- **Docker/Podman directory-mount container spawn — Podman variant (#1372)** — Automated. core/tests/docker_spawn.rs::docker_spawn_mounts_directory_and_opens_cd_to_mount; core/tests/docker_spawn.rs::podman_spawn_mounts_directory_and_opens_cd_to_mount (both run in .github/workflows/integration-fixtures.yml on ubuntu — Docker under TERMIHUB_REQUIRE_DOCKER, Podman against the runner's rootless API socket under TERMIHUB_REQUIRE_PODMAN: /workspace cwd, marker file visible, container left exited)
- **Container spawn opens a Spawned Docker tab (frontend consumption, #1446)** — Automated. tests/system/tests/test_external_spawn.py::TestExternalContainerSpawn::test_container_spawn_opens_a_spawned_docker_tab (live `termiHub spawn --container-image alpine:3` into the running app: Spawned tab + badge + toast, `/workspace` cwd, marker file visible; skips without Docker/Podman, #4010); src/hooks/useSpawnRequests.test.ts 'opens a Docker tab with the resolved settings and title, marked spawned'; src/hooks/useSpawnRequests.test.ts 'shows a confirmation toast on a successful spawn'; …
- **Session Picker dialog (SI-3, #1366)** — Automated + Release gate. tests/system/tests/test_external_spawn.py::TestSpawnPicker (live `termiHub spawn --pick`: opens with no session, shells match the local-connection list, non-default shell opens cd'd, Cancel/ESC/scrim close, #4010); tests/system/tests/test_external_spawn.py::TestWslSpawnGrades::test_picker_lists_every_distro_and_opens_the_picked_one (wsl-live lane, two real distributions: every distro listed, the picked non-default one opens at the /mnt/ path, #4962); tests/system/tests/test_external_spawn.py::TestExternalContainerSpawn::test_picker_container_pick_bind_mounts_the_folder (Docker/Podman bind-mount pick); src/components/Spawn/SpawnPicker.test.tsx 'renders a row per detected shell and shows the resolved path'; src/components/Spawn/SpawnPicker.test.tsx 'omits the WSL section when no distributions exist (every non-Windows host)'; … · gate: MT-SHI-01
- **External local/WSL/SSH spawn opens a shell tab (frontend consumption, #1365)** — Automated + Release gate. tests/system/tests/test_external_spawn.py::TestExternalLocalSpawn (live `termiHub spawn --location` dir/file/missing: title, Spawned badge, toast, `pwd`) / TestExternalSpawnColdStart (app launched as `spawn`, #4010); src-tauri/src/spawn/handler.rs::existing_directory_resolves_to_itself; src-tauri/src/spawn/handler.rs::existing_file_resolves_to_parent_directory; … · gate: MT-SHI-02
- **External WSL/SSH spawn opens its real backend (#1511)** — Automated + Release gate. tests/system/tests/test_external_spawn.py::TestExternalSshSpawn (live `termiHub spawn --kind ssh --connection <id> --location /tmp` against the Docker SSH fixture: tab connects, post-connect `pwd`; unknown id → error toast + no tab, #4010); tests/system/tests/test_external_spawn.py::TestWslSpawnGrades::test_wsl_spawn_opens_default_then_saved_connection_distro (wsl-live lane: `--kind wsl` opens the default distro at /mnt/c/…, `--connection` of a saved WSL connection opens its distro, #4962); src-tauri/src/commands/spawn.rs::wsl_spawn_uses_default_distro_and_mount_path; src-tauri/src/commands/spawn.rs::wsl_spawn_prefers_saved_connection_distribution; … · gate: MT-SHI-03
- **Spawned container grouping survives tab close (#1466)** — Automated. src/components/OpenConnections/OpenConnectionsModal.spawned.test.tsx 'lists the spawned container in its own section'; src/components/OpenConnections/OpenConnectionsModal.spawned.test.tsx 'does not double-list the spawned session under Local Sessions'; …
- **Shell-integration registration — per-OS file-manager entries (SI-5/6/7)** — Automated + Tracked + Release gate. src-tauri/src/spawn/registry.rs::install_writes_three_key_families_with_correct_command_lines (windows); src-tauri/src/spawn/registry.rs::extended_entry_carries_extended_value (windows); src-tauri/src/commands/shell_integration.rs::registered_at_a_moved_exe_is_stale / moved_portable_exe_is_stale_but_flagged_portable (staleness + portable exemption); scripts/internal/shell-integration-cli-smoke.sh (Linux, build.yml) and scripts/internal/shell-integration-cli-smoke.ps1 (Windows, code-quality.yml Run Tests) — CLI install/uninstall exit 0 with no elevation; src-tauri/tests/shell_integration_moved_binary.rs (macOS + Linux, per PR: register, move the binary, reinstall repoints every surface); tests/system/tests/test_shell_integration_moved.py (nightly: stale badge + banner for a moved installed binary, Reinstall clears it); tests/system/tests/test_shell_integration_artifacts.py (nightly: the per-OS artifacts Install writes and Uninstall removes, foreign entries kept, #4963); tests/system/tests/test_portable_mode.py::TestPortableMarker::test_moved_portable_binary_shows_no_stale_banner (portable exemption); … · gate: MT-SHI-04, MT-SHI-05, MT-SHI-06
- **Native-dialog → Modal migration (#1348)** — Automated + Tracked + Release gate. src/components/Sidebar/FileBrowser.rename.test.tsx 'starts an inline edit on F2 with the base name pre-selected'; src/components/Sidebar/FileBrowser.rename.test.tsx 'commits the rename via the backend on Enter'; tests/system/tests/test_file_browser_local.py::TestFileBrowserLocal::test_multi_delete_continues_past_an_entry_that_cannot_be_deleted (live: Ctrl/Cmd+A → Delete (3 items) with one undeletable folder removes the other two, #4007); … · gate: MT-FB-30
- **File browser rename / new-file / new-folder / copy feedback (#1399)** — Automated. src/components/Sidebar/FileBrowser.actionfeedback.test.tsx 'shows a success toast when a new folder is created'; src/components/Sidebar/FileBrowser.actionfeedback.test.tsx 'shows an error toast when new folder creation fails'; …
- **File browser drag-to-move (#3454, PROD-006)** — Automated. src/components/Sidebar/FileBrowser.drag-move.test.tsx 'moves a file dropped on a folder with a single rename (no copy)'; src/components/Sidebar/FileBrowser.drag-move.test.tsx 'copies instead when Alt/Option is held'; src/components/Sidebar/FileBrowser.drag-gesture.test.tsx (the same four journeys through the real dnd-kit sensor + bridge `dragTo`, #4007); tests/system/tests/test_file_browser_local.py::TestFileBrowserLocal::test_dragging_a_file_onto_a_folder_moves_it (live pointer drag: hovered folder row highlighted valid + "Move" chip mid-drag, file moves on disk, #4007) / test_dropping_a_file_on_a_breadcrumb_moves_it_up / test_dropping_a_folder_on_itself_is_refused (row marked invalid, nothing moves) / test_alt_dragging_a_file_onto_a_folder_copies_it ("Copy" chip, source stays); tests/system/tests/test_file_browser_drag_sftp_live.py::TestFileBrowserDragSftpLive (live ssh-password: SFTP drag is a server-side rename — new path, old gone, same inode, #4007); …
- **Dual-pane transfer view (#3558, PROD-007)** — Automated + Tracked. src/components/TransferView/TransferView.test.tsx 'lists the local home and the remote session side by side'; src/components/TransferView/TransferView.test.tsx 'copies the local selection to the remote folder'; tests/system/tests/test_transfer_view_live.py::TestTransferViewLive (live ssh-password: → upload lands on the host byte for byte, remote nested folder dragged onto the local pane copies its tree, a cancelled 2 GiB upload settles on cancelled short of full size, closing the SSH tab then re-picking another remote browses it, #4007); …
- **Remote → local paste in the file browser (#3563)** — Automated + Tracked. src/hooks/useFileMoveTransfer.test.ts 'pastes a remote clipboard into a local folder after a conflict check (#3563)'; src/hooks/useFileMoveTransfer.test.ts 'confirms a name clash before a remote → local paste'; tests/system/tests/test_file_browser_remote_to_local.py::TestFileBrowserRemoteToLocal::test_copied_remote_file_pastes_into_a_local_folder (live: SFTP Copy → local Paste lands the file byte for byte, #4007) / test_copied_remote_folder_pastes_its_nested_tree_locally / test_pasting_over_an_existing_local_file_asks_before_replacing (Cancel keeps the local file, Paste and Replace overwrites it); tests/system/tests/test_file_browser_remote_to_local.py::TestAgentFileBrowserRemoteToLocal (live remote-agent: the same three journeys from the session browser of a deployed-agent shell, #4007); …
- **File browser drag-out to the OS file manager (#3457)** — Automated + Release gate. src/components/Sidebar/FileBrowserDndProvider.dragout.test.tsx 'reports the dragged rows once when the pointer leaves the window'; src/hooks/useFileDragOut.test.ts 'starts the native drag with the real paths and ends the in-app drag'; … · gate: MT-FB-31
- **Network Tools shared field validation (#1381)** — Automated. src/components/NetworkTools/PingPanel.host-validation.test.tsx 'renders the host through the shared field and flags it inline once cleared'; src/components/NetworkTools/PingPanel.host-validation.test.tsx 'blocks Start when the host is empty'; …
- **Embedded-server delete confirmation (#1393)** — Automated. src-tauri/src/embedded_servers/server_manager_delete_tests.rs::deleting_a_running_http_server_closes_its_port (real listener; also FTP, and other servers keep running); src/components/ServicesSidebar/ServicesSidebar.file-server-delete.test.tsx 'does not delete until the user confirms'; src/components/ServicesSidebar/ServicesSidebar.file-server-delete.test.tsx 'leaves the server untouched when the user cancels'; …
- **Embedded-server delete backend-failure toast (#1427)** — Automated. src/components/ServicesSidebar/ServicesSidebar.file-server-delete.test.tsx 'shows an error toast and keeps the server when the backend delete fails'
- **Remote-agent update-strategy settings persist (#1354)** — Automated. src/components/DynamicForm/agentSchema.updateStrategy.test.ts 'exposes an updateStrategy select with only the active options (no deferred)'; src/components/DynamicForm/agentSchema.updateStrategy.test.ts 'does NOT expose the non-functional allowSelfUpdate toggle (WA-FE-002)'; …
- **Connected-host update guard + Update dialog (#1349)** — Automated. agent/tests/self_update_integration.rs::forced_update_notifies_the_other_desktop_which_reconnects_to_the_new_binary (two live workers on one host: A lists B, A's update notifies B, the forced apply swaps the binary, B reconnects to it and re-attaches its session); src/components/Sidebar/UpdateAgentDialog.test.tsx 'renders installed and available versions'; src/components/Sidebar/UpdateAgentDialog.test.tsx 'renders the other-hosts warning listing connected hosts when non-empty'; …
- **Guided Git for Windows install (#1672)** — Automated + Release gate. src/components/ConnectionEditor/ConnectionEditor.gitbash-setup.test.tsx 'offers the setup affordance on Windows when no Unix shell is detected'; src/components/ConnectionEditor/ConnectionEditor.gitbash-setup.test.tsx 'hides the affordance once a Unix shell (Git Bash) is present'; … · gate: MT-LOCAL-31
- **Windows Explorer context-menu registration (#1368)** — Automated. src-tauri/src/spawn/registry.rs::install_writes_three_key_families_with_correct_command_lines (windows); src-tauri/src/spawn/registry.rs::only_selected_target_families_are_written (windows); scripts/internal/shell-integration-cli-smoke.ps1 (code-quality.yml Windows Run Tests: `termiHub.exe install-shell-integration` prints 'Shell integration installed.', exits 0, writes HKCU only; uninstall removes it); …
- **Linux file-manager detection in Shell Integration settings (#1397)** — Automated. src-tauri/src/spawn/registry.rs::nautilus_version_extracted; src-tauri/src/spawn/registry.rs::detect_finds_binaries_on_the_search_path_with_versions / live_detect_file_managers_reports_the_linux_managers (linux; fake binaries on a private search path + the live entry point on the ubuntu runner); src/components/Settings/ShellIntegrationSettings.test.tsx 'shows the detected name and version for each detected manager' / 'shows not detected for a manager reported absent or missing from the status'; …
- **macOS app-level Services provider (#1409)** — Automated + Release gate. src-tauri/src/macos_services.rs::maps_each_path_to_a_location_only_request; src-tauri/src/macos_services.rs::trims_paths_and_drops_blank_entries; … · gate: MT-SHI-05
- **Agent GitHub self-update (opt-in, #1355)** — Automated. src-tauri/src/terminal/backend.rs::agent_exec_command_omits_self_update_flag_by_default; src-tauri/src/terminal/backend.rs::agent_exec_command_appends_self_update_flag_when_enabled; …
- **Agent self-update auto-apply on idle (#1401)** — Automated. agent/tests/self_update_integration.rs::idle_auto_apply_keeps_the_hosts_persistent_sessions (a persistent shell survives the idle swap + re-exec and re-attaches); src-tauri/src/terminal/backend.rs::agent_exec_command_passes_configured_update_strategy; agent/src/main.rs::update_strategy_parses_from_flag; …
- **Agent version + update-state badge — light/dark colors (#1347)** — Automated + Release gate. src/components/StatusBar/StatusBar.agent-updates.test.tsx ('N agents · M updates available' label + tooltip, click opens Connections); src/components/AgentVersionBadge/AgentVersionBadge.test.tsx 'renders the version chip prefixed with v'; src/components/AgentVersionBadge/AgentVersionBadge.test.tsx 'applies the %s state modifier class'; … · gate: MT-UI-40
- **File editor read-only badge + banner (#1325)** — Automated + Tracked + Release gate. src/components/FileEditor/FileEditor.test.tsx 'renders the badge + banner and shows the parsed permissions in the tooltip'; src/components/FileEditor/FileEditor.test.tsx 'dismisses the banner while keeping the badge'; src-tauri/src/files/sftp.rs::root_owned_file_is_detected_read_only_on_the_sudo_host and ::root_owned_file_is_detected_read_only_on_the_nosudo_host (live ssh-sudo/ssh-nosudo: root-owned file → readOnly, own file → writable, probe non-destructive); tests/system/tests/test_editor_permissions_live.py::TestEditorPermissionsLive::test_root_owned_file_is_read_only_on_the_sudo_host / test_root_owned_file_is_read_only_on_the_nosudo_host (live bridge: badge + dismissible banner, Edit with sudo instead of Save, no SFTP-only fallback); … · gate: MT-UI-40
- **File editor elevated (sudo) edit mode (#1329)** — Automated + Tracked. src/components/FileEditor/FileEditor.test.tsx 'offers 'Edit with sudo' only when the file is read-only and exec-capable'; src/components/FileEditor/FileEditor.test.tsx 'routes an authorized save through the elevated command and shows the sudo marker'; src/components/FileEditor/FileEditor.test.tsx 'keeps the sudo password out of persisted tab and workspace state (#1329)' (last-session + workspace payloads, store, frontend log, every other IPC); src-tauri/src/session/manager/tests/log_secrecy.rs::sudo_password_of_an_elevated_save_stays_out_of_the_app_log (live ssh-sudo, trace file sink) and ::sudo_password_stays_out_of_the_app_log_against_an_in_process_server (per PR, no Docker); tests/system/tests/test_editor_permissions_live.py::TestEditorPermissionsLive::test_sudo_save_reprompts_a_wrong_password_then_writes_the_file (live bridge on ssh-sudo: wrong password re-prompted, right one saves, sudo badge, file rewritten on the host); …
- **Open remote file in VS Code over the session path (#2307)** — Automated. src-tauri/src/session/manager/tests.rs::session_sftp_ops_error_when_browser_not_sftp_backed; src-tauri/src/session/manager/tests.rs::session_sftp_ops_error_when_session_unknown; … ; tests/system/tests/test_external_app_handoffs.py::TestSftpVscodeHandoff (`code --wait` shim edits the copy, the app uploads it back, #4932)
- **Local folder OS integration: file manager + VS Code workspace (#2656)** — Automated. src/components/Sidebar/FileBrowser.os-integration.test.tsx 'renders both OS-integration actions in local mode'; src/components/Sidebar/FileBrowser.os-integration.test.tsx 'hides both actions in session mode'; … ; tests/system/tests/test_external_app_handoffs.py::TestLocalHandoffs (`code`/`xdg-open` PATH shims, Explorer query on Windows, #4932)
- **File editor SFTP-only read-only fallback (#1330)** — Automated. src/components/FileEditor/FileEditor.test.tsx 'shows the fallback banner, disables Save, and offers copy/download without Edit-with-sudo'; src/components/FileEditor/FileEditor.test.tsx 'writes the buffer to the chosen writable remote path via Save a copy'; src-tauri/src/files/sftp.rs::sftp_only_host_takes_the_read_only_fallback_and_saves_a_copy (live ssh-sftp-only: not exec-capable, root-owned file readOnly, copy saved to home); tests/system/tests/test_sftp_only_host_live.py::TestSftpOnlyHostLive::test_root_owned_file_takes_the_fallback_and_saves_a_copy_to_home (live bridge: fallback banner with Save a copy… and Download, no Edit with sudo, Save disabled, the copy read back from the host); tests/system/tests/test_sftp_only_host_live.py (integration lane: Download through the stubbed native Save dialog with the Downloaded toast and the remote contents on disk — was MT-EDIT-01, #4128; also the file browser's Download and Upload); …
- **Caps Lock warning on password fields (PR #1465, #1360)** — Automated + Release gate. src/components/PasswordInput/PasswordInput.test.tsx 'shows the caps-lock warning when Caps Lock is active during a keystroke'; src/components/PasswordInput/PasswordInput.test.tsx 'hides the caps-lock warning again once Caps Lock is released'; … · gate: MT-NIN-31
- **SSH tunnel start/stop on macOS (manual carve-out, #933)** — Automated. tests/system/tests/test_ssh_tunnels.py::TestSshTunnels::test_save_and_start_connects / test_start_then_stop / test_tunnel_runs_alongside_an_ssh_session (every lane; on macOS against the native loopback sshd + an in-process HTTP server instead of Docker, and asserting `connected` plus TUNNEL_TEST_OK through the local port, #4005)
- **Per-connection port forwards (PROD-023, #3449)** — Automated. src/components/ConnectionEditor/ConnectionPortForwardingSection.test.tsx; src/components/TunnelEditor/TunnelEditor.startWithConnection.test.tsx; tests/system/tests/test_ssh_tunnels.py::TestSshTunnels::test_per_connection_forward_follows_terminal_sessions (live: the first terminal brings the forward up and TUNNEL_TEST_OK flows, a second terminal does not restart it, stopped + unflagged it stays down, #4005)
- **SSH keyboard-interactive / OTP prompts (#3371)** — Automated. core/src/backends/ssh/keyboard_interactive_tests.rs; core/tests/ssh_mfa.rs (ssh-mfa); tests/system/tests/test_ssh_kbd_interactive.py::TestSshKeyboardInteractive::test_dialog_answer_connects_terminal / test_test_connection_shows_dialog / test_proxyjump_hop_shows_dialog (ssh-mfa key + OTP dialog) and ::TestRemoteAgentKeyboardInteractive::test_agent_connect_via_keyboard_interactive (remote-agent-kbdint), each also asserting the sshd `Accepted keyboard-interactive/pam` log line (#4005)
- **SSH agent forwarding (#1699)** — Automated. core/tests/ssh_agent_forward.rs::afwd_01_direct_connect_lists_forwarded_key / afwd_02_proxy_jump_target_lists_forwarded_key / afwd_03_no_local_agent_connects_cleanly / afwd_04_disabled_forwarding_does_not_expose_agent (live ssh-agent + bastion/ProxyJump fixtures); core/src/config/mod.rs::ssh_config_forward_agent_roundtrip; core/src/config/mod.rs::ssh_config_forward_agent_defaults_false_and_is_omitted; …
- **SSH agent forwarding through the remote agent (#1719)** — Automated. agent/tests/agent_forward_integration.rs::stdio_agent_forwards_desktop_key_to_target / stdio_agent_without_desktop_agent_connects_cleanly (real agent over --stdio, live bastion fixture); agent/src/daemon/process.rs::daemon_ssh_settings_carry_forward_agent; agent/src/daemon/process.rs::daemon_ssh_settings_default_forward_agent_off; …
- **SSH agent forwarding over the TCP agent transport (#1727)** — Automated + Tracked. agent/tests/agent_forward_integration.rs::tcp_agent_forwards_desktop_key_to_target / tcp_agent_without_desktop_agent_connects_cleanly (real agent over --listen TCP, live bastion fixture); agent/src/handler/dispatch.rs::agent_forward_connect_opens_and_disconnect_closes_the_stream; agent/src/handler/dispatch.rs::agent_forward_data_routes_and_succeeds; … · gaps: #3685
- **X11 / GUI forwarding** — Automated. core/tests/ssh_x11.rs::x11_fixture_render_check_maps_a_window (ssh-x11 render-check.sh, RENDER_CHECK_OK); src-tauri/src/terminal/xserver/manager.rs::adopts_external_server_without_spawning / two_sessions_share_one_process / idle_stop_terminates_managed_when_last_session_closes / drop_terminates_managed_process_no_orphan (lifecycle, refcount, no orphan); src-tauri/src/terminal/xserver/orchestrator.rs (per-platform decision tests, e.g. windows_auto_provisioning_without_vcxsrv_offers_the_winget_install); …
- **Linux X server detect-and-guide edge cases (#1055)** — Automated. src-tauri/src/terminal/xserver/linux_gap.rs::detect_in_a_headless_container (real LinuxXEnv::detect() in a clean ubuntu container, integration-fixtures workflow); src-tauri/src/terminal/xserver/linux_gap.rs::wayland_session_without_xwayland_or_socket_is_wayland_gap / flatpak_hiding_socket_in_wayland_session_is_sandbox_gap / no_display_no_session_no_binaries_is_headless / normal_desktop_never_misclassifies_as_a_missing_dependency / sandbox_gap_hint_mentions_the_socket_grant / headless_gap_hint_mentions_headless_or_virtual_framebuffer; src-tauri/src/terminal/xserver/orchestrator.rs::linux_wayland_without_xwayland_returns_xwayland_dependency; …; tests/system/tests/test_ssh_x11_wayland.py (a real Wayland-only session under headless weston, #4965) (MT-SSH-50)
- **macOS XQuartz detect + guided install (#1054)** — Automated + Release gate. src-tauri/src/terminal/xserver/macos.rs::missing_xquartz_with_brew_installs_via_brew / missing_xquartz_without_brew_requires_homebrew_first / already_installed_short_circuits_regardless_of_brew / brew_install_args_target_the_xquartz_cask / xquartz_paths_are_the_documented_locations; src-tauri/src/terminal/xserver/macos.rs::cancellation_short_cuts_the_wait / readiness_wait_bails_on_tripped_token / never_ready_gives_up_within_budget (#1260 cancellable readiness); … · gate: MT-SSH-51
- **VcXsrv install via winget (Windows, #1318)** — Automated + Release gate. src-tauri/src/terminal/xserver/windows.rs::missing_vcxsrv_with_winget_installs_via_winget / missing_vcxsrv_without_winget_requires_app_installer_first / already_installed_short_circuits_regardless_of_winget / winget_args_target_the_vcxsrv_package; src-tauri/src/terminal/xserver/types.rs::vcxsrv_missing_uses_backend_install_mode_with_winget_command / winget_required_uses_guided_external_install_mode; … · gate: MT-SSH-52
- **Connect-triggered X server consent + live progress (Windows, #1116)** — Automated. src-tauri/src/terminal/xserver/consent.rs::windows_undecided_prompts_only_when_no_server_present / enable_reply_resolves_to_proceed / not_now_reply_resolves_to_skip / cancelled_token_mid_prompt_aborts_promptly / non_windows_platforms_never_prompt / windows_already_decided_never_prompts; src/components/OpenConnections/XServerConnectConsent.test.tsx 'opens on the event, replies enable, provisions, and closes on ready', 'replies notNow and closes when the user declines', 'shows a recoverable error screen (not toast+close) on a failed step', 'retries provisioning via x_server_ensure from the error screen', 'offers Install on a dependencyMissing ensure failure after retry'; …
- **FTP client against the FTP fixture (#1333)** — Automated. core/tests/ftp_file_browser.rs::ftp_01_list_seeded_tree / ftp_02_read_seeded_files / ftp_04_crud_round_trip / ftp_05_anonymous_read_only; core/tests/ftp_transfer.rs::ftp_transfer_01_download_byte_exact / ftp_transfer_02_upload_byte_exact; core/tests/ftps_handshake.rs::ftps_01_explicit_handshake_list_and_read / ftps_02_implicit_handshake_list_and_read / ftps_03_untrusted_fixture_cert_is_refused (fixture test CA via the test-only `ftp-test-support` feature); tests/system/tests/test_ftp_file_browser_live.py::TestFtpFileBrowserLive::test_lists_pub_and_its_subfolder / test_opens_a_pub_file_in_the_editor / test_downloads_a_text_file_matching_the_fixture / test_downloads_a_binary_file_matching_the_fixture (bridge UI, live ftp-server); …
- **FTP symlink icon, navigation, and target in properties (#1513)** — Automated. core/tests/ftp_file_browser.rs::ftp_06_list_flags_symlinks / ftp_07_follow_symlinks (live ProFTPD `/links`); core/src/backends/ftp/listing_parser.rs::parses_symlink_target_from_posix_line / parses_symlink_flag_from_mlsd_line / parses_proftpd_os_unix_symlink_type / parses_slink_type_with_and_without_target / non_symlink_entries_carry_no_symlink_metadata; src/components/Sidebar/FileBrowser.test.tsx 'renders a distinct symlink icon only on the link row', 'shows the link target in the row', 'follows the symlink to its resolved target on double-click'
- **Ranged FTP slices for agent-hosted queued transfers (#4113)** — Automated. core/tests/ftp*file_browser.rs::ftp_08_ranged_slices_round_trip / executor::ftp_09_ranged_executor_upload_and_download (live ProFTPD: slice writes via STOR + SIZE-checked APPE, cut-short REST + RETR reads, the queued-transfer executor end to end); core/src/backends/ftp/file_browser.rs::ranged*\* (in-process mock server: mid-file and EOF slices, a 426 cut-short read leaving the control connection usable, a wrong append offset refused, the REST STREAM and ASCII gates)
- **Docker, WSL, and SFTP symlink icon and target (#1523)** — Automated. core/src/backends/docker/file_browser.rs::parse_find_output_symlink_with_target / parse_find_output_symlink_to_directory_lists_as_dir / parse_stat_output_symlink; core/src/backends/ssh/sftp.rs::attrs_to_file_entry_symlink_keeps_target; core/tests/sftp_stress.rs::sftp_stress_18_list_dir_reports_symlink_metadata (live SFTP); core/tests/docker_symlinks.rs::docker_list_dir_reports_symlink_metadata (live container); core/src/backends/wsl_live_tests.rs::live_wsl_list_dir_reports_symlinks_and_targets (live WSL distro, wsl-live workflow); …
- **WSL init script created inside the distro with mode 0600 (#2837)** — Automated. core/src/backends/wsl_init_script.rs::creates_file_with_mode_0600_and_exact_content / rejects_pre_existing_file_without_touching_it / rejects_symlink_to_existing_file_without_following_it / contents_end_with_self_cleanup_and_source_line_matches / distro_args_use_exec_and_positional_path; core/src/backends/wsl_live_tests.rs::live_wsl_init_script_is_created_0600_with_exact_content_and_never_clobbered / live_wsl_session_sources_init_script_silently_self_cleans_and_tracks_cwd (live WSL distro, wsl-live workflow)
- **FTP transfer queue: concurrency, pause/resume, retry, resume (#1336)** — Automated. core/tests/ftp_transfer.rs::ftp_transfer_03_download_rest_resume / ftp_transfer_04_upload_rest_resume / ftp_transfer_05_concurrent_separate_connections / ftp_transfer_07_upload_relaunch_resumes_via_rest; core/tests/ftp_transfer_faults.rs::ftp_fault_01_session_drop_retries_and_resumes / ftp_fault_02_container_down_exhausts_retries_then_manual_retry_resumes / ftp_fault_03_cancel_removes_partial_download / ftp_fault_04_pause_then_resume_completes (live faults mid-transfer); core/tests/transfer_queue.rs::queue_promotes_next_transfer_when_one_completes / failure_then_backoff_retry_reruns_through_the_scheduler / resume_and_throughput_math_drive_a_partial_transfer; …
- **Embedded servers: an upload keeps the file it replaces, and links stay in the shared folder (#7315)** — Automated. core/src/embedded_servers/tftp_server.rs::a_silent_wrq_deletes_nothing / an_aborted_wrq_keeps_the_file_it_would_replace / a_wrq_cut_by_shutdown_keeps_the_file_it_would_replace / a_completed_wrq_replaces_the_file / rrq_through_a_link_that_leaves_the_root_is_denied / wrq_through_a_link_that_leaves_the_root_is_denied_and_writes_nothing / wrq_through_a_link_inside_the_root_replaces_its_target; core/src/embedded_servers/http_server.rs::a_file_behind_a_link_that_leaves_the_root_is_refused / a_link_inside_the_root_is_still_served; core/src/embedded_servers/confine.rs::links_are_followed_and_judged_by_where_they_end (the link cases are Unix-only: creating a symlink on Windows needs a privilege)
- **Local file commands never run on the main thread (#7306)** — Automated. scripts/internal/check-invoke-contract.test.mjs::findMainThreadFileCommands (a synchronous command in commands/files.rs fails the IPC contract check) / whole repository; src-tauri/src/files/off_main.rs::the_call_runs_on_another_thread_than_its_caller / a_read_that_hangs_answers_with_a_typed_timeout / a_panicking_call_is_an_internal_error_not_a_crash; src-tauri/src/commands/files_tests.rs (every local command through its async entry point). Manual: a mapped drive whose server is gone (Windows) keeps the window responsive and the listing fails with "did not answer in time" after 30 s
- **A download leaves the file it replaces alone until it is done (#7299)** — Automated. core/src/files/partial.rs::promote_replaces_the_destination_and_removes_the_partial / a_failed_promote_leaves_the_destination_alone / promote_keeps_the_permissions_of_the_file_it_replaces; core/src/files/transfer/ranged_tests.rs::cancelling_a_replacing_download_keeps_the_original / a_failed_replacing_download_keeps_the_original_until_it_completes / a_paused_replacing_download_keeps_the_original_and_resumes; core/src/files/transfer/ftp_tests.rs::a_failed_download_keeps_the_file_it_would_replace; core/tests/ftp_transfer_faults.rs::ftp_fault_02_container_down_exhausts_retries_then_manual_retry_resumes / ftp_fault_03_cancel_removes_partial_download (live server)
- **Queued local and WSL copies (#3567, PARITY-004)** — Automated. core/src/files/transfer/local.rs::threshold_keeps_small_files_direct / partial_path_is_a_hidden_tagged_sibling / executor_pause_then_resume_completes / executor_cancel_removes_the_partial_and_keeps_the_destination / executor_restarts_when_the_source_changed_since_the_checkpoint; core/src/backends/wsl_live_tests.rs::queued_copy::live_wsl_queued_folder_copy_round_trips_windows_and_wsl (live WSL distro, wsl-live workflow); src/components/Sidebar/FileBrowser.paste-feedback.test.tsx (local_copy_start + 'Pasted "x.txt" to /home' toast); …
- **Queued local folder copies (#3605)** — Automated. core/src/files/transfer/local_folder_tests.rs::a_folder_copy_end_to_end_reproduces_the_tree / cancelling_one_file_cancels_the_rest_of_its_folder / layout_merges_into_an_existing_folder / plan_records_symlinks_without_following_them; src-tauri/src/files/local_copy.rs::plan_and_lay_out_copies_small_files_and_leaves_large_ones_queued / plan_and_lay_out_refuses_a_copy_into_itself_without_writing; …
- **Transfer Queue: restart gaps (#3629, #3630, #3643, #3912, #3983)** — Automated. src-tauri/src/files/transfer/persist_manager.rs::prune_local_paths_under_drops_staging_records_only (#3629); src-tauri/src/files/transfer/persist.rs::folder_paste_link_round_trips_and_drops_only_recorded_pastes / folder_pastes_round_trip_dedupe_and_cap; …
- **Transfer Queue panel: rows, controls, minimized state (#1337)** — Automated + Release gate. tests/system/tests/test_transfer_queue.py::test_active_row_shows_rising_percent_and_active_controls / test_paused_row_swaps_pause_for_resume / test_failed_row_offers_retry_and_remove / test_cancel_removes_the_row_when_the_backend_confirms / test_cancel_all_is_enabled_only_while_a_row_is_pending / test_clear_completed_keeps_unfinished_rows / test_minimize_collapses_to_the_indicator_and_restores / test_real_sftp_paste_populates_the_transfer_queue; src/components/TransferQueue/TransferQueue.test.tsx, TransferEntry.test.tsx, TransferControls.test.tsx; … · gate: MT-UI-40
- **Monitoring auto-reconnect on a mid-stream drop (#1230)** — Automated. core/tests/monitoring_fault.rs::mon_fault_01_paused_host_goes_stale_reconnects_and_recovers (docker-paused live SSH host: Stale → Reconnecting → Live); core/src/backends/ssh/monitoring.rs::collect_loop_emits_stale_reconnecting_then_live_on_recovery / collect_loop_emits_offline_when_reconnect_exhausted; core/src/monitoring/exec_provider.rs::mid_stream_drop_resolves_to_offline; …
- **Design tokens: pill radius + muted text (#1406)** — Automated. src/styles/tokenDiscipline.test.ts 'has no fallback-less var(--token) reference to an undefined token', 'has no fallback-bearing var(--token, …) reference to an undefined token', 'defines the core tokens it depends on (sanity check)'; src/themes/contrast.test.ts (AA contrast of --text-muted in all four built-in themes)
- **Built-in theme contrast: text on accent + Solarized text roles (#5164, #5190)** — Automated. src/themes/contrast.test.ts 'text on accent (WCAG 2.2 AA, #5164)' (white on accentColor and accentHover >= 4.5:1, hover distinct from base, tab indicator and focus ring >= 3:1, all four themes), 'primary text contrast (WCAG 2.2 AA, #5190)', 'solarized text tokens are canonical palette colours (#5190)', plus the muted/secondary/row-state AA cases now graded for Solarized Dark and Light
- **WSL shell-integration note (`/mnt/&lt;drive>` translation, #1029)** — Automated. tests/system/tests/test_windows_shells.py::TestWsl::test_wsl_file_browser_follows_cwd (integration lane, Windows+WSL; MT-LOCAL-19 scalar PROMPT_COMMAND); core/src/session/shell.rs::osc7_bash_handles_array_prompt_command; …
- **macOS Finder Quick Actions / Services registration (#1369)** — Automated + Release gate. src-tauri/src/spawn/registry.rs::macos::tests (cfg macos): install_creates_one_workflow_bundle_per_entry, document_wflow_carries_the_spawn_command_and_service_metadata, info_plist_declares_nsservices_menu_item_and_owner_marker, send_file_types_map_show_for_targets, xml_special_characters_in_name_are_escaped, install_is_idempotent, reinstall_drops_removed_entries, uninstall_removes_our_bundles, uninstall_preserves_foreign_bundles (steps 2 and 5 file-level) · gate: MT-SHI-05
- **Linux file-manager registration (#1370)** — Automated + Release gate. src-tauri/src/spawn/registry.rs::linux::tests (cfg linux, Linux CI): install_writes_xdg_desktop_and_refreshes_database, xdg_desktop_only_for_directory_entries, nautilus_installed_when_detected_and_enabled, nautilus_skipped_when_toggle_off_and_foreign_scripts_preserved, kde_skipped_when_not_detected, thunar_appends_action_preserving_foreign, thunar_reinstall_keeps_single_owned_action, thunar_preserves_inter_action_comments_and_whitespace_on_edit_and_remove, uninstall_removes_all_four_and_preserves_foreign_thunar_action (file content, 0o755 mode, foreign preservation) · gate: MT-SHI-06
- **Sudo-elevated remote save over SFTP (#1328)** — Automated. src-tauri/src/files/sftp.rs::elevated_save_success_rewrites_root_file_over_real_ssh (ssh-sudo Docker fixture; owner/mode preserved, no /tmp/termihub-\* leftover); src-tauri/src/files/sftp.rs::elevated_save_wrong_password_leaves_file_untouched (IncorrectPassword, file unchanged, temp cleaned); src-tauri/src/session/manager/tests/log_secrecy.rs::sudo_password_of_an_elevated_save_stays_out_of_the_app_log (wrong + right sudo password never reach the trace file sink); src-tauri/src/session/manager/tests/log_secrecy.rs::sudo_password_stays_out_of_the_app_log_against_an_in_process_server (the same per PR against an in-process SSH/SFTP/sudo server; sudo got both passwords on stdin only); …
- **Application log file (#1570)** — Automated + Tracked. src-tauri/src/utils/file_log.rs tests: writes_land_in_the_live_file, reopening_appends_rather_than_truncating, rotates_once_the_size_cap_is_exceeded, generations_shift_and_the_oldest_is_dropped, total_disk_usage_stays_bounded_under_sustained_writes, log_dir_matches_platform_convention, the_default_file_directive_clamps_russh, raising_file_detail_does_not_unclamp_russh, file_filter_keeps_info_and_drops_debug; .github/workflows/release-macos-smoke.yml + release-windows-smoke.yml (installed build writes termihub.log at the platform path and logs startup IPC); src-tauri/src/session/manager/tests/log_secrecy.rs (SSH password login, terminal echo and credential-store unlock never reach the file sink at trace, #4011); scripts/internal/release-smoke-app-lifecycle.sh / .ps1 in release-linux-smoke.yml (AppImage + .deb), release-macos-smoke.yml and release-windows-smoke.yml (banner with version + pid, no ANSI, 'termiHub exited cleanly' after a real close, none after kill -9, append across relaunch; on macOS the close clicks the app's Quit menu item through System Events, which the hosted image pre-grants to osascript, with a direct Quit AppleEvent as the fallback, #4076. That menu Quit is proven on the hosted macOS image every night: system-integration.yml's macOS leg runs the script with --quit-probe against the debug bundle (launch, Quit menu item by pid, clean-exit line); self-tested on a stub app, including both macOS Quit paths via a fake osascript, by check-script-headless.sh. Not yet run against a real release build: that needs the next Release or a maintainer dispatch of the smoke workflows)
- **Local crash reports and Export Diagnostics (#3571, OBS-010)** — Automated. core/src/diagnostics/crash_report_tests.rs, core/src/diagnostics/redact_tests.rs; src-tauri/src/utils/diagnostics_bundle_tests.rs::plan_lists_readme_system_info_logs_and_crash_reports_only, plan_never_includes_session_transcripts, written_bundle_matches_the_plan_and_is_redacted; tests/system/tests/test_crash_report_notice.py (seeded report → notice → View report, no second notice after a restart, Don't show again survives a restart); …; tests/system/tests/test_native_dialogs.py::test_export_diagnostics_writes_the_previewed_redacted_zip (integration lane, Save dialog stubbed, #4122: contents checked against the preview and for redaction)
- **Release crash reports name termiHub functions (#4316, OBS2-001)** — Automated. scripts/internal/check-release-crash-symbols.sh builds tests/release-crash-probe with the real `[profile.release]`, forces a panic through `CrashDetails::capture` + `write_report`, and fails unless the report's backtrace has a resolved `termihub_core::` frame (agent.yml job "Release crash-report symbols", every develop/main push touching the root Cargo.toml, core or the probe; fails with `strip = true`). core/src/diagnostics/crash_report_tests.rs::capture_reads_payload_location_and_backtrace_inside_a_hook, a_report_without_a_commit_says_unknown. Windows reports carry addresses only; they are symbolized with the shipped .pdb (#4504).
- **Split debug symbols and offline crash symbolization (#4504)** — Automated. scripts/internal/check-release-crash-symbols.sh (same agent.yml job) rebuilds the probe the way release.yml does, runs the stripped binary away from its symbols, matches the report's `image:` build id and resolves the capture frame to crash_report.rs with addr2line/atos; on Windows (agent.yml job "Release crash-report symbols (Windows)", #4794) it runs the probe with its .pdb moved away, matches the `image:` PDB GUID/age and resolves the capture frame's RVA with llvm-symbolizer against the staged .pdb; core/src/diagnostics/module_image_tests.rs (Mach-O/ELF/PE header parsing, live image base and build id), crash_report_tests.rs::a_report_records_the_module_image_for_offline_symbolization; scripts/internal/debug-symbols.test.mjs (build-id extraction, stage/check); release.yml verifies every symbol file against the shipped binaries in build-app and check-release-assets (proved by a `release.yml` dry run), workflow-token-hygiene.test.mjs pins the publish path.
- **Agent crashed since last connect notice (#3593, OBS-010)** — Automated. src-tauri/src/utils/agent_crash_notice_tests.rs, src-tauri/src/utils/agent_crash_reports_tests.rs; agent/src/handler/dispatch/tests/crash_reports_tests.rs; tests/system/tests/test_agent_crash_notice_live.py (deployed-agent container: baseline on first connect, a later crash announced on reconnect and viewed redacted, opt-out skips the check); …
- **Connected agents' log files in Export Diagnostics (#4519)** — Automated. core/src/diagnostics/remote_log_tests.rs (family listing, caps, name validation, symlinks, redaction, tail cut on a line boundary); agent/src/handler/dispatch/tests/agent_logs_tests.rs (init gate, listing, redacted and capped reads, refused names); src-tauri/src/utils/agent_logs_tests.rs (unsupported agents, untrusted names, per-file and total caps, re-redaction in the written bundle); src/components/Diagnostics/DiagnosticsExportDialog.test.tsx 'remote agent log files (#4519)'.
- **Scheduled workflows and macros (#3523, PROD-043)** — Automated. src/store/appStore.workflowRun.test.ts 'appStore — scheduled runs' (target tab only + completed report, disconnected target skipped, runs again once back); src/store/scheduledConnect.test.ts (connect if not connected: open/run/close, refused target skipped with its reason); src-tauri/src/schedules/manager_tests.rs (global_pause_stops_firing_and_resume_does_not_replay, pause_survives_a_restart, state_and_results_persist_across_restarts); timing_tests.rs, runner_tests.rs, manager_history_tests.rs, manager_connect_tests.rs; src/utils/connectSavedConnection.unattended.test.ts; …
- **Workflow editor menus are clickable inside the modal (#1868)** — Automated. tests/system/tests/test_workflow_automation.py::test_add_step_menu_adds_every_kind (real webview clickability, all 5 kinds); tests/system/tests/test_workflow_automation.py::test_run_macro_step_picks_a_macro_and_plays_it (Macro select listbox in the modal); tests/system/tests/test_workflow_automation.py::test_edit_reorder_remove_and_save; …
- **Network tool run history (PROD-032, #3456)** — Automated. tests/system/tests/test_history_restart.py::TestHistoryRestart::test_network_tool_run_history_survives_restart (ping, restart, Re-run, Clear, recording off); src-tauri/src/network/tool_history.rs, tool_history_manager.rs, tool_history_storage.rs tests; src/components/NetworkTools/runHistory.test.tsx, NetworkToolHistory.test.tsx, NetworkTools.history.test.tsx; …
- **Macro run history (#3543)** — Automated. tests/system/tests/test_history_restart.py::TestHistoryRestart::test_macro_run_history_survives_restart (manual play, per-macro filter, restart, Clear history); src-tauri/src/macros/history.rs, history_manager.rs, history_storage.rs tests; src/store/appStore.macroRunHistory.test.ts, src/store/appStore.workflowRun.test.ts; …
- **HTTP monitor check history (#3462)** — Automated. tests/system/tests/test_history_restart.py::TestHistoryRestart::test_http_monitor_check_history_survives_restart (local server, stop, restart, Show checks, Resume, Remove); src-tauri/src/network/monitor_history.rs, monitor_history_manager.rs, monitor_history_storage.rs tests; src/components/NetworkTools/httpMonitorHistory.test.ts, HttpMonitorPanel.history.test.tsx; …
- **Run-location "Run on" selector — Network Tools & Servers (#2191)** — Automated. src/components/RunLocationSelect/RunLocationSelect.test.tsx; src/components/NetworkTools/NetworkToolRunLocation.test.tsx; tests/system/tests/test_network_tools_agent_live.py (Open ports run on the live agent container lists its ports, not the desktop's, #3692); …
- **Single-instance enforcement (findings PER-005, SM-025)** — Automated + Tracked. src-tauri/src/utils/single_instance.rs::tests (enforces_for_installed_release, does_not_enforce_for_installed_debug, does_not_enforce_for_portable_release/debug — covers 'dev builds are not locked'); src-tauri/src/utils/single_instance_forward_tests.rs (long_workspace_flag_with_separate_value, relative_workspace_file_resolves_against_second_launch_cwd, unknown_flags_and_positionals_are_ignored_and_reported, forwarded_workspace_is_emitted_to_the_running_frontend); …; scripts/internal/release-smoke-app-lifecycle.sh / .ps1 in the release install-smokes (a second launch with --workspace / --workspace-file exits and the running instance opens it; a bare relaunch restores the minimised window on macOS and Windows; a portable copy launched twice is refused with its "already running" dialog naming the data folder, #4933); tests/system/tests/test_portable_mode.py::TestPortableDataDir (nightly: two portable folders run at once; relaunch after kill -9 despite a stale data/.termihub.lock) (was MT-APP-04, #4933)

</details>

### Native input the bridge cannot drive (TIN-017, #3764)

The bridge injects synthetic DOM events inside the webview, so three things
never go through it. OS pointer drag-and-drop: Tauri takes OS file drops in the
native window and reports physical screen coordinates. IME composition: the OS
input method owns the preedit and the candidate window. Real window focus: only
the OS can move focus to another app and back. OS file drops are graded
automatically since #4936 (see [Native file drop grades](#native-file-drop-grades-4936)),
and the connection and editor-tab drags, the tab tear-off, dead keys, Caps Lock
and the app-switch focus check with real OS input since #4935 (see
[Real OS input grades](#real-os-input-grades-4935)).
**[`test_guided_native_input.py`](../tests/system/tests/test_guided_native_input.py)**
(guided-manual, all release-gating) covers the rest.

| Area          | Items          | What it checks                                                                                                                                                                                                               |
| ------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drag-and-drop | MT-NIN-03 … 04 | Pane hit-testing across displays with different scale factors, drop in and drag out under Wayland (quoting, the file-browser drop, X11 and drag-out are automated, #4936; a scale-2 display, #4997; the tab tear-off, #4935) |
| IME           | MT-NIN-10 … 16 | Native preedit and candidate window per platform (IMK / TSF / IBus-Fcitx5 under Wayland and X11), the real IME's Enter / Escape order in the editor and form fields, dead keys, the OS emoji picker                          |
| Focus         | MT-NIN-20 … 24 | Focus survives an app switch, returns after a native Save dialog, first click into an inactive window (macOS differs), per-window keyboard routing, remote-desktop key release on blur                                       |

**IME commit behaviour is automated (#3059).** The `compose` bridge verb replays
an input method's DOM sequence (`keydown` 229, `compositionstart`,
`compositionupdate` + `input` per preedit, `compositionend`) in each OS webview,
updating the control's value as an IME does.
[`test_ime_composition.py`](../tests/system/tests/test_ime_composition.py)
asserts the commit reaches the shell, and Monaco's saved file, exactly once — no
preedit leak, no duplicate or partial commit — and
`src/testbridge/composition.test.ts` pins the same replay against the real xterm
per PR. MT-NIN-10 … 14 now gate only what no script reaches: the native preedit
and candidate window, and the real IME's key order.

**Glyph layout is automated too (#3059).**
[`test_terminal_glyph_shaping.py`](../tests/system/tests/test_terminal_glyph_shaping.py)
prints CJK, combining marks, RTL and an emoji ZWJ sequence in a real shell and
asserts xterm's cell model through `readTerminalCells`: wide CJK cells with a
spacer, marks attached to their base, logical-order RTL, every joiner kept on
its emoji (Unicode 11 widths do not join ZWJ sequences). It also waits for the
DOM renderer to paint each sample and saves `glyphs.png` for visual review;
`src/testbridge/terminalCells.test.ts` pins the cell model per PR. How the
WebGL renderer paints them with each OS's font fallback stays a human judgement (MT-UI-46), made from a native WebGL | DOM capture (#4937).

#### Would reviving `tauri-driver` on Linux/Windows cover this?

**Why it was retired.** The WebdriverIO + `tauri-driver` suite (Feb 2026) was
replaced by the bridge harness under epic #799. The runner went in #804 and the
scaffold in #1027. `tauri-driver` has no macOS WKWebView driver
([tauri-apps/tauri#7068](https://github.com/tauri-apps/tauri/issues/7068)), so
the suite had to run the Linux build in Docker + Xvfb and never tested the
native macOS app (ADR-5 in [architecture.md](architecture.md)). The epic also set
an invariant: no mixed driver systems. The history matters here. **Even while the
suite was live, it never covered drag-and-drop.** When the tab and connection
tests moved to WebdriverIO in #458 and #459, the drags stayed manual because
"WebDriver drag-and-drop is unreliable".

**What it could reach, per area:**

- **In-app drags (dnd-kit tabs and panels): partly.** W3C Actions produce
  engine-level pointer events. msedgedriver sends them through CDP
  `Input.dispatchMouseEvent`, and WebKitWebDriver through WebKit's automation
  session, so a dnd-kit drag can work. It still never touches the OS pointer,
  and it is the path the project already found flaky.
- **OS file drop and drag-out: no.** WebDriver cannot start a drag outside the
  page. Tauri receives the drop in the native window (`IDropTarget` on Windows,
  a GTK drag destination on Linux) before the webview sees it, so
  `onDragDropEvent` is out of reach.
- **IME: no.** The W3C spec has no composition commands; the legacy JSON-wire
  IME endpoints were never carried over. Send Keys types characters that are
  already committed.
- **Focus: no.** A session cannot move OS focus to another app and back, and
  drivers generally keep the page focused. Native file dialogs are outside the
  webview.
- **macOS: nothing.** The IMK and WKWebView focus quirks this matrix most needs
  to catch are exactly where there is no driver.

**Recommendation: do not revive it.** It would bring back a second driver stack,
pinned per-OS driver versions and a CI dependency, against #799's invariant. In
return it would automate only the in-app drags, which the guided suite already
walks, and none of OS drop, IME or focus. The native-input manual matrix stays
the release gate for what is left. Only OS-level input injection
would automate the native pipeline: `xdotool`/`ydotool` on Linux, `SendInput`
on Windows, `CGEvent` on macOS. That project landed as
[Real OS input grades](#real-os-input-grades-4935) (#4935) and
[Native file drop grades](#native-file-drop-grades-4936) (#4936); it still cannot
drive a real IME candidate window.

### Release-gating manual checklist

This is the **single** manual gate for a release. Run it on each target OS (macOS, Linux, Windows); items scoped to one OS are marked.

Every item is a guided-manual pytest (`@pytest.mark.manual`): the harness does all the setup and asks only for the irreducible look, click or physical step. From `tests/system/`: `./pytest.sh --manual -s` (or `./scripts/run-guided-manual.sh -k <suite>` from the repo root), which writes a sign-off report to `tests/reports/`. Platform-scoped tests run only on their OS (override with `--manual-platform`). See [Guided-Manual Tests in the Python Harness](#guided-manual-tests-in-the-python-harness-preferred) for how they work.

- [ ] `test_guided_native_input.py` — MT-NIN-03 … 04 (file drops across displays with different scales, under Wayland; MT-NIN-02 is automated, #4997; MT-NIN-01/05/06 are automated, #4936), MT-NIN-10 … 14 and 16 (IME, emoji picker; commit-once automated, #3059), MT-NIN-24 (remote-desktop key release; MT-NIN-22/23 are automated, #4979; MT-NIN-21, the Save-dialog focus, is automated, #4982). MT-NIN-07/15/20/30/31 are graded with real OS input (#4935)
- [ ] `test_guided_credentials.py` — MT-CRED-11 … 16 (Touch ID / Windows Hello / polkit export and biometric unlock). MT-CRED-01/02/03 and MT-CRED-18 are automated in `test_os_credential_store.py` (#4929), MT-CRED-17 (dialog spacing) in the rendered visual checks (#4928): check the integration lane is green on all three OSes instead
- [ ] `test_guided_app_os.py` — MT-SHI-04 … 06 (one glance at the OS context menu; the artifacts are automated in `test_shell_integration_artifacts.py`, #4963). MT-SHI-01/03 (WSL spawn picker, saved-distro spawn) are graded on the WSL lane (#4962): check `wsl-live.yml` is green instead. MT-WIN-01 … 04 and MT-SHI-02 are graded with real OS events by PID (#4935); MT-FB-30/31 (large folder, drag out) are automated (#4936); MT-APP-05 (MobaXterm import) is graded against a committed fixture in `test_mobaxterm_import.py` (#4960)
- [ ] `test_guided_remote_desktop.py` — MT-RD-01 … 09 (real Windows RDP host, local displays, audio, OS clipboard pastes; MT-RD-10 is automated, #4936, and MT-RD-11/12, #4927) and MT-RD-13 (repaint, against the Docker fixtures)
- [ ] `test_guided_look_and_feel.py` — MT-UI-40, 46 (legibility and font choice, judged with a native Dark | Light / WebGL | DOM contact sheet attached; the theme, layout and scrollbar items are automated since #4930, the repaint, inline images and startup flash since #4937). MT-UI-53 (sidebar rows: tooltips, hover/focus actions and overflow actions, #4954) and MT-UI-54/55 (Settings layout) are graded by the rendered visual checks and MT-UI-56 (imported workspace confirmations) by unit tests plus a visual surface (#4928)
- [ ] `test_guided_shells_and_tools.py` — MT-LOCAL-03/31 (WSL flash, Git install; MT-LOCAL-08 key repeat is graded with real HID events, #4980), MT-SSH-51/52 (X11 install on the real desktop per OS; MT-SSH-50 is automated, #4965), MT-NET-21 (latency charts)
- [ ] `test_guided_rust_live_smokes.py` — MT-RUST-01 (macOS: Podman machine routing; start a Podman machine when asked) and MT-RUST-02 (every OS: USB identity of a plugged-in serial adapter; only lists ports, never opens one). The harness runs each ignored core test and grades its output
- [ ] `test_real_hardware.py` — physical serial adapter (MT-SER-09 physical variant), serial line control on that adapter (Send break, DTR, RTS, Pulse DTR, and the RTS lock under hardware flow control, #6762; watch the lines with LEDs, a meter or a board that resets on DTR, or wire the adapter DTR→DSR and RTS→CTS and set `TERMIHUB_SERIAL_LOOPBACK_LINES=1` so the harness reads DSR / CTS back and asserts the levels, #6770), the same adapter on an agent host (the agent reopens it in place, #5396; the step that plugs a second, different adapter can be skipped, which records it as not tested with the reason and goes on with the reopen and Cancel checks, #7378), agent deploy and sessions on a real Windows / arm64 host, MT-AGENT-28 Docker session from a Windows agent. Name the device / hosts with `TERMIHUB_SERIAL_DEVICE`, `TERMIHUB_AGENT_SERIAL_DEVICE` (the adapter's path on the `TERMIHUB_REAL_AGENT_HOST` host), `TERMIHUB_REAL_AGENT_HOST` (with `TERMIHUB_REAL_AGENT_KEY` / `TERMIHUB_REAL_AGENT_AUTH` for key auth, below), `TERMIHUB_WINDOWS_AGENT_HOST` and `TERMIHUB_RDP_HOST` (the RDP suite); a test whose variable is unset skips and says what to set.

  The real-host agent walk asserts what the Raspberry Pi checklists (#470/#473) asked a person to check (#6270). These are: the deployed binary matches the host's `uname -m` (its ELF machine) and is statically linked (`ldd` / `file`); its `--version` is the checkout's agent version; the file browser lists the home and a scratch folder through the agent, with a create, check and delete round trip; and the status bar shows plausible CPU, memory and disk numbers. Point it at any SSH host with one command, from the repo root. You answer only the password prompt and one look at a full-screen program after a resize:

  ```bash
  TERMIHUB_REAL_AGENT_HOST=pi@raspberrypi.local:22 \
    ./tests/system/pytest.sh --manual -s -k real_host_agent_deploy
  ```

  The agent is saved with password auth by default. For a host that accepts only your SSH key, choose key auth (#7377); it applies to every walk on the `TERMIHUB_REAL_AGENT_HOST` host, including the agent-hosted serial adapter:
  - `TERMIHUB_REAL_AGENT_KEY=~/.ssh/id_ed25519` saves the agent with key auth and that private key file. termiHub reads the file in place; the harness only checks that it exists.
  - `TERMIHUB_REAL_AGENT_AUTH=key` without a key path uses the first of `~/.ssh/id_ed25519`, `id_ecdsa` and `id_rsa` that exists.
  - `TERMIHUB_REAL_AGENT_AUTH=password` forces password auth even when a key is set.

  An unknown method or a missing key file fails the test with a message saying what to fix. You then answer only the host-key prompt, and the key's passphrase if it has one:

  ```bash
  TERMIHUB_REAL_AGENT_HOST=pi@raspberrypi.local:22 \
  TERMIHUB_REAL_AGENT_KEY=~/.ssh/id_ed25519 \
    ./tests/system/pytest.sh --manual -s -k real_host_agent_deploy
  ```

The macOS quit paths (Dock Quit, AppleScript `quit`, Log Out) are sent as Apple events to the test instance's PID, never to termiHub by name, so an installed copy running beside it is never touched.

### E2E Automation Coverage

Manual tests that can be automated have been moved to the Python bridge system-test harness (`tests/system/`). See the [E2E Coverage Map](#e2e-coverage-map) below for the older mapping from manual test IDs to the automated test files, and the triage table above for the #3681 decisions.

E2E test coverage: all WebdriverIO specs have been ported to the cross-platform Python bridge harness in `tests/system/` (epic #799), and the wdio harness has been fully retired — the empty `wdio.conf.js` scaffold, the `tests/e2e/` helper tree, and the `@wdio/*` devDependencies were removed in #1027. The last specs ported and removed include the SSH tunnels editor/list and Network Tools panel-UI suites → `tests/system/tests/test_ssh_tunnels.py` / `test_network_tools.py` (#810), the live-network cases → `test_network_tools_live.py` (#946), the remote-agent and Windows-shells/WSL infrastructure suites (#974, #975), and finally the now-empty `infra` wdio suite itself (#1015).

### Test Environment Setup

- Build the release app with `pnpm tauri build`
- For SSH/Telnet testing: Docker containers from `tests/docker/` (see [tests/docker/README.md](../tests/docker/README.md))
- Pre-generated SSH test keys in `tests/fixtures/ssh-keys/`
- For serial port tests: host-side virtual serial ports via `socat` + echo server, set up by `scripts/test-system-linux.sh` (see also `examples/serial/`)
- Test on each target OS (macOS, Linux, Windows) for cross-platform items

### Guided-Manual Tests in the Python Harness (preferred)

Guided-manual tests are **first-class `pytest` tests** in the Python system-test harness (`tests/system/`). Each one does all the automatable setup through the existing mixins — launch the app, build connections/state — and then prompts the operator for only the irreducibly-manual step (a native OS dialog, xterm-canvas color fidelity, cursor blink). The operator does just the un-automatable bit, and the test shares the harness's app/agent orchestration, fixtures, and reporting. They are the **only** place manual tests live: the legacy YAML corpus was retired in #919.

A guided test is marked `@pytest.mark.manual` and mixes in `ManualUi`, whose verbs (`manual_step`, `manual_confirm`, `manual_observe`) print the instruction + expected result and record pass/fail/skip.

```bash
# From tests/system/. Without --manual these tests SKIP, so CI / AI-agent /
# normal runs stay green:
./pytest.sh -m manual                         # lists/skips manual tests
./pytest.sh --manual -k guided_look_and_feel -s   # walk an operator through one suite
./pytest.sh --manual --manual-platform=windows -s   # select platform-scoped items
```

A `--manual` run that could not show a single prompt stops before it starts, with the reason: stdin is not an interactive terminal, or the test app is not built (`scripts/run-guided-manual.sh` builds it first). Before #5093 both ended in a quiet skip summary and the operator saw no instruction at all.

At the end of a `--manual` session a `manual-<ts>-<platform>-<arch>.{json,md}` report (pass/fail/skip + notes, platform, timestamps) is written to [`tests/reports/`](../tests/reports/). Copy an existing suite such as [`test_guided_look_and_feel.py`](../tests/system/tests/test_guided_look_and_feel.py) as a template, and see the harness [README](../tests/system/README.md#guided-manual-tests---manual).

Guided-manual suites:

| Suite                                                                                      | Covers (manual IDs)                                                                                          | The human step                                                                                                                                                     |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`test_guided_native_input.py`](../tests/system/tests/test_guided_native_input.py)         | MT-NIN-03..04/10..14/16/21..24                                                                               | the native OS drag across displays or under Wayland, IME composition, emoji picker or the focus step (harness asserts the saved name and the focus)                |
| [`test_guided_credentials.py`](../tests/system/tests/test_guided_credentials.py)           | MT-CRED-11..16                                                                                               | answer the Touch ID / Windows Hello / polkit sheet                                                                                                                 |
| [`test_guided_app_os.py`](../tests/system/tests/test_guided_app_os.py)                     | MT-SHI-04..06                                                                                                | the Dock / app-menu quit, an OS context menu (harness runs `termiHub spawn` through the instance's private rendezvous)                                             |
| [`test_guided_remote_desktop.py`](../tests/system/tests/test_guided_remote_desktop.py)     | MT-RD-01..09/13                                                                                              | connect a real Windows RDP host (`TERMIHUB_RDP_HOST`), judge the session, paste into the OS file manager                                                           |
| [`test_guided_look_and_feel.py`](../tests/system/tests/test_guided_look_and_feel.py)       | MT-UI-40/46/53                                                                                               | judge legibility and fonts from the saved native contact sheet                                                                                                     |
| [`test_guided_shells_and_tools.py`](../tests/system/tests/test_guided_shells_and_tools.py) | MT-LOCAL-03/31, MT-SSH-51/52, MT-NET-21                                                                      | watch the WSL tab open, the X window, the chart                                                                                                                    |
| [`test_guided_rust_live_smokes.py`](../tests/system/tests/test_guided_rust_live_smokes.py) | MT-RUST-01/02                                                                                                | start a Podman machine if none is running, plug in a USB serial adapter (harness runs and grades the ignored Rust tests)                                           |
| [`test_real_hardware.py`](../tests/system/tests/test_real_hardware.py)                     | MT-SER-09 (physical), serial line control (#6762), MT-AGENT-26 (Docker half)/28, #470/#473/#474/#477 residue | provide the serial adapter or real host and unplug / look (harness asserts echo, serial line markers and ticks, shells, agent binary, files, monitoring, reattach) |

### Output-stream flash and flood grades (#4931)

Four former guided checks run as plain integration tests (part of #4927):

| ID          | Test                                                                                  | Runs on                    | What it asserts                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MT-LOCAL-05 | `test_output_flash_and_flood.py::test_ssh_connect_paints_no_setup_flash`              | Linux (Docker SSH fixture) | the raw output tap shows no painted text wiped before the prompt, and no shell-integration setup text anywhere in the stream (#5009)                                                                                      |
| (companion) | `test_output_flash_and_flood.py::test_local_shell_start_paints_no_flash`              | all                        | the same no-flash and no-setup-text grades on the default local shell (also proves the tap on every WebView engine)                                                                                                       |
| MT-LOCAL-32 | `test_output_flash_and_flood.py::test_output_flood_stays_bounded_and_ctrl_c_stops_it` | all (Git Bash on Windows)  | after an ungraded 30 s warm-up flood, `yes` for 30 s: RSS growth of the app plus its WebView processes, p95 bridge round trip, time from Ctrl+C until output stops and until a command answers, no `write data discarded` |
| MT-LOCAL-33 | `test_performance.py::test_perf_03b_every_tab_renders_and_hidden_tabs_release_webgl`  | all                        | each of 40 tabs paints its text when shown, hidden tabs hold no WebGL context, and the Log Viewer never logged `webgl context lost`                                                                                       |
| MT-LOCAL-30 | `test_windows_shells.py::test_cmd_output_paints_in_order`                             | Windows                    | three 400-file `git status` listings in cmd.exe are unbroken blocks with the prompt after them; `dir /s` over `System32\drivers` finishes within its bound                                                                |

The raw output tap is the bridge verb `readTerminalOutput` (see
[test-bridge.md](test-bridge.md)); the memory sampler finds the WebView processes
from the app's own PID only (descendants on Linux and Windows, WebKit XPC
services by their responsible PID on macOS), never by app name. MT-LOCAL-03
(the WSL variant) stays guided: no CI lane runs the desktop app against a real
WSL distribution.

**Thresholds.** Every run records each measured value as a
`measure:<test>:<name>` line in its `[termihub-test-timing]` summary (per OS,
with the threshold as `deadline`), so they can be re-sized from CI evidence with
`scripts/system-test-timing.py`. Current values, sized from the bulk integration
lane (2 xdist workers on macOS/Windows): six recorded flood rounds per OS
(dispatch runs 40053707527 and 40059671630), after three rounds per OS had
passed looser provisional bounds in run 40047063122:

| Measurement (MT-LOCAL-32 unless noted)              | Observed max (Linux / macOS / Windows) | Threshold (Linux / macOS / Windows) |
| --------------------------------------------------- | -------------------------------------- | ----------------------------------- |
| RSS growth over the 30 s flood, app + WebView (MiB) | 173.5 / 338.2 / 85.4                   | 350 / 600 / 200                     |
| p95 bridge round trip during the flood (s)          | 4.71 / 3.14 / 1.94                     | 10 / 7 / 5                          |
| Ctrl+C → output stopped (s)                         | 3.55 / 0.67 / 3.76                     | 8                                   |
| Ctrl+C → a command answers (s)                      | 4.84 / 2.38 / 5.28                     | 12                                  |
| `dir /s` over `System32\drivers` (s, MT-LOCAL-30)   | — / — / 1.06                           | 15                                  |

The memory grade compares the median RSS of the first and last 5 s of the
flood, so one GC spike does not decide it; it catches runaway growth, not a
slow leak: between runs the growth swings from −185 to +338 MiB on macOS
(WKWebView process attribution, memory compression) and up to ~170 MiB on
Linux.

**Warm-up flood (#6353).** On macOS a single flood on a fresh app measures
WKWebView filling a high-water mark it keeps, not a leak. Across 47 develop
nightly rounds on the bulk-macos lane (runs 43429470285 to 49022969329), growth
over one flood was bimodal: 27 rounds grew 53–322 MiB and 20 grew 418–646 MiB,
two of them over the 600 MiB bound (both absorbed by the rerun). The high
rounds all ended at 1277–1449 MiB in total, whatever they started from. The
two reruns started at 1555 and 1524 MiB, right after a failed flood, and a
second flood added only 4.3 and 74.8 MiB. Linux (56 rounds, −16 to 202 MiB)
and Windows (51 rounds, 12 to 178 MiB) are unimodal. The test therefore floods
once ungraded (`warmup_*` measurements), then grades the growth of a second
flood against the same bounds. A real leak grows on every flood and still
fails. Re-size the bounds once the nightlies have recorded enough rounds of
the new measurement. `end_by_process_mib` shows which process holds the
memory at the end. The guided check's "prompt back within about a second" is not what CI
runners deliver under a flood (1.3–5.3 s observed), so the bound is on the
measured spread instead.

<!-- -->

> **MT-CRED-01/02/03 — OS credential stores (PR #956).** Automated since #4929
> by [`test_os_credential_store.py`](../tests/system/tests/test_os_credential_store.py),
> which reads the macOS Keychain, Linux Secret Service or Windows Credential
> Manager directly in a throwaway store (see
> [OS credential stores in the harness](#os-credential-stores-in-the-harness-4929)).

New irreducibly-manual checks are written as guided-manual pytest tests (epic [#913](https://github.com/armaxri/termiHub/issues/913)).

### Native window capture grades (#4937)

The DOM `screenshot` verb never sees the xterm WebGL canvas, the inline-image
layer or the native window before the web view's first paint. These grades
capture the test app's own window through the OS instead and check its pixels
(part of #4927; on macOS the text grades read the WebGL canvas in-process, see
below):

| ID               | Test                                                                                         | What it asserts                                                                                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MT-SSH-02 (both) | `test_native_capture_grades.py::test_ansi_16_colours_paint_their_palette_colour`             | each of the 16 ANSI backgrounds and `█` foregrounds paints the colour `readTerminalCells` resolves from the theme                                                                   |
|                  | `test_native_capture_grades.py::test_256_colour_swatches_paint_without_gaps`                 | five 256-colour swatches paint the xterm cube colours, with no background-coloured pixel between cells                                                                              |
| #4970            | `test_native_capture_grades.py::test_webgl_readback_paints_the_ansi_palette`                 | the WebGL readback the macOS grades use shows each ANSI background in its palette colour, on every OS                                                                               |
| MT-UI-31         | `test_native_capture_grades.py::test_box_drawing_strokes_are_continuous`                     | every border of a drawn box has an unbroken pixel row / column across the cell boundaries                                                                                           |
| MT-SER-01/02     | `test_native_capture_grades.py::test_nerd_font_glyphs_render_from_the_bundled_font`          | Powerline / Nerd Font glyphs have ink and a different shape from an unassigned codepoint (tofu); no runner has a Nerd Font                                                          |
| MT-SSH-01        | `test_native_capture_grades.py::test_agnoster_prompt_has_no_black_rectangle`                 | the Agnoster `user@host` segment (ANSI black background) paints the terminal background, not a black rectangle                                                                      |
| MT-UI-01 (02/03) | `test_native_paint_grades.py::test_cold_launch_paints_no_white_frame`                        | captured in a loop from the relaunched process's first window frame, no Dark cold-launch frame is mostly near-white                                                                 |
| MT-UI-42         | `test_native_paint_grades.py::test_zoom_unzoom_and_split_repaint_without_scrolling`          | after zoom, un-zoom and a split, every viewport row with text has ink and every empty row none, without scrolling                                                                   |
| MT-UI-44         | `test_native_paint_grades.py::test_inline_images_paint_scroll_and_repaint_on_both_renderers` | a SIXEL and an iTerm2 image paint their colour, vanish when scrolled out and repaint when scrolled back, on WebGL and DOM                                                           |
| #6380            | `test_terminal_glyph_geometry.py::test_hyphen_and_colon_paint_true_on_both_renderers`        | with the default font, each `-` paints under 60 % of its cell touching no neighbour and each `:` carries a period's ink, on WebGL and DOM; again at 1.5x on Windows and 2x on Linux |

**How the window is found.** Only by the PID the harness launched, never by an
application name, bundle id or window title (the maintainer runs an installed
termiHub on the same machine): on Linux/Xvfb `xdotool search --pid` and `xwd`;
on macOS `CGWindowListCopyWindowInfo` filtered by owner PID and
`screencapture -l <window id>`; on Windows `EnumWindows` /
`GetWindowThreadProcessId` and `PrintWindow` of the client area. The helpers
are `termihub_harness/window_capture.py` (capture and image parsing) and
`termihub_harness/pixel_grades.py` (cell fill, ink, line continuity, glyph
masks, near-white), both unit-tested in the machinery lane. The terminal's cell
grid is mapped onto the capture with the `screenRect` and `page` fields of
`measureTerminal`; `readTerminalCells` reports each cell's resolved `fg`/`bg`
and `bold`. A failing grade saves the capture with the judged cells outlined
under `tests/system/artifacts/`.

They run in the nightly lane's serial `display-grades` job on Linux, macOS
and Windows, not the bulk lane: each needs the app window alone and
unoccluded, because macOS stops painting a WKWebView hidden behind another
xdist worker's window. On macOS the harness also makes the test app frontmost
(by its PID) before grading.

**macOS grades the WebGL readback (#4970).** On the hosted macOS runners no
window server image contains the xterm WebGL canvas. Probe runs tried
`screencapture -l <window>` and `-R <region>`, `CGWindowListCreateImage` with
every image option, and ScreenCaptureKit (`SCScreenshotManager` with a
desktop-independent window filter): all of them show the DOM, the inline-image
canvas and the window chrome, but the terminal area is bare background. The
canvas itself does hold the right pixels, read back inside the app. So on macOS
the text grades read the WebGL renderer's own frames through the bridge
(`readTerminalWebglFrame`, see [test-bridge.md](test-bridge.md)) and map the
cell grid onto them; Linux and Windows grade the capture. The readback reads
without forcing a repaint: it returns the last frame the renderer drew on its
own, so the MT-UI-42 repaint grade still fails when the renderer stops drawing.
`test_webgl_readback_paints_the_ansi_palette` grades the readback on every OS,
so the path macOS relies on is cross-checked where the capture agrees, and the
MT-UI-46 contact sheet uses the readback for its WebGL half on macOS.

The residual on macOS: the readback is the canvas, not the composited window,
so something drawn over the terminal (a stray overlay) or a compositing fault
in the window server is not seen there. Linux and Windows grade the composited
window; on macOS that last step is only seen on a real Mac.

A developer machine without the capture tooling (`xdotool` / `x11-apps` on
Linux, Screen Recording permission for the terminal on macOS) skips these
tests; the nightly lane installs the tooling, and an unexpected skip fails its
skip guard.

**Still judged by a person.** MT-UI-40 (legibility of toasts, badges, banners
and transfer rows in Light and Dark) and MT-UI-46 (which font each script falls
back to) need taste, not a threshold. The guided tests attach a native
Dark | Light or WebGL | DOM contact sheet instead of a DOM screenshot.

### X11 / GUI forwarding

SSH X11 forwarding renders a remote GUI app as a native window on the machine
running termiHub; the local X server is provisioned per platform (epic #1047,
[X Server Provisioning](architecture/remote-desktop.md#x-server-provisioning-ssh-x11-forwarding),
[ADR-10](architecture.md#adr-10-per-platform-x-server-provisioning)).

| Layer                                                                                                                                    | Coverage                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Per-platform decision, adopt/spawn lifecycle, session refcount, consent gate, Linux gap classifier, VcXsrv/XQuartz install, cancellation | Rust unit tests (`src-tauri/src/terminal/xserver/*`, `core/src/backends/ssh/x11.rs`)                                                |
| Setup dialog, connect-time consent, X Servers rows                                                                                       | Vitest (`XServerSetupDialog`, `XServerConnectConsent`, `OpenConnectionsModal.xservers`)                                             |
| Forwarded channel, `DISPLAY`, graceful degradation                                                                                       | `core/tests/ssh_x11.rs`, `test_ssh.py::TestSshX11Display` against the `ssh-x11` fixture                                             |
| In-container Xvfb render (`render-check.sh`)                                                                                             | `core/tests/ssh_x11.rs::x11_fixture_render_check_maps_a_window` runs it over a termiHub SSH session (integration-fixtures workflow) |
| Real X client (`xdpyinfo`) over `x11-req`, cookie swap (only the fake cookie remote, the real one local)                                 | `core/tests/ssh_x11_req.rs` against the `ssh-x11` fixture and a private runner Xvfb (integration-fixtures workflow, #5584)          |
| A forwarded X11 client's window on the app's display (Linux Xvfb)                                                                        | `test_ssh.py::TestSshX11Display` window grade via `xdotool search` (MT-XPLAT-03, MT-SSH-15, #4932)                                  |
| A running X server adopted without a setup prompt (Linux Xvfb)                                                                           | `test_ssh.py::TestSshX11Display::test_running_x_server_is_adopted_without_a_setup_prompt` (MT-SSH-50, #4965)                        |
| Wayland-only session without XWayland guides the XWayland install                                                                        | `test_ssh_x11_wayland.py` under a headless weston, its own CI step (MT-SSH-50, #4965)                                               |
| Per-OS install UX on the operator's display, no orphan server                                                                            | Release gate: MT-SSH-51 (macOS, XQuartz), MT-SSH-52 (Windows, VcXsrv via winget)                                                    |

### Theme, layout and scrollbar grades (#4930)

Fifteen look-and-feel checks an operator used to judge by eye are graded by the
integration lane instead (step 3 of #4927). They read what the WebView
resolved and judge it with WCAG maths, so no screenshot comparison is involved:

| Suite                                                                                    | Grades                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`test_theme_grades.py`](../tests/system/tests/test_theme_grades.py)                     | MT-UI-02..09 (Light reaches every chrome surface, AA text), MT-UI-05 (System follows an OS light/dark flip live), MT-UI-13 (one visible edge between sidebar and panel), MT-UI-41 (thumbs visible at rest in every theme), MT-UI-49/52 (editor follows the theme, live), MT-UI-50 (latency chart and Save Theme re-colour live)                   |
| [`test_layout_grades.py`](../tests/system/tests/test_layout_grades.py)                   | MT-UI-16 (no strip under the last row), MT-UI-35/36 (thumb only with scrollback, same gutter in both modes), MT-UI-45 (sidebar laid out at first contact, three cold launches), MT-UI-47/48 (zoom overlay leaves Escape to the program; its menu is live above the scrim), MT-UI-51 (thumb right of the text, horizontal bar clears the last row) |
| [`test_terminal_command_marks.py`](../tests/system/tests/test_terminal_command_marks.py) | MT-UI-43 (green/red OSC 133 gutter bars, no overlap, jump highlight)                                                                                                                                                                                                                                                                              |

Three sub-steps need a real pointer or keyboard, which the bridge cannot
synthesise, so the rendered visual checks grade them (#4949, see "Real input"
above): MT-UI-41's hover brightening, MT-UI-47's Tab containment and MT-UI-48's
refresh-interval menu above Open Connections.

MT-NET-21 stays guided, but the harness first checks that the chart drew its
trace and the legend reads ms; the operator only judges readability.

The building blocks:

- `termihub_harness/colors.py` parses computed colours (`rgb()`, `rgba()`,
  `color(srgb …)`, hex tokens) and computes the WCAG contrast ratio, mirroring
  `src/themes/contrast.ts`. A translucent colour such as a scrollbar thumb is
  composited onto its surface first.
- `measure_terminal` also reports the gutter thumb's geometry and computed
  colour, the text area's right edge, the last row's bottom, the container and
  xterm theme backgrounds, the horizontal bar height and the rendered
  decorations (OSC 133 bars, prompt flash).
- Monaco's root and gutter carry `editor-surface` / `editor-gutter`, and the
  latency chart canvas carries `latency-chart-canvas` for `sample_canvas`.
- `termihub_harness/os_appearance.py` flips the OS appearance for MT-UI-05:
  System Events `appearance preferences` on macOS, `AppsUseLightTheme` plus a
  `WM_SETTINGCHANGE` broadcast on Windows, and a private `xsettingsd` on the
  Linux Xvfb display (installed on the integration runner). It acts only on a
  GitHub runner, or locally when you set `TERMIHUB_ALLOW_OS_APPEARANCE=1`, and
  it always restores the appearance it found. On Linux it refuses a display
  that already has an XSETTINGS manager, so it can never re-theme a desktop
  session. Without the opt-in a local run skips MT-UI-05. On a macOS runner
  that refuses System Events automation, the test skips with that reason; on
  Linux and Windows CI a toggle that cannot act fails the test.

### Retirement of the YAML corpus (#919)

Until #919 the irreducibly-manual items lived in `tests/manual/*.yaml` and were
walked by a standalone runner (`scripts/test-manual.py`, with
`scripts/manual-inventory.py` for counts). Every remaining item, 95 in all, was
ported to the guided-manual suites above, and the runner, the corpus and its CI
step were deleted.
[`test_manual_corpus.py`](../tests/system/tests/test_manual_corpus.py) (normal,
non-integration lane) keeps it that way: each retired id must stay named in the
docstring of a `manual`-marked test, or be listed in its `AUTOMATED_IDS` with
the automated test whose docstring names it (#4927), or with the release smoke
script, frontend unit test or rendered visual check file whose text names it
(#4933, #4928), and the legacy files must not come back.
The id → test mapping is in the PR that closed #919.

The #919 real-hardware list was reconciled against CI at the same time. Only the
physical serial adapter, the end-to-end agent walk on a real Windows / arm64
host, and the Docker half of MT-AGENT-26/28 stay guided (MT-SER-02 is graded on the Windows runner since #4937); MT-SER-09
runs against the host `socat` pair, MT-AGENT-15 in `agent.yml`, MT-AGENT-18/19/
20/24/26/27 in the _Windows SSH Host_ workflow, MT-AGENT-21 in
`release-windows-smoke.yml`, and MT-AGENT-22/23/25 on the Windows CI leg (see
the triage table above).

### E2E Coverage Map

Mapping of manual test IDs that have been automated to their Python harness test files:

| Manual Test IDs                                                                                        | E2E Test File                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MT-LOCAL-01, 07                                                                                        | `tests/system/tests/test_local_shell.py`                                                                                                                                                              |
| MT-LOCAL-09, 10                                                                                        | `tests/system/tests/test_cross_platform.py`                                                                                                                                                           |
| MT-LOCAL-05, 32                                                                                        | `tests/system/tests/test_output_flash_and_flood.py` (raw output tap, flood sampler, #4931)                                                                                                            |
| MT-LOCAL-30                                                                                            | `tests/system/tests/test_windows_shells.py::test_cmd_output_paints_in_order` (Windows)                                                                                                                |
| MT-LOCAL-33                                                                                            | `tests/system/tests/test_performance.py` (PERF-03b)                                                                                                                                                   |
| MT-LOCAL-02, 04, 06, 11–20                                                                             | `tests/system/tests/test_windows_shells.py` (Windows-only; WSL cases skip without WSL2)                                                                                                               |
| MT-SSH-04–06, 10–12, 20–33, 35                                                                         | `tests/system/tests/test_ssh*.py`                                                                                                                                                                     |
| MT-SSH-19 (X11 backward-compat)                                                                        | `tests/system/tests/test_connection_forms.py`                                                                                                                                                         |
| MT-SSH-08 (agent-auth warning)                                                                         | `tests/system/tests/test_connection_forms.py` (SSH Agent section), `tests/system/tests/test_ssh_agent_error.py` (no-agent connect error)                                                              |
| MT-SSH-13, 17, 34                                                                                      | `tests/system/tests/test_ssh_extended.py`                                                                                                                                                             |
| SERIAL-01, 05 + custom path                                                                            | `tests/system/tests/test_serial.py`                                                                                                                                                                   |
| MT-SER-09 (live serial I/O)                                                                            | `tests/system/tests/test_serial.py::TestSerialLiveEcho` (host `socat` fixture; Linux and macOS); physical adapter: `test_real_hardware.py` (guided)                                                   |
| TELNET-01–03                                                                                           | `tests/system/tests/test_telnet.py`                                                                                                                                                                   |
| MT-TAB-01–05, 15, 18                                                                                   | `tests/system/tests/test_tab_management.py`                                                                                                                                                           |
| MT-TAB-08–14, 19–21                                                                                    | `tests/system/tests/test_tab_horizontal_scroll.py`                                                                                                                                                    |
| MT-CONN-02–07, 25–30                                                                                   | `test_connection_crud.py`, `test_connection_forms.py`, `test_connection_editor.py`                                                                                                                    |
| MT-CONN-10–11, 13                                                                                      | `tests/system/tests/test_export_import.py`                                                                                                                                                            |
| MT-CONN-12, 14–16 (enc. import)                                                                        | _manual_ (import opens a native OS file picker)                                                                                                                                                       |
| MT-CONN-20–22, 31                                                                                      | `tests/system/tests/test_external_files.py`                                                                                                                                                           |
| MT-FB-01, 02                                                                                           | `tests/system/tests/test_file_browser_local.py`                                                                                                                                                       |
| MT-FB-03, 13, 19                                                                                       | `tests/system/tests/test_sftp_infra.py`                                                                                                                                                               |
| MT-FB-06                                                                                               | `FileBrowser.empty-states.test.tsx` (no tab: New Terminal; unsupported type names itself, #5299)                                                                                                      |
| MT-FB-17                                                                                               | _manual_ (SFTP fault injection)                                                                                                                                                                       |
| MT-FB-05, 11, 18                                                                                       | `tests/system/tests/test_file_browser_local.py`                                                                                                                                                       |
| MT-FB-04, 14, 15, 21, 22, 32                                                                           | `tests/system/tests/test_external_app_handoffs.py` (`code` / `xdg-open` PATH shims, OS file-manager queries, #4932)                                                                                   |
| MT-APP-03                                                                                              | `tests/system/tests/test_plugin_discovery_https.py` (real HTTPS to GitHub, nightly; outages skip, a 404 fails, #4961)                                                                                 |
| MT-APP-05                                                                                              | `tests/system/tests/test_mobaxterm_import.py` (synthetic `tests/fixtures/mobaxterm/` ini + .mxtsessions; `APPDATA` redirected on Windows, #4960)                                                      |
| MT-NIN-07, 15, 20, 30, 31; MT-KB-01–04; MT-UI-26–28, 30; MT-CONN-01; MT-FB-20; MT-SHI-02; MT-WIN-01–04 | `tests/system/tests/test_os_input_*.py` (real OS input by PID, #4935)                                                                                                                                 |
| MT-FB-16, 23                                                                                           | `tests/system/tests/test_file_browser_local.py` (the VS Code actions track `vscodeAvailable`, #4928)                                                                                                  |
| MT-NIN-01, 05, 06; MT-UI-34; MT-FB-30, 31; MT-RD-10                                                    | `test_os_file_drop.py`, `test_os_file_drop_xdnd.py`, `test_os_input_native_drag.py`, `test_vnc_file_transfer.py` (synthetic Tauri drop events; real X11 XDND, #4936; real macOS/Windows drags, #4998) |
| EDITOR-01/STATUS/INDENT/LANG                                                                           | `tests/system/tests/test_editor.py`                                                                                                                                                                   |
| #504 (terminal auto-scroll)                                                                            | `tests/system/tests/test_terminal_auto_scroll.py`                                                                                                                                                     |
| MT-UI-06–08                                                                                            | `tests/system/tests/test_ui_state.py`                                                                                                                                                                 |
| MT-UI-17, 18, 20                                                                                       | _manual_ (OS window resize / dev favicon — not bridge-drivable)                                                                                                                                       |
| MT-UI-21                                                                                               | `tests/system/tests/test_sidebar_sections.py`                                                                                                                                                         |
| MT-UI-22–25                                                                                            | _manual_ (separator size/cursor, overflow scroll — visual)                                                                                                                                            |
| MT-AGENT (create/error/setup)                                                                          | `tests/system/tests/test_remote_agent.py` (create, failure row and its Show error, setup wizard vs. the password container)                                                                           |
| MT-AGENT (live connect/sessions)                                                                       | `tests/system/tests/test_remote_agent_live.py` (live connect + shells, child shell session, persistent-session reconnect, connected-agent menu — vs. the deployed-agent container, #995)              |
| MT-AGENT (update banner)                                                                               | `test_agent_update_banner_live.py` (surfacing, gates, dismiss) + `test_agent_update_apply_now_live.py` (Apply Now live deferred/busy vs. armed container — #1520/#1546)                               |
| MT-CRED-04–08                                                                                          | `tests/system/tests/test_credential_store.py`                                                                                                                                                         |
| MT-RECOVERY-01–06                                                                                      | `tests/system/tests/test_config_recovery.py`                                                                                                                                                          |
| MT-RECOVERY-07–12                                                                                      | covered by `test_connection_crud.py` / `test_credential_store.py` / `test_export_import.py` / `test_external_files.py`                                                                                |
| MT-XPLAT-01, 02                                                                                        | `tests/system/tests/test_cross_platform.py`                                                                                                                                                           |
| MT-SVC-01, 02, 03                                                                                      | `tests/system/tests/test_embedded_services.py` (SVC-01..11)                                                                                                                                           |
| MT-SVC-04, 05 (transfer)                                                                               | `tests/system/tests/test_embedded_services.py` (SVC-12 FTP, SVC-13 TFTP via curl)                                                                                                                     |
| MT-NET-01–09                                                                                           | `tests/system/tests/test_network_tools.py`                                                                                                                                                            |
| Multi-window (#1900/#1903/#1925)                                                                       | `tests/system/tests/test_multi_window.py` (open, move a live tab, restore after restart, close-with-live-tabs, Linux/Windows last-window quit — #3720)                                                |
| Workspace / session restore (TIN-013)                                                                  | `tests/system/tests/test_workspace_restore_ui.py` (split + tabs + groups → last-session restore, `--workspace` CLI launch, sidebar launch, multi-window workspace — #3778)                            |
| MT-NET-10, 12, 14, 17, 18                                                                              | `tests/system/tests/test_network_tools_live.py` (loopback + local stdlib servers; no Docker `network` profile)                                                                                        |
| MT-NET-13                                                                                              | `src/components/NetworkTools/PortScannerPanel.large-scan.test.tsx` (the warning is now a confirm modal, #1348)                                                                                        |
| MT-NET-16                                                                                              | `tests/system/tests/test_network_tools_traceroute.py` (compose profile `traceroute`: two routers + a target give three fixed hops; Linux only, unprivileged — see below)                              |
