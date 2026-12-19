# termiHub Python system-test harness

System/integration tests that drive the **real built app** over the
cross-platform WebSocket test bridge and own the lifecycle of the app and agent
processes. They run identically on Linux, Windows, and macOS — including macOS,
where the WebDriver-based E2E path cannot (no WKWebView driver; see ADR-5).

This is the Python side of the test architecture: a black-box client of the app
over the bridge protocol. The bridge command vocabulary is the
contract, kept in parity with the TypeScript dispatcher (`app/src/testbridge/`). See
[`docs/testing/test-bridge.md`](../../docs/testing/test-bridge.md) for the protocol.

> For the **run / implement / analyze iteration loop**, see
> [Development loop](#development-loop) below. Which test layer to use and how
> the lanes run in CI is in [`docs/testing.md`](../../docs/testing.md).

## Layout

| Path                               | Responsibility                                                           |
| ---------------------------------- | ------------------------------------------------------------------------ |
| `termihub_harness/protocol.py`     | Wire envelope encode/decode (mirrors `wsProtocol.ts`)                    |
| `termihub_harness/bridge.py`       | WebSocket bridge server + synchronous `Driver`                           |
| `termihub_harness/orchestrator.py` | `AppInstance` / `AgentInstance` process lifecycle                        |
| `termihub_harness/fixtures.py`     | Docker/Podman container fixtures (SSH, …)                                |
| `termihub_harness/transfers.py`    | FTP (stdlib `ftplib`) / TFTP (`tftpy`) download checkers (SVC-12/13)     |
| `termihub_harness/os_input/`       | Real OS keys/pointer aimed at the test instance's PID (#4935)            |
| `tests/`                           | pytest tests + `fake_app.py` (a WS client stand-in)                      |
| `conftest.py`                      | `bridge` / `app` / `agent` / `ssh_fixtures` / `telnet_fixtures` fixtures |
| `pytest.sh` / `pytest.cmd`         | uv wrapper around `python -m pytest` (bootstraps the venv from uv.lock)  |

## How it works

The runner hosts the WebSocket server; the app connects **out** to it (so no
platform automation driver is needed). The app is launched with
`TERMIHUB_TEST_BRIDGE_PORT=<port>`, an isolated `TERMIHUB_CONFIG_DIR`, a
`TERMIHUB_LOG_DIR` inside it (`<config dir>/logs`: the app log, session transcripts
and `crash-reports/`, never your real log directory) and a private
`TERMIHUB_SPAWN_ENDPOINT` (so `AppInstance.run_cli(["spawn", …])` reaches
exactly that instance, never your own running termiHub), then a `Driver` drives
it:

```python
def test_app_lifecycle(bridge, app):
    app.start(bridge.port)
    driver = bridge.wait_for_app()

    driver.click("terminal-view-new-terminal")
    driver.terminal_input("echo HELLO")
    assert "HELLO" in driver.read_terminal()

    app.restart()                       # kill + relaunch
    driver = bridge.wait_for_app()      # re-acquire the bridge (issue #817)
    assert driver.get_state() is not None
```

## Quick start — the `pytest` wrapper

The easiest entry point is the **`pytest.sh`** / **`pytest.cmd`** wrapper in this
directory. It shells out to [uv](https://docs.astral.sh/uv/), which on first use
creates the virtualenv and installs the exact dependency set pinned in
`uv.lock`, then forwards **all arguments verbatim** to `python -m pytest` — so
you never type the `.venv` path and never set up the env by hand:

```sh
# Unix / macOS                         # Windows
./pytest.sh -m "not integration" -v    pytest.cmd -m "not integration" -v
./pytest.sh -m integration -k ssh -v   pytest.cmd -m integration -k ssh -v
./pytest.sh --collect-only -q          pytest.cmd --collect-only -q
```

The wrapper runs from `tests/system/` regardless of where you call it and is a
near no-op once the env is in sync. It requires `uv` on your `PATH` (install:
`curl -LsSf https://astral.sh/uv/install.sh | sh`, or the Windows installer);
pick a specific base interpreter with `UV_PYTHON=3.12` (a version) or a full
path. Every `uv run pytest …` command below can be written as `./pytest.sh …`.

Most tests run on only one nightly leg, so a missing import would otherwise
surface there as a `NameError`. Per-PR CI and `scripts/check.sh` lint the harness
for undefined and unused names with the ruff pinned in `uv.lock` (#7396). Run it
from `tests/system/`:

```bash
uv run --frozen --only-group lint ruff check
```

## One command — `scripts/test-system-py.sh`

`pytest.sh` only runs pytest; an **integration** test additionally needs the app
**built** and its Docker **fixtures up**. The repo-level
**[`scripts/test-system-py.sh`](../../scripts/test-system-py.sh)** (+ `.cmd`)
wraps all three steps so you run one command instead of the build → fixtures →
pytest dance:

```sh
# Build a debug app if needed, then run one suite, stop on first fail, stream logs
./scripts/test-system-py.sh --debug -k sftp_infra -x -s

# Bring up only the SSH fixtures, then run the SSH integration tests
./scripts/test-system-py.sh --fixtures "ssh-password ssh-keys" -m integration -k ssh

# Skip the build (reuse the existing binary), run only the fast machinery suite
./scripts/test-system-py.sh --skip-build -m "not integration"

# Just print the resolved plan (profile, build action, fixtures, pytest args)
./scripts/test-system-py.sh --dry-run --debug -k ssh
```

It builds only when the binary is **missing or stale** (a source file is newer),
honoring `--debug` for the fast loop (see [Faster loop](#faster-loop-build-a-debug-app));
pins the harness to the profile it built via `TERMIHUB_TEST_APP_BINARY`; brings
up only the `--fixtures` you name (left running, like the harness's own
fixtures); and forwards every other argument to `pytest.sh`. Use `--` to forward
a token that looks like a runner flag (e.g. `-- --debug`). Fixtures need a
running container runtime (`CONTAINER_CMD=podman` to force Podman).

## Confirming a `data-testid` — the catalog

Stale or dynamic selectors are the #1 authoring error when porting a test. Before
guessing, regenerate and check `testid-catalog.md` — a generated index of
**every** `data-testid` the app renders, scanned from `app/src/**`. It is a local,
git-ignored artifact (not committed): run the generator to produce it, or let the
autoformat hook refresh it after a `.ts`/`.tsx` edit.

- **Literal** ids match exactly (`connection-editor-save`).
- **Dynamic** ids show a `*` glob for the interpolated part — a row keyed by name
  renders `file-row-*`, a prefixed action renders `*-download`. Build the real id
  from the static part (`file-row-${entry.name}` → `file-row-myfile.txt`).
  The _values_ column says how the drift guard (`scripts/internal/check-testid-drift.py`)
  matches the glob. A `registry` glob accepts only the listed members, read from
  a TypeScript union or const array: `settings-nav-apperance` fails per PR. A
  `dynamic` glob (file names, indexes) or a `caller stem` accepts any suffix.
  When you add a templated id that the harness uses, classify it in
  [`testid-templates.json`](testid-templates.json). Otherwise the guard reports
  it as `unclassified` (#5341).
- **Indirect** ids are passed in by a prop at the call site; the real id is
  defined where the component is used, not at the `data-testid`.

Regenerate it whenever you want a fresh reference (the catalog is not committed,
so a stale one never breaks CI):

```sh
python scripts/internal/build-testid-catalog.py            # rewrite the local catalog
python scripts/internal/build-testid-catalog.py --stdout    # print without writing
```

## Test inventory & coverage gaps

The testid catalog answers _"does this selector exist?"_. It does **not** answer
_"what do we verify for feature X (automated **and** manual), and which features
have **zero** coverage?"_ — the harness is discoverable only by the
`test_<feature>.py` filename convention plus `pytest --collect-only`, with just
the `integration` / `manual` markers. `scripts/internal/build-test-inventory.py` builds
that missing **test → feature** map (#1950).

It **statically introspects** the test modules with the stdlib `ast` module (the
same stdlib-only approach as the testid catalog) rather than importing them, so
it runs anywhere — no `.venv`, no dependencies, no app build. It emits Markdown +
JSON at `tests/system/test-inventory.{md,json}` (local, git-ignored artifacts,
regenerated — never committed, for the same per-branch staleness reason as the
testid catalog, #1528):

```sh
python scripts/internal/build-test-inventory.py            # rewrite the local .md + .json
python scripts/internal/build-test-inventory.py --stdout    # print markdown, no write
python scripts/internal/build-test-inventory.py --json      # print json, no write
```

Each test is mapped to:

- **feature** (category) — the `test_<feature>.py` filename stem, or an explicit
  `@pytest.mark.category("ssh")` override on the test / class / module
  `pytestmark` (use it to roll several files up under one feature, e.g. the
  `test_ssh_*.py` suites under `ssh`).
- **lane** — `manual` when the `manual` marker applies, else `automated`.
- **platforms** — `linux` / `macos` / `windows`; narrowed (best-effort) from a
  recognized `skipif` gate such as `skip_on_non_windows` or
  `sys.platform == 'darwin'`.

The **"Features with no coverage"** section flags entries in the generator's
curated `FEATURE_AREAS` map that have **no** automated and **no** manual test —
that map is the source of truth for _"what features do we track"_, so add a row
there when you add a feature. A **"Categories not mapped to a feature area"**
section guards against the map drifting behind new suites.

CI runs the report on every harness change and **ratchets** it (#3755): the
committed [`test-inventory-baseline.json`](test-inventory-baseline.json) lists
today's gaps (areas the per-PR gate does not exercise, and areas with no test at
all), and the step fails when a **new** area joins either list. Existing gaps are
grandfathered, so only a regression fails:

```sh
python scripts/internal/build-test-inventory.py --check-baseline    # the CI gate
python scripts/internal/build-test-inventory.py --update-baseline   # drop gaps you closed
```

`--update-baseline` only removes gaps; it never adds one. If a new gap is
deliberate, add it to the baseline by hand in the same PR so the reviewer sees
it. Grouping/gap/ratchet logic is unit-tested in `tests/test_test_inventory.py`.

## Setup (manual, if you prefer)

```sh
cd tests/system
uv sync              # create .venv and install the locked dependency set
```

The dependencies live in `pyproject.toml` (pinned in `uv.lock`): `tftpy` (a real
TFTP client for the SVC-13 transfer check) and `pyftpdlib` (an in-process FTP
server used only by the app-independent `test_transfer_checkers.py` tests). The
Embedded Services FTP check itself relies only on the always-present stdlib
`ftplib`. After changing a dependency, run `uv lock` to refresh the lockfile.

All commands below run from `tests/system/`. They use `uv run pytest`, which
keeps the env in sync from `uv.lock` automatically; after a `uv sync` you can
also invoke `./.venv/bin/python -m pytest` directly, or `source
.venv/bin/activate` and just write `pytest`.

## Test groups

Tests split into two groups via the `integration` marker. **Only the
`integration` group launches the real app** — the rest run against a fake app, so
no window or terminal ever appears (that is expected, not a failure).

| Group       | Files                                    | Launches the real app?         | Needs a build?                 |
| ----------- | ---------------------------------------- | ------------------------------ | ------------------------------ |
| machinery   | `test_protocol.py`, `test_roundtrip.py`  | ❌ No — drives a **fake app**  | No — runs anywhere             |
| integration | `test_app_lifecycle.py` (`@integration`) | ✅ Yes — the built desktop app | Yes — `pnpm tauri build` first |

The **machinery** tests exercise the harness plumbing (bridge server, response
correlation, `Driver`, sequential connections) against a `FakeApp` — a Python
WebSocket client that stands in for the in-app bridge. They are fast and need no
build, but they **do not** start the app or a terminal. A name containing
`fake_app` is the giveaway.

> 💡 **Want to see the real app launch?** Run an **`integration`** test
> (`pytest -m integration -v -s`). It opens the app window briefly (~2 s — the
> test kills it on teardown, and the kill/restart step launches it twice), and
> `-s` streams the app's logs (`Test bridge WebSocket transport enabled`,
> `Spawning local shell`, …) as proof it ran.

Integration tests **auto-skip** when the app/agent binaries are not built, so a
plain `pytest` never errors for a missing build — it just skips them.

## Listing tests

```sh
uv run pytest --collect-only -q     # every test id
uv run pytest --markers             # marker groups (incl. integration)
```

## Running everything

```sh
uv run pytest           # all (integration auto-skips if not built)
uv run pytest -v        # one line per test
```

## Running specific suites / tests

```sh
# Only the fast machinery suite (fake app, no build, no window), by marker:
uv run pytest -m "not integration"

# Only the integration suite (launches the real app; build it first), by marker:
uv run pytest -m integration

# A single file:
uv run pytest tests/test_roundtrip.py

# A single test by node id:
uv run pytest tests/test_app_lifecycle.py::test_app_lifecycle

# By name substring (matches across files):
uv run pytest -k restart
uv run pytest -k "roundtrip or protocol"
```

## Running the integration suite

```sh
# from the repo root — build the app once (test flags required; see the note below)
scripts/internal/build-system-test-app.sh
cargo build --release -p termihub-agent  # only needed for agent tests
cd tests/system
uv run pytest -m integration -v -s
```

### Faster loop: build a debug app

The harness resolves the app binary in order: **`TERMIHUB_TEST_APP_BINARY`**
override → **release** (`pnpm tauri build`) → **debug** (`pnpm tauri build
--debug`). A debug build is much faster to rebuild, so the
frontend-change → run loop is far tighter:

```sh
# quicker than a release build (test flags required; see the note below)
scripts/internal/build-system-test-app.sh --debug
cd tests/system && ./pytest.sh -m integration -k sftp_infra -x -s
```

Point at an arbitrary binary (e.g. a bundle in a non-standard location) with
`TERMIHUB_TEST_APP_BINARY=/path/to/termihub`.

> **A hand-built test app needs test-only flags.** A bare `pnpm tauri build`
> produces a **release** app with the test scaffolding compiled out, so the
> harness cannot drive it. Build with the shared recipe script (CI and
> `scripts/test-system-py.sh` use it too, so the flags cannot drift, #3664):
>
> ```sh
> scripts/internal/build-system-test-app.sh [--debug]
> # runs: VITE_TEST_BRIDGE=1 pnpm tauri build [--debug] \
> #         --features "mock-remote-desktop test-bridge"
> ```
>
> The harness checks the binary before launching it. An app built without the
> bridge fails at once with `MissingTestBridgeError` instead of timing out with
> "no app connected to the bridge".
>
> - **`--features test-bridge` + `VITE_TEST_BRIDGE=1`:** the WebSocket
>   bridge and its CSP relaxation are compiled out of release builds, and the
>   frontend ignores the activation signals in a production build unless
>   `VITE_TEST_BRIDGE=1`. Both are required for the bridge to connect. The
>   bridge's CSP relaxation re-adds, at startup, only the loopback `ws://` its
>   client needs (the production CSP drops it, #2059); there is no separate
>   `--config` CSP overlay any more (#3628).
> - **`--features mock-remote-desktop`:** a test/demo backend must not
>   ship in a release, so a hand-run `pnpm tauri build` no longer registers the
>   "Mock Remote Desktop" connection type; this opts it back in.
>
> The recommended `./scripts/test-system-py.sh` and the nightly
> `system-integration.yml` pass all of this for you — prefer them over a manual
> build.

### Failure artifacts

When an **integration** test fails, the harness writes a diagnostic bundle to
`tests/system/artifacts/<nodeid>/` (git-ignored) — `state.json` (the store
snapshot), `terminal.txt` (the terminal buffer), and `app.log` (the captured app
stdout/stderr). This makes a CI or headless failure debuggable after the app has
been torn down. The path is printed at the end of the failing test.

### Reruns (`--reruns`)

The nightly lane retries a failed test (pytest-rerunfailures), and a retry runs
against the **same** class-scoped app. Two things keep a retry honest (#4829):

- **Every failed attempt's error is kept.** Under `--reruns`, each failing
  attempt also writes `attempt-<n>-failure.txt` into the bundle, so a retry that
  fails differently does not erase the first attempt's real error. The lane also
  passes `--rerun-show-tracebacks`, which prints those tracebacks in the summary.
- **A suite can reset before a retry.** Override `reset_before_rerun()` on the
  suite (it is a no-op by default) to return the app to a clean state; for open
  tabs, call `self.reset_tabs()` from `TabsUi`. A suite with a "starts empty"
  precondition (such as `test_performance.py`) must do this. If the reset fails,
  the retry errors with `RerunResetError` instead of a misleading precondition.

### Crash guard

Any crash of the app under test fails the run, even when a rerun passed (#6370):
an abnormal exit, a macOS crash report, the app's own crash report or a panic in
the app log. The terminal summary names the test, the attempt and the report,
and the reports are copied to `artifacts/crashes/`. See
[docs/testing/ci.md](../../docs/testing/ci.md#crash-guard).

## Useful flags

| Flag      | Effect                                                   |
| --------- | -------------------------------------------------------- |
| `-v`      | one line per test                                        |
| `-s`      | show stdout / app logs live (handy for `-m integration`) |
| `-x`      | stop at the first failure                                |
| `--lf`    | re-run only the last-failed tests                        |
| `-k EXPR` | filter by name substring / expression                    |
| `-m EXPR` | filter by marker (`integration` / `"not integration"`)   |

The quickest daily loop is `pytest -m "not integration"` (instant, no build); run
the full `pytest` after a `tauri build` when you want the real-app lifecycle check.

## Development loop

An integration test can only be _executed_ against a built test app, with the
Docker fixtures it needs up. Everything else in the loop takes seconds:

```mermaid
flowchart LR
    A[Build the test app once] --> B[Bring up only the<br/>needed Docker fixtures]
    B --> C[Author / edit test]
    C --> D[collect-only preflight]
    D --> E[Run one targeted test<br/>-x -s, --delay4user to watch]
    E -->|fail| F[Analyze: state dump,<br/>terminal buffer, app logs]
    F --> C
    E -->|pass| G[Widen: run the<br/>full suite]
    C -->|frontend testid change| A
```

### Run

Once per session, from the repo root:

```sh
scripts/internal/build-system-test-app.sh            # add --debug for a faster build
cargo build --release -p termihub-agent              # only for agent tests
docker compose -f tests/docker/docker-compose.yml up -d ssh-password ssh-keys
```

The test flags the build script sets are required: the test bridge and its CSP
relaxation are compiled out of a plain release build, so a bare
`pnpm tauri build` cannot be driven. The harness also brings fixtures up on
demand, but starting them by hand keeps the first test from paying the image
build and leaves them warm: the harness never tears them down between runs, so
only the app relaunches, once per suite class.

Then iterate from `tests/system`:

```sh
./pytest.sh -m integration -k sftp_infra -x -s
./pytest.sh tests/test_sftp_infra.py::TestSftpInfra::test_sftp_lists_remote_files -s
./pytest.sh --lf
```

- **`-k <substr>`** or a full **node id** runs exactly one suite or test.
- **`-x`** stops at the first failure, so you read one error, not twenty.
- **`-s`** streams the app's own stdout (`Spawning local shell`, bridge connect
  lines): the quickest sign that the app actually did something.
- **`--lf`** / **`--ff`** replay just the last failures while you fix them.
- **`--delay4user`** turns on the `self.delay4user(...)` sleeps so you can
  follow each step by eye (see [Watch-along mode](#watch-along-mode---delay4user)).

### Implement

1. **Reuse mixins.** `termihub_harness/ui/` already drives terminals, tabs,
   the sidebar, connections, SSH, SFTP, the local file browser, the Monaco
   editor, credentials, monitoring and settings. A suite lists the mixins it
   uses ahead of `SystemTest` in its bases; the closest existing test is the
   best template (for example `test_ssh_sftp_cwd.py` for SFTP-browser flows).
2. **Verify every `data-testid` against current source.** Many are dynamic
   (`${prefix}-download`, `file-row-${name}`), so grep the template and the
   prefix, not only the literal. Where the app lacks a stable id the test needs,
   add one rather than scraping the DOM (see
   [the catalog](#confirming-a-data-testid--the-catalog)).
3. **Assert on store state, not pixels.** Prefer `driver.get_state("dot.path")`
   (`editorStatus`, `editorDirtyTabs`, `terminalExitedTabs`) and
   `read_terminal()` (logical lines, not canvas scraping) over visual checks.
4. **Preflight with `--collect-only`** after every edit: it catches import
   errors, a bad mixin name, a typo'd fixture and MRO mistakes in milliseconds,
   without a build.
5. **A step only a person can check** (an OS-native dialog, a visual judgement)
   becomes a guided-manual test (see [Guided-manual tests](#guided-manual-tests---manual)),
   so coverage is never silently lost.

### Analyze

When a targeted run fails, check these in order of cost:

| Signal                       | How                                              | Tells you                                              |
| ---------------------------- | ------------------------------------------------ | ------------------------------------------------------ |
| The assertion + `what=` text | `wait(..., what="the SFTP browser path")`        | _which_ condition timed out, in words                  |
| App stdout                   | `-s`                                             | did the app boot, connect the bridge, spawn the shell? |
| Store snapshot               | `self.driver.get_state()` (no path = whole tree) | the exact app state at the point of failure            |
| Terminal buffer              | `self.driver.read_terminal()`                    | what the shell actually printed                        |
| Element presence             | `self.driver.exists(testid)` / `get_text`        | is the id wrong or renamed, or just not there yet?     |
| Step-by-step replay          | `--delay4user -s`                                | _where_ in the flow the UI diverges, by eye            |
| Failure artifacts            | `tests/system/artifacts/`                        | screenshot, terminal text and app log of the failure   |

- A `BridgeError` inside `wait()` (for example "no active terminal") usually
  means **not ready yet**; `wait()` already retries it. A genuine timeout means
  the predicate never became true: dump `get_state()`.
- "Element not found" is almost always a **stale or dynamic test id**: confirm
  it in `app/src/**` and check whether it is name-suffixed.
- Re-run with `--lf -x` while fixing; widen back to the suite once green.

## Writing a new test

Integration suites subclass **`SystemTest`** (from `termihub_harness`), a thin
base that owns the per-suite lifecycle, the `wait` polling primitive, and the
`delay4user` watch-along hook. Everything that _drives the UI_ lives in focused,
composable **`*Ui` mixins** (issue #831); a suite lists exactly the ones it needs
ahead of `SystemTest` in its bases, so each file declares what it touches and
stays within the size guideline. Add the file under `tests/` and mark it
`integration` — pytest discovers `test_*.py` automatically.

```python
# tests/test_my_feature.py
import pytest

from termihub_harness import SystemTest, TerminalUi

pytestmark = pytest.mark.integration  # auto-skips when the app is not built


class TestMyFeature(TerminalUi, SystemTest):
    def test_echo_runs_in_a_shell(self):
        self.ensure_terminal()                      # open a terminal, wait for the prompt
        self.run_command("echo hello-world")        # type a command (newline appended)
        assert "hello-world" in self.wait_for_output("hello-world")

    def test_state_is_introspectable(self):
        # Runs against the SAME app instance as the test above.
        assert isinstance(self.driver.get_state(), dict)

    def test_survives_a_restart(self):
        self.restart_app()                          # kill + relaunch, driver re-acquired
        self.ensure_terminal()
        self.run_command("echo after-restart")
        assert "after-restart" in self.wait_for_output("after-restart")
```

### How a suite runs (per-suite clean environment)

```
class setup ──► test_a ──► test_b ──► … ──► class teardown
  • fresh isolated config dir                  • kill the app
  • launch the app once                        • close the bridge
  • acquire self.driver                         • remove the config dir
        (tests share this one instance, run in order)
```

Each **suite (class)** gets a clean app set up once and shared by its tests; the
next suite gets its own fresh app. Use a **new class** to force a clean app/state;
use a **new method in the same class** to keep running in the existing instance.

The app never reads or writes your `~/.ssh/known_hosts` (#4339). Each harness
process (each xdist worker) owns a temp `known_hosts` file
(`termihub_harness.known_hosts`), and every launch passes it to the app as
`TERMIHUB_TEST_KNOWN_HOSTS_FILE`, which only a test-bridge build honours. The
throwaway sshd endpoints pre-trust their host keys there. A suite that needs the
app to miss a variable from your environment lists it in `unset_app_env` (for
example `("SSH_AUTH_SOCK",)`). A suite that needs to set one overrides the
`extra_app_env(request)` classmethod, which runs once before the app launches
and returns the variables; `test_ssh_agent_auth.py` uses it to hand the app a
private `ssh-agent` socket (`PrivateSshAgent`) as `SSH_AUTH_SOCK`.

### What `SystemTest` (the base) gives you

| Member                                     | Purpose                                                                                                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `self.driver` / `self.app` / `self.bridge` | the suite's live `Driver` / app / bridge                                                                                                                                        |
| `self.wait(predicate, *, timeout, what)`   | poll until truthy (retries on `BridgeError`)                                                                                                                                    |
| `self.restart_app(between, args=[...])`    | kill + relaunch, re-acquiring `self.driver`; `between` runs while the app is down, `args` are extra CLI args for that launch only (e.g. `["--workspace", name]`)                |
| `self.adopt_app_self_restart()`            | follow an app that restarted _itself_ (e.g. a backup restore's "Restore and restart"): wait for it to exit, track the relaunched process for teardown, re-acquire `self.driver` |
| `self.delay4user(seconds, reason)`         | watch-along sleep — only runs under `--delay4user`                                                                                                                              |

### UI-helper mixins (opt in per suite)

List the mixins a suite drives ahead of `SystemTest`, e.g.
`class TestX(ConnectionsUi, TabsUi, SystemTest):`. Some mixins call into others
at runtime (noted below), so include the dependencies too — they compose freely
because each only borrows `self.driver` / `self.wait` from the base.

| Mixin              | Drives                                                                  | Also needs              |
| ------------------ | ----------------------------------------------------------------------- | ----------------------- |
| `TerminalUi`       | `ensure_terminal` / `run_command` / `wait_for_output` / `has_terminal`  | —                       |
| `TabsUi`           | `tab_count` / `find_tab` / `active_tab` / `switch_to_tab` / `close_tab` | —                       |
| `LayoutUi`         | `leaf_count` (splits) / `set_sidebar_visible`                           | `TerminalUi`            |
| `SidebarUi`        | `switch_to_files_sidebar` / `switch_to_connections_sidebar`             | —                       |
| `ConnectionsUi`    | connection editor + connection-list flows (`create_ssh_connection`, …)  | —                       |
| `PasswordPromptUi` | `handle_password_prompt` / `cancel_password_prompt`                     | —                       |
| `SshUi`            | `connect_ssh_password` (one-call connect)                               | Connections/Prompt/Term |
| `MonitoringUi`     | `monitoring_visible` / `wait_for_monitoring_stats` / refresh / dropdown | —                       |
| `SftpUi`           | `connect_sftp_browser` / `file_browser_path`                            | `SidebarUi`/`Prompt`    |
| `SettingsUi`       | `open_settings_tab` / `open_settings_category` / experimental toggle    | `SidebarUi`             |

The plain name→element lookups (`find_connection` / `find_folder`) stay free
functions in `termihub_harness.ui` so they remain unit-testable without an app.

#### Sidebar toolbar actions — never click them directly

Sidebar toolbars (Connections header, Workspaces, Automations, …) are a
width-responsive `ResponsiveToolbar` (#4709, #4824): every action is a labelled
button while they all fit, otherwise only the `primary` action stays inline and
the rest move into one overflow "…" menu, whose items are only mounted while it
is open. Workspaces already collapses at the default 260px sidebar width, so a
bare `self.driver.click("workspace-save-current-btn")` waits forever (#4838).
Every mixin inherits two helpers that handle both forms; pass the action's
`data-testid` (inline button and menu item share it) and the toolbar's overflow
trigger testid:

```python
self.invoke_toolbar_action("workspace-save-current-btn", overflow="workspace-toolbar-overflow")
# Only reveal it (opens the menu if needed; returns True when it did — close it with Escape):
opened = self.reveal_toolbar_action("connection-list-new-folder",
                                    overflow="connection-list-new-menu")
```

| Toolbar                             | Overflow trigger testid       |
| ----------------------------------- | ----------------------------- |
| Connections New ▾ (#5848)           | `connection-list-new-menu`    |
| Connections "…" (tree tools, #8144) | `connection-list-tree-menu`   |
| Workspaces                          | `workspace-toolbar-overflow`  |
| Automations "…" (+ tree tools)      | `automation-toolbar-overflow` |
| Services                            | `services-more`               |

### Tests that need container fixtures (SSH/serial/telnet)

The infrastructure suites reuse the **containers in
[`tests/docker/docker-compose.yml`](../docker/docker-compose.yml)** as black-box
fixtures — only the driver changed, the containers stay (epic #799). The harness
owns bringing them up: depend on the session-scoped **`ssh_fixtures`** fixture
(`@pytest.mark.usefixtures("ssh_fixtures")` on the class) and it runs
`<runtime> compose up -d ssh-password ssh-keys` once per session, then waits for
each published SSH port to accept a connection. When no container runtime is
available the suite **skips cleanly** rather than failing, so a plain `pytest`
still works on a machine without one. Only a missing runtime skips, though: when
`compose` runs against a working daemon and fails (a container-name conflict, a
bad compose file, a build error) the harness raises `ComposeFixtureFailed` with
`CI` set, so the test errors instead of silently skipping (#4103). So does a
fixture timeout on a working runtime: a `compose` timeout, a port that never
opens, a server that never greets or answers (#4315). Off CI the same failures
still degrade to a skip. The nightly lanes additionally fail on any skip their
committed allowlist ([`skip-allowlist.d/`](skip-allowlist.d/), one JSON
fragment per file) does not expect, or more skips than a lane's summed budget —
see `termihub_harness/skip_guard.py` and
[Adding an allowlisted skip](../../docs/testing/ci.md#adding-an-allowlisted-skip).

**Docker or Podman** — the runtime is detected like `scripts/test-system.sh`:
a `CONTAINER_CMD` env override wins; otherwise Docker is preferred and Podman is
the fallback, choosing whichever CLI exists _and_ whose daemon/machine answers
`<cmd> info`. (Readiness is a TCP port probe, not `compose --wait`, because
Podman's compose provider may not support that flag.) Force a runtime with
`CONTAINER_CMD=podman`.

> **Compose version:** `tests/docker/docker-compose.yml` uses build
> `additional_contexts`, which needs **Docker Compose v2.17+** (or a Podman
> compose provider of similar vintage). An older Compose rejects the file with
> `Additional property additional_contexts is not allowed` — the suite surfaces
> that exact message in its skip reason. Update Docker Desktop / the compose
> plugin if you hit it.

Telnet works the same way: depend on **`telnet_fixtures`** to bring up the
`telnet-server` container (`TELNET_PORT` 2301). The **serial** suite
(`test_serial.py`) needs **no** container: live serial I/O depends on the
function-scoped **`serial_echo_pair`** fixture, which starts a host-side `socat`
PTY pair with an echo loop on one end (`termihub_harness.SerialEchoPair`). Point
the app at `pair.app_port` (typed into the editable port combobox, #854) and
every byte is echoed back; `pair.kill_socat()` makes the port vanish to exercise
the lost-port disconnect. Teardown stops only the `socat` the fixture started.
It skips cleanly where `socat` is missing (Windows, or not installed — `apt
install socat` / `brew install socat`).

Coordinates live in `termihub_harness` as constants: `SSH_PASSWORD_PORT` (2201),
`SSH_KEYS_PORT` (2203), `SSH_USERNAME` / `SSH_PASSWORD`, `SSH_KEY_PATH`, and
`TELNET_HOST` / `TELNET_PORT` (2301). To run the SSH suite live:

```sh
# Docker:
docker compose -f tests/docker/docker-compose.yml up -d ssh-password ssh-keys
# …or Podman (e.g. on Windows where Docker is unavailable):
podman compose -f tests/docker/docker-compose.yml up -d ssh-password ssh-keys

# the app must include the bridge verbs the test uses (test flags required; see the note above)
scripts/internal/build-system-test-app.sh
cd tests/system && ./pytest.sh -m integration -k ssh -v -s   # or pytest.cmd on Windows
# (the harness can also bring the containers up itself; CONTAINER_CMD=podman forces Podman)
```

> The SSH connection-failure case needs **no** server, so it is not gated on
> `ssh_fixtures` and runs even without a container runtime (it still needs the
> built app).

### Watch-along mode (`--delay4user`)

Sprinkle `self.delay4user(seconds, reason="…")` wherever following along by eye
matters, setting the duration per call (longer for changes that are hard to
spot). It is a **no-op by default**, so CI, AI-agent, and normal runs skip every
delay and run at full speed. To actually watch the UI, add the boolean flag:

```sh
# insert the delays so a human can see each step (use -s to also see the app):
uv run pytest -m integration --delay4user -s
```

Each delay prints `⏸  delay4user: sleeping 2.0s — <reason>` so it is clear what
is being shown.

### Guided-manual tests (`--manual`)

Some checks are irreducibly manual — a native OS dialog, xterm-canvas color
fidelity, cursor blink — but the _setup_ around them is fully automatable. A
**guided-manual test** is a normal `pytest` test that does all the automatable
work through the usual mixins, then calls an operator prompt for just the human
bit. Mark the suite (or method) `@pytest.mark.manual` and mix in `ManualUi`:

```python
@pytest.mark.integration
@pytest.mark.manual
class TestExport(ConnectionsUi, ManualUi, SystemTest):
    def test_export_native_dialog(self):
        self.create_local_connection(unique_name("demo"))   # harness setup
        self.manual_step(                                    # the human bit
            "Open Settings → Import & Migration → Export Connections… and save the file.",
            "A native Save dialog appears and writes a JSON file.",
        )
```

A native file dialog alone no longer needs an operator: stub its result with
`self.driver.stub_native_dialog("save", path)` before the click that opens it
(#4122, see [docs/testing/test-bridge.md](../../docs/testing/test-bridge.md)). The example above
is only an illustration of the operator verbs.

Operator verbs on `ManualUi`:

| Call                                   | Behavior                                                     |
| -------------------------------------- | ------------------------------------------------------------ |
| `self.manual_step(instr, expected)`    | print, wait for Enter, ask pass/fail/skip; fail → test fails |
| `self.manual_confirm(question)`        | yes/no prompt → `bool`                                       |
| `self.manual_observe(instr, expected)` | like `manual_step`, attaches a screenshot once #900 lands    |

**Skip-by-default.** Without `--manual` (or with no interactive TTY) these tests
**skip** with a clear reason, so CI / AI-agent / normal runs stay green. Run a
single guided test interactively (use `-s` so the prompts reach your console):

```sh
./pytest.sh --manual -k guided_look_and_feel -s
# select a different platform's platform-scoped items:
./pytest.sh --manual --manual-platform=windows -s
```

A `manual-<ts>-<platform>-<arch>.{json,md}` report (pass/fail/skip + notes,
platform, timestamps) is written to `tests/reports/` (gitignored) at the end of
the session. Copy an existing suite such as
[`tests/test_guided_look_and_feel.py`](tests/test_guided_look_and_feel.py) as a
template. Every manual test lives here.

Tips:

- **Find `data-testid`s** in the React components (`app/src/**`), the
  local `testid-catalog.md` (generated, see above), or the selector constants reused by
  the harness mixins (`termihub_harness/ui/`).
- **Read app state** with `self.driver.get_state("some.dot.path")` to assert on
  the Zustand store (e.g. `activePanelId`).
- **Fast tests without a build** — to exercise harness/protocol behavior, drive a
  `FakeApp` instead (no `SystemTest`, no `integration` marker); see
  `tests/test_roundtrip.py`.
- **Lower-level control** — the function-scoped `bridge` / `app` / `agent`
  fixtures (in `conftest.py`) are still available for one-off tests that want to
  manage launch ordering themselves instead of subclassing `SystemTest`.

## Driver verbs

`click`, `type`, `select`, `context_menu`, `press_key`, `terminal_input`,
`exists`, `get_text`, `get_attribute`, `read_terminal`, `get_state`,
`screenshot` — the same vocabulary as the TypeScript `Driver`. `screenshot`
returns a PNG data URL of the rendered app (DOM rasterization; see
[`docs/testing/test-bridge.md`](../../docs/testing/test-bridge.md#screenshots-screenshot)) and is
also written into the failure-artifact bundle as `screenshot.png`.

UI elements with UUID `data-testid`s (connections, folders) are resolved by
**name** through `getState` via the `termihub_harness.ui` helpers (`find_connection`,
`find_folder`) and the `ConnectionsUi` suite mixin — find-by-name for
ids that are not stable. Tab lookups use the `TabsUi` mixin's
`find_tab` / `tab_count`.

## Orchestration

- `AppInstance(config_dir?)` — `start(bridge_port)`, `stop()`, `restart()`. Config
  dir is stable across a restart so the saved last-session survives. On Windows
  each instance pins its WebView2 user-data folder (via `WEBVIEW2_USER_DATA_FOLDER`)
  so `stop()` can reap the `msedgewebview2.exe` hosts, which live outside the app
  process tree and would otherwise leak across back-to-back runs (issue #1022).
  An app that outlives its test is ended after that test and reported; one that outlives its
  whole session is ended at the session's end (#5086, #6046). What a _finished_ session still
  left behind is ended by `test_os_input_desktop.py`, which fails and names the test that
  launched it. Only an app of this checkout's `target/` with a harness config dir, a bridge
  port and an owner session that is over is ever ended; anything else is only named.
  Each Windows instance also gives its PowerShells a private PSReadLine history
  with predictions off (#5055, `termihub_harness.psreadline`): a shim module named
  `PSReadLine` goes first on the app's `PSModulePath`, loads the real one and sets
  the history path from `TERMIHUB_TEST_PSREADLINE_HISTORY`. A test-bridge build
  keeps that `PSModulePath` for local shells (`TERMIHUB_TEST_SHELL_ENV_KEEP`),
  since `portable-pty` would put the registry value back. Without it every test
  app's shells share one history file, and a grade's prompt can show another
  app's command. termiHub itself still starts PowerShell untouched.
- `AppInstance(portable="marker" | "data")` — the **portable launch mode** (#3691).
  Every other launch sets `TERMIHUB_CONFIG_DIR`, which overrides portable mode.
  This mode instead copies the built app (the whole `.app` bundle on macOS) into
  a fresh portable root with a `portable.marker` file or a `data/` directory. It
  launches the copy **without** `TERMIHUB_CONFIG_DIR`, so `config_dir` is the
  app-resolved `<root>/data/`. The captured log and the WebView2 folder live in a
  separate scratch dir. On Linux the installed-mode profile is redirected to a
  throwaway `XDG_CONFIG_HOME`. `profile_config_dir()` plus
  `termihub_harness.portable.snapshot()` / `changed_paths()` check that nothing
  is written there. `kill_hard()` SIGKILLs the tree (a `kill -9`). A suite opts
  in with the `portable_mode` class attribute; see `tests/test_portable_mode.py`.
- `AppInstance(sandbox_profile=True)` — a normal launch whose installed-mode
  profile is redirected the same way (Linux XDG only), for the app and for
  `run_cli()`. A suite opts in with the `sandbox_profile` class attribute, so
  per-user OS writes such as shell-integration launchers stay in the scratch
  dir. `run_cli(args, binary=…)` runs another copy of the app against the same
  config dir. `termihub_harness.moved_binary` stages such a copy and only allows
  real registration on Linux or on CI; see `tests/test_shell_integration_moved.py`
  (#3691). `termihub_harness.shell_artifacts` reads back the
  registration itself (HKCU keys, Quick Action bundles, Linux file-manager
  surfaces), guards real-HKCU writes and serialises real registration across
  xdist workers; see `tests/test_shell_integration_artifacts.py` (#4963).
- `AgentInstance(host?, port?)` — `start()`, `stop()`, `restart()` for a
  `termihub-agent --listen` process, with process-tree teardown via `psutil`.

> **Note — agent↔app integration.** The harness can start/kill/restart an agent
> process, but the **desktop app currently connects to agents only over SSH**
> (not direct TCP). A full app↔agent reconnection test therefore needs an SSH
> fixture (a local sshd or the Docker SSH container) with the agent reachable
> there. That is tracked as a follow-up; the lifecycle test here covers the
> app's own kill/restart/reconnect.
