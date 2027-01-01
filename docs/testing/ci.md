# CI lanes and gates

The system/E2E suite runs in **two lanes**, split so per-PR CI stays fast while
the app-launching suites still run on a cadence:

- **Per-PR — collection + non-integration** ([`code-quality.yml`](../../.github/workflows/code-quality.yml) → _System-Test Harness_). Every PR that touches the harness (`tests/system/`) runs it with `-m "not integration"` — every push to `develop`/`main` runs it regardless, so it proves the harness _collects_ every test and the non-integration checks pass. It deliberately does **not** launch the built app or bring up Docker, keeping the check quick.
- **Nightly — integration lane on all three platforms** ([`system-integration.yml`](../../.github/workflows/system-integration.yml)). The `develop` nightly is dispatched by [`scheduled-dispatch.yml`](../../.github/workflows/scheduled-dispatch.yml) at 05:05 UTC so it runs `develop`'s copy of the workflow; the lane's own cron grades `main` weekly. The job builds the app (debug) and runs `-m integration`, which launches the **real per-platform build** and drives it through the bridge. Because the bridge needs no `tauri-driver`/WKWebView driver, this lane carries **Linux, macOS, and Windows** legs.

**linux-arm64 leg.** The bulk lane and the display-critical grades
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

**Daily linux-arm64 core + agent tests.** Between the weekly harness legs, the
cheap `arm64-core-agent-tests` job in the same workflow runs
`cargo test --locked -p termihub-core -p termihub-agent --all-features` natively on
`ubuntu-24.04-arm`. It runs on **every** run of the lane (the daily `develop`
dispatch, the weekly `main` cron and every release-candidate call), with no app build,
no Docker fixtures and no harness, so an aarch64-only regression in core or the agent
is red within a day and the daily lane's 36 h heartbeat
([Scheduled lanes](../contributing.md#scheduled-lanes-stay-dark-until-they-reach-main)) watches it. Fixture-backed tests
self-skip there; the weekly arm64 harness and the fixtures lane run them. `-f arm64=never`
drops the job; `-f arm64=unit` runs it alone (every harness job is skipped), the cheap way
to re-grade an aarch64 fix:

```bash
gh workflow run system-integration.yml --ref <feature-branch> -f branch=dispatched -f arm64=unit
```

Windows-on-ARM test execution is out of scope: only the release smoke runs the
Windows arm64 agent.

Together these grade the agent binary on aarch64, SSH and agent flows from an
aarch64 client, and the integration suite on aarch64. The arm64 `.deb` GUI launch
is covered by [Release Linux arm64 Smoke](../contributing.md#release-install-smokes). What
stays manual is what a hosted runner cannot be: a **real Raspberry Pi** (its kernel,
16K-page Pi 5 quirks, GPU/desktop session and real LAN, the optional
`test_real_hardware.py` agent walk) and the **physical USB serial adapter**
(MT-SER-09 physical variant).

**Grading a feature branch before merge.** A manual dispatch normally
picks `-f branch=develop|main|both` (dispatched with `--ref main`). To prove a
nightly-only fix on its own branch, dispatch the lane _from that branch_ with
the `dispatched` option, which checks out and grades the exact commit the run
was dispatched on:

```bash
gh workflow run system-integration.yml --ref <feature-branch> -f branch=dispatched
```

The run uses the **feature branch's copy** of the workflow, so the branch must
contain the `dispatched` option. Dispatched runs have their own concurrency group keyed on the dispatch
ref, so they never cancel (or get cancelled by) the scheduled nightly runs; a
re-dispatch of the same branch supersedes only that branch's older run.

> **Reading the coverage-gap report honestly.** Because the per-PR lane
> runs `-m "not integration"`, an `integration`-marked test is **not** merge-gate
> coverage — it only runs nightly. The test-inventory report
> ([`scripts/internal/build-test-inventory.py`](../../scripts/internal/build-test-inventory.py))
> therefore classifies each test into three lanes (`automated` = per-PR,
> `integration` = nightly, `manual` = operator) and leads with **"feature areas
> the per-PR merge gate does not exercise"** — areas covered only by integration
> or manual tests, where a regression can merge green. Do not read a `0` in that
> section as "fully tested"; it means the per-PR gate touches every area, not
> that every path is exercised. The section is **ratcheted**: CI fails
> when an area joins it that the committed
> [`tests/system/test-inventory-baseline.json`](../../tests/system/test-inventory-baseline.json)
> does not list, so the gap count can only shrink
> (`python3 scripts/internal/build-test-inventory.py --update-baseline` locks in a closed gap).
>
> **The ratchet also sees features the curated map does not know.** A
> test file whose category belongs to no feature area fails the gate until it is
> mapped in `FEATURE_AREAS` (which adds the area) or to `MACHINERY_CATEGORIES`.
> A change fragment with an `### Added` section must name the system test that
> drives the feature in the real app, or accept the gap with an issue; see
> [`docs/changes/README.md`](../changes/README.md#a-new-feature-names-its-system-test).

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
reds the lane, so a broken fixture can never silently skip whole suites.
The same goes for a fixture that times out after the runtime was found: a
`compose` timeout, a port that never opens, a VNC/FTP server that never greets or
an RDP server that never answers.

Every nightly lane also runs a **skip guard**. Each run lists its skipped
tests and their reasons in the terminal and the GitHub step summary, and a lane
that names itself in `TERMIHUB_SKIP_GUARD_LANE` fails on a skip reason that
the allowlist [`tests/system/skip-allowlist.d/`](../../tests/system/skip-allowlist.d/)
does not expect for that lane (each entry records _why_), on more skips than the
lane's budget, and when it ran nothing. The Linux leg also sets
`TERMIHUB_REQUIRE_FIXTURES=1`, which fails any "fixture unavailable" skip and a
missing RDP sidecar. Every lane runs under xdist (the serial ones with `-n 1`) so
the harness' per-phase hang guard arms: a hung test crashes its worker with a
dump of all stacks, the running processes, and the app's state, screenshot and
log tail under `tests/system/artifacts/`, and a replacement worker runs the
rest. The
same Docker-daemon boundary is why the live SSH-tunnel UI tests run on macOS
against the native loopback sshd instead (see ADR-5).

**A skip that waits for a fix names its tracker, and goes when the tracker
closes.** The Test Hygiene lane runs
`scripts/internal/check-skip-trackers.mjs` daily. It collects the issue numbers
cited in skip reasons: the `reason` of an allowlist fragment (plus an optional
`_tracker` key and "tracked in #N" / "until #N" in its `why`), the arguments of
`pytest.skip`, `pytest.xfail`, `mark.skip`, `mark.skipif` and `mark.xfail` in
the harness, and Rust `#[ignore = "..."]` reasons. It fails when one of them is
closed. A permanent skip may keep citing the closed issue that introduced it:
list that issue in
[`tests/system/skip-trackers-settled.json`](../../tests/system/skip-trackers-settled.json)
with one sentence on why the skip stays. `--list` prints the citations without
asking GitHub.

## Post-merge smoke

The static guards below bind test ids, UI copy and store keys per PR. They cannot
see a change in behaviour. The **Post-merge Smoke (Linux)** lane
([`post-merge-smoke.yml`](../../.github/workflows/post-merge-smoke.yml)) runs a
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
[`test_smoke_selection.py`](../../tests/system/tests/test_smoke_selection.py). That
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

## Rendered visual checks: eight shards

The [rendered visual checks](visual.md#ci) run post-merge in
[`code-quality.yml`](../../.github/workflows/code-quality.yml) as eight parallel
Playwright shards plus one merge job:

| Job                                      | Does                                                                                                                                                        |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _Rendered Visual Checks (shard 1/8–8/8)_ | `pnpm test:visual --shard=N/8`; uploads `visual-check-screenshots-N` and the blob report `visual-check-blob-N` (both kept 3 days)                           |
| _Rendered Visual Checks_                 | merges the blob reports, lists every failure, writes the counts and the failed and did-not-run tests to the job summary, uploads `visual-check-screenshots` |

The merge job is red when a shard is red or did not upload its blob report.
`visual-check-screenshots` holds every shard's screenshots, so read that
artifact, not the per-shard ones. Playwright splits the tests by count in file
order. The suite is about 3000 tests of about 5 s each on a runner, mostly the
fresh app boot per test, so a shard of eight takes 14–19 minutes plus about 3
minutes of setup and upload. Each shard keeps the same time bounds (45 min
Playwright `globalTimeout`, 50 min step, 60 min job); a shard that outgrows
them gets another shard (`VISUAL_SHARDS` and the matrix) rather than a higher
cap. Every shard runs to the end (`fail-fast: false`), so one red shard never
hides the others' results.

## Harness binding guard: test ids, UI copy and store keys

The harness names four kinds of thing in the app by literal. A static per-PR
check, `python3 scripts/internal/check-testid-drift.py` (Frontend Code Quality; no app
build, no Docker), binds all four, so a deliberate app change fails in its own
PR and not in a later nightly:

- **Test ids**: every `data-testid` a selector call uses exists in
  `app/src/**`.
- **UI copy**: every string literal the harness compares with rendered
  text — `driver.get_text(...)`, `get_attribute` for a copy attribute
  (`aria-label`, `title`, `placeholder`, `aria-description`, `alt`), a helper
  that returns one of
  them, or a local assigned from one — can be rendered by the app. It is bound
  when it occurs in a non-test source (`app/src/**`, or the Rust of `src-tauri`,
  `core` and `agent`, whose messages the UI shows), matches a message template
  (`"To save: {list}."`), is counted copy (`"3 items"` where the source reads
  `{count} items`), or is built from phrases that each occur there. Comments do
  not count, and single common words bind nothing.
- **Store keys**: the first segment of every `driver.get_state("<path>")`
  is a member of `AppState` (its slices included) or of the composed layout the
  test bridge adds.

Text the app does not own — a name the test typed, a server's own message — is
marked on the line of the literal, or on the line that defines the constant it
is compared through:

```python
assert "refused" in self.driver.get_text(ERR)  # unbound: sshd's own message
```

The marker needs a reason, and a marker that exempts nothing fails the check.
The rules live in [`scripts/internal/harness_binding.py`](../../scripts/internal/harness_binding.py);
its tests are `tests/system/tests/test_harness_binding.py`.

- **Attribute reads**: every `driver.get_attribute("<testid>", "<attr>")` with
  literal arguments names an attribute the element with that testid sets. The
  element's attributes are the props on its JSX tag, plus what a wrapper puts
  on its child: a `StatusBarTip` item keeps its text on `data-tooltip`, never
  `title`, and an `asChild` parent forwards its props. A tag that spreads props,
  or a component not given the attribute, is not decided, and its reads pass.

A read the check cannot see through is marked
`# attr-unbound: <reason>` on its line, with the same rules as `# unbound:`.
The rules live in
[`scripts/internal/harness_attribute_reads.py`](../../scripts/internal/harness_attribute_reads.py);
its tests are `tests/system/tests/test_harness_attribute_reads.py`.

## Runner-tool preflight

A lane missing a runner tool fails once, up front, instead of as one setup
error per test. Right after collection,
[`termihub_harness/tool_preflight.py`](../../tests/system/termihub_harness/tool_preflight.py)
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

## Adding an allowlisted skip

The skip allowlist is a directory of small JSON **fragments**, one per file, so
that test PRs never edit a shared number (two PRs raising one shared count
conflict, or worse, merge into a single raise). A fragment is an entry,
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
  budget.
- A fragment with both an entry and a `max_skips` also **caps** its entry: more
  counted skips matching it on a lane than its `max_skips` fails that lane, even
  when the lane total has headroom. The macOS/Windows container-fixture
  reasons (`5176-*.json`) are capped this way, so a suite that newly skips for
  "no Linux containers" is caught. To admit one more such skip on purpose,
  raise that fragment's cap in the same PR and say why.

To admit a new skip, **add a new file** named `<issue>-<slug>.json`. If the
reason is new, the fragment carries the entry and its `max_skips`. If the skip
reuses an existing reason, add a budget-only fragment (`why` plus `max_skips`).
Never raise a number in someone else's fragment (that reintroduces the
conflict), and keep the `why` specific so two PRs never add byte-identical
files. `baseline.json` holds the base per-lane budgets;
lower a number there only when a lane measurably needs fewer skips. On a
budget overrun the guard lists each contributing fragment and its count.

## Rerun report and rerun budget

The bulk lanes run `--reruns 2`, so a test that fails and then passes
on a retry is green. The OS-input lanes run `--reruns 0` and, like the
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
[`tests/system/rerun-budget.d/`](../../tests/system/rerun-budget.d/), in the same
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

Each bulk lane's budget is 3, and a test bounds every lane at 3.

**Repeat offenders.** The budget has no memory across nights, so a race
that passes on its retry every night would stay inside it. Each bulk leg uploads
its report as a small `rerun-report-<os>-<branch>` artifact, and the daily
**Test Hygiene** lane (`test-hygiene.yml`) runs
`scripts/internal/rerun-repeat-offenders.mjs` over the last five develop
nightlies. It fails when a test that passed only on a retry in the newest
nightly also did so in an earlier one. Only the newest night can trip it, so the
rule goes quiet as soon as the race is fixed. Find the root cause; do not
raise a budget for it.

Nothing in the harness files issues. The machinery tests are in
`tests/system/tests/test_rerun_budget.py`.

**A hung page does not cascade.** A suite shares one app across its tests, so a
webview that stops answering would make every later test and rerun of the
class wait out the command timeout on the same frozen page. Before each test and
attempt, if a command timed out since the last check, the harness sends the page
one cheap command. If that times out too, it relaunches the app and prints a
`[hung-webview]` line. Only the test that hit the hang fails. The failure bundle
of a hung page skips the terminal and screenshot probes after the state probe
times out (`probe-diagnostics.txt` says so). The checks are in
`tests/system/tests/test_rerun_hung_webview.py`.

## Stress repeat

A flake that shows up once in many nightlies cannot be counted there: the
nightly runs a test once and absorbs a failure with `--reruns 2`. The
dispatch-only **Stress Repeat** workflow
([`stress-repeat.yml`](../../.github/workflows/stress-repeat.yml)) builds the app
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

**Fixtures per OS.** Each shard prepares what the nightly's System-Test
Harness job prepares, once, before the repeats: the release agent and the
deployed-agent test binary (Linux: the static-musl build with cross-rs;
macOS/Windows: the host build). On `ubuntu-latest` the Docker fixtures come up
too: the profile-less SSH and telnet containers and the shared deployed-agent
containers (`remote-agent`, `remote-agent-pending-update`,
`remote-agent-kbdint`) are started, and the other profile images (VNC, RDP,
FTP, traceroute) are built and start in the first repeat that needs them. The
repeats share these fixtures: the driver runs every session with
`TERMIHUB_FIXTURES_NO_REAP=1`, so no session removes containers the job or an
earlier repeat started, and on Linux the job adds
`TERMIHUB_FIXTURES_PREBUILT=1`, so no session rebuilds an image, rebuilds the
agent or recreates a running container (`compose up --no-recreate`; a test
that asks for a fresh container, such as the real-swap one, still gets it). On `macos-latest` and `windows-latest` there is no
Linux container daemon; the SSH and deployed-agent suites use the native sshd
fixture, the telnet suites an in-test server, and the suites that need a
Docker container skip, as in the nightly. On Linux use `workers=1` for a
selection that needs a fixture the job does not start (VNC, RDP, FTP,
traceroute, network fault, SFTP stress): two sessions starting the same
container at once fail the first repeat on a name conflict.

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
and `send-input.txt`, the app log's `Sending input` byte lines).

**Rust tests (`kind=cargo`).** A flake in a Rust integration test, such
as the macOS plugin sandbox probe, is repeated the same way: the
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

**The SSH resize-then-type leg** runs on the Windows SSH Host lane instead, as a dispatch
mode: only the `bash` leg's SSH resize-then-type repro
(`crates/core/tests/resize_input_repro.rs`, control without and production with the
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

## Crash guard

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
| Dead web content process                     | the app's `renderer-process-gone kind=… window=…` log line (WKWebView WebContent ended)                                                   | same (WebKitGTK `web-process-terminated`) | same (WebView2 `ProcessFailed`)                                                       |

A stop or a `kill_hard()` by the harness is not a crash, and neither is an
exit with 0 or 1.

One test may cause a crash on purpose, to grade the recovery: the renderer-kill
grade (`tests/system/tests/test_renderer_recovery.py`) kills the app's
web content process. On macOS that process is found by its responsible process,
which every test app the runner starts shares, so the harness refuses a renderer
it cannot tell apart from another test app's, and CI runs this grade in the
macOS/Windows step that has the desktop to itself (`-n 1`), where it cannot hit
another worker's renderer. It declares exactly that crash with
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

## JS error gate

The real app can throw on every tab open and a bridge test still passes, so the
harness checks every test for JavaScript errors in the app under test:

1. Before a test's setup, conftest records where the app's error stream stands.
2. After the call phase, it reads the errors added since then. The preferred
   source is the bridge verb `getJsErrors` (see
   [test-bridge.md](test-bridge.md#javascript-errors-getjserrors)). That buffer
   records every `unhandledrejection`, uncaught `error` and `console.error`, and
   it exists only in the test-bridge bundle. If the bridge cannot answer (the page is dead), the source is the `app.log`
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

A new uncaught error fails the test that caused it, and the failure names the
error with its first stack frames. Set `TERMIHUB_JS_ERROR_GATE=annotate` to only
report while you investigate.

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

## Hermetic app profile and egress probe

The app under test must not reach the internet. Three layers keep it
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
fails, and the failure names the destination. Set `TERMIHUB_EGRESS_GATE=annotate` to only report
while you investigate a new destination. The report goes to the terminal
summary, the GitHub step summary and `artifacts/egress/<lane>.json`. For a local run behind
a proxy, `TERMIHUB_EGRESS_ALLOW` adds comma-separated CIDRs or `ip:port`
entries. An allowlist entry is one JSON file named `<issue>-<slug>.json`, with
a `nodeid` regex, a `remote` regex (searched in `ip:port`), or both, plus an
`issue` and a `reason`. The machinery tests are in
`tests/system/tests/test_egress.py` and `test_profile_defaults.py`.

## Docker Hub resilience in CI

The container-fixture jobs pull their base images (`ubuntu`, `debian`,
`nginx`, `alpine`, `rust`; list the fixture bases with
`scripts/internal/registry-mirror.sh fixture-images`) from Docker Hub. Pulled
unauthenticated, a busy day hits Docker Hub's per-IP limit on the shared
runners (`toomanyrequests`) and a Docker Hub hiccup (`Requesting bearer token:
invalid status code from registry 500`) reds unrelated PRs. Two layers, no
secret, keep that from happening:

- **Registry mirror.** The composite action
  [`.github/actions/docker-hub-mirror`](../../.github/actions/docker-hub-mirror/action.yml)
  runs right after checkout in every job that pulls a Docker Hub image: the
  `core-integration` and `polkit-dbus` jobs of
  [`integration-fixtures.yml`](../../.github/workflows/integration-fixtures.yml),
  the `system-integration` and `agent-docker-integration` jobs of
  [`system-integration.yml`](../../.github/workflows/system-integration.yml) (the
  nightly), and the `sandbox-docker` job of
  [`plugin-packaging.yml`](../../.github/workflows/plugin-packaging.yml).
  [`release-candidate.yml`](../../.github/workflows/release-candidate.yml) calls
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
  workstation. The Docker fixture image builds keep their own bounded retry.

**Test images the tests start themselves.** The Rust and Python
tests that start a public image (the `crates/core/tests/docker_*` suites, which also
run in the per-PR _Run Tests_ gate without the mirror action, the agent Docker
suites and `test_external_spawn.py`) never name a Docker Hub image. They use
the ECR Public mirror of the Docker library (`public.ecr.aws/docker/library`),
which has no anonymous Docker Hub pull limit, through one shared definition:
`crates/core/src/test_images.rs` (`ALPINE_3`, `ALPINE_LATEST`, `mirrored()`) for Rust
and `tests/system/termihub_harness/container_images.py` for Python. Their pull
helpers (`test_images::ensure_image`, the agent's `common::pull_test_image`,
`container_images.pull_image`) retry a `429` or transient registry error with
exponential backoff and give up at once on a permanent error. A new test that
starts a public image must take its reference from these modules.

ECR Public has no anonymous pull limit, but it has a data limit: it answers
`500: error from registry: Data limit exceeded` when that is used up. The Rust
and Python helpers therefore walk an ordered list of sources, `LIBRARY_MIRRORS`:
`public.ecr.aws/docker/library`, then `mirror.gcr.io/library`, then
`docker.io/library`. The list is defined in `crates/core/src/test_images.rs`; unit
tests keep the copies in `container_images.py` and `registry-mirror.sh` equal to it.
Each source gets 3 attempts (2 s and 4 s apart). A quota
error moves on to the next source at once. A mirror's copy is re-tagged as the
reference the test asked for, so tests keep naming `ALPINE_3`. When every
source fails, the pull reports one message that lists each registry and its
error, then skips, or fails under `TERMIHUB_REQUIRE_DOCKER`. `ensure_image`
caps each attempt at 30 s and the whole walk at 120 s, so the message arrives
well before the 180 s test timeout. The Python `pull_image` caps each attempt at
120 s and re-tags with `docker tag` / `podman tag`.

**Test image cache.** `.github/test-images.txt` lists the public images the
Rust tests start. A unit test keeps it equal to `TEST_IMAGES` in
`crates/core/src/test_images.rs`. The Linux _Run Tests_ legs restore a
`docker save` tarball of those images from the Actions cache, keyed on that
file, and load it before the tests. Then
`scripts/internal/registry-mirror.sh test-images --cache DIR` pulls anything
still missing through the same ordered fallback, so most runs pull nothing.
Only develop and main save the cache. The `test-images` input of the
`docker-hub-mirror` action pre-pulls the same list, into Docker, Podman or
both, in the `core-integration` job of `integration-fixtures.yml` and the
`agent-docker-integration` job of `system-integration.yml`.

`scripts/internal/check-script-headless.sh` runs the helper for real in the
_Shell Script Quality_ job: `configure` against temp files, `pull` against a
stub CLI that fails, retries, gives up and falls back to a local copy, and
`test-images` against a stub whose ECR source hits its data limit.

**Maintainer option: authenticated pulls.** If the mirror ever stops being
enough, add a `docker/login-action` step (pinned by SHA) before the
`docker-hub-mirror` step, logging in to Docker Hub with a read-only access
token stored as repository secrets (for example `DOCKERHUB_USERNAME` /
`DOCKERHUB_TOKEN`). Authenticated pulls get a higher per-account limit. It is
not wired in: it needs a secret only a maintainer can create, and secrets are
not available to pull requests from forks.

## Per-PR app-shell smoke

To give the merge gate _some_ app-boot coverage without the nightly lane's build
cost, the frontend Vitest job runs a lightweight shell-mount smoke
([`app/src/App.smoke.test.tsx`](../../app/src/App.smoke.test.tsx)). It mounts the whole
`App` component tree in jsdom against the default store state and asserts every
top-level region (activity bar, terminal view, status bar, sidebar) renders and
the `ErrorBoundary` did not trip. This catches a **broad boot/wiring break** — a
bad import, a removed provider, a hook that throws on mount, a store selector
that crashes on the initial state — on every frontend PR (in the Frontend Tests shards) and on all three
OSes post-merge (see the CI lanes in [contributing.md](../contributing.md)). It runs in a fraction of a second: a single
React-DOM `createRoot` mount, no app build, no Docker, all Tauri IPC stubbed in
[`app/src/test/setup.ts`](../../app/src/test/setup.ts). It deliberately asserts only the
coarse shell (fast, non-flaky); backend hydration and deep behavior stay with
the per-component tests and the nightly integration lane. The real per-platform
boot under CSP
([`tests/system/tests/test_csp.py`](../../tests/system/tests/test_csp.py)) remains a
nightly integration check — the two are complementary, not a substitute.

## Windows agent CI coverage

The remote agent (`crates/agent/`) is built and tested on Windows via dedicated CI jobs:

- **Build + test** ([`agent.yml`](../../.github/workflows/agent.yml)): the `build-windows` job (post-merge only, on push to `develop`/`main`) runs on `windows-latest`, builds the agent for `x86_64-pc-windows-msvc` (native MSVC — cross-rs cannot build the MSVC ABI), and runs `cargo test -p termihub-agent -p termihub-core --all-features`. The full workspace test suite (a superset of those tests) also runs on `windows-latest` via the [`code-quality.yml`](../../.github/workflows/code-quality.yml) `tests` matrix — on every PR that changes Rust, and post-merge.
- **Release artifact** ([`release.yml`](../../.github/workflows/release.yml)): the `agent-binaries-windows` job ships `termihub-agent-windows-x64.exe` and `termihub-agent-windows-arm64.exe` (cross-compiled from the x64 runner) alongside the Linux and macOS agent binaries on every tagged release.
- **No VC++ runtime dependency**: both jobs build the agent with the Visual C++ runtime linked statically and fail if the `.exe` imports `VCRUNTIME*.dll` / `MSVCP*.dll` ([`verify-no-vcruntime.ps1`](../../scripts/internal/verify-no-vcruntime.ps1) `-Exe`).

### Live-agent-TCP tests run serially on Windows

16 live-agent-TCP tests — 15 in `crates/agent/tests/local_agent_integration.rs` and 1 in `crates/agent/tests/tcp_listener_readiness.rs`, all named `live_agent_tcp_*` — each spawn a real `termihub-agent --listen` process and drive it over TCP. On the shared Windows test legs, cold-starting many agents at once alongside the rest of the suite oversubscribes the runner's few cores until an agent answers past any reasonable deadline (`Os { code: 10060, kind: TimedOut }`). The cause is environmental, so the tests run in isolation there:

- **The shared Windows legs skip them.** Code Quality's `Run Tests (windows-latest)` and `agent.yml`'s post-merge `build-windows` set `CI_RUST_TESTS_SPLIT_SERIAL=1`, which makes [`ci-rust-tests.sh`](../../scripts/internal/ci-rust-tests.sh) `bulk`/`heavy` pass `--skip live_agent_tcp_`.
- **A dedicated, blocking job runs exactly them, serially.** Code Quality's **`Agent Live Tests (Windows, serial)`** job runs `ci-rust-tests.sh serial`, i.e. only the `live_agent_tcp_*` tests with `--test-threads=1` (one agent cold-start at a time, nothing else on the runner) and `TERMIHUB_TEST_TIMING=1`, so a failure names the slow phase (gate wait, cold start or first RPC). It runs post-merge only: on every push to `develop`/`main` and on `workflow_dispatch`, never on a PR.
- **It cannot go green by running nothing.** The `serial` phase sums libtest's results and fails if any selected test was ignored or if fewer than `SERIAL_MIN_TESTS` ran — 24 on Linux/macOS, 26 on Windows (see `SERIAL_MIN_TESTS_DEFAULT` in the script for the breakdown). The `live_agent_tcp_` prefix is a naming contract: a new live-agent test must use it (or it runs in the shared parallel leg again), and bump `SERIAL_MIN_TESTS` when you add one.
- **Linux and macOS** leave the variable unset, so these tests run in the normal `bulk` phase.

Reproduce the Windows split locally with `CI_RUST_TESTS_SPLIT_SERIAL=1 scripts/internal/ci-rust-tests.sh list -p termihub-agent -p termihub-core` (proves bulk + heavy + serial partition the suite exactly) and `scripts/internal/ci-rust-tests.sh serial -p termihub-agent`.

> **Platform caveat (ADR-5):** the Python bridge system-test harness runs on all three OSes, but its Docker-backed **infrastructure** fixtures (SSH/telnet/serial containers) run against a Linux Docker daemon, and the smoke test's UI checks use `tauri-driver`, which has no macOS WKWebView driver. The Windows agent over a live SSH connection is therefore graded by the [Windows SSH host lane](native-lanes.md#windows-ssh-host-agent-deploy-connect-reattach-and-backends) and, on a real Windows host, by the guided-manual [`test_real_hardware.py`](../../tests/system/tests/test_real_hardware.py).
