# Product run

The product run exercises every feature of a built app end to end and captures each screen for review. It is **triggered by hand only**, never part of the per-PR or nightly lanes: tests marked `product_run` are deselected unless pytest gets `--product-run`, and the test inventory counts them as manual. A runner can execute it unattended on dispatch; see [Product run in CI](#product-run-in-ci).

```bash
./scripts/internal/product-run.sh            # opens the live progress page
./scripts/internal/product-run.sh --help     # --config, --build, --unattended, --keep-serving, --real-pointer
```

The test app downloads its remote agent from the release tag it was built with. `build-system-test-app.sh` builds a local test app against **develop's** agent (`dev-develop-latest`) whatever branch it is on, because any other branch would bake in main's `dev-latest`. Set `TERMIHUB_BUILD_BRANCH` to override; CI keeps its checked-out branch. The run report's header shows the tag as "remote agent …" (also in `run-info.json`).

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

- **Setup input:** optional `product-run.local.json` at the repo root (gitignored; template `.config/product-run.local.json.example`) for a Raspberry Pi SSH host, a serial device and RDP/VNC hosts. No secrets go into it. A step whose input is missing is reported as **not tested** with the reason.
- **Isolation:** the harness's temporary `TERMIHUB_CONFIG_DIR`/`TERMIHUB_LOG_DIR`, a scratch `HOME`/`XDG_*`/`ZDOTDIR`/`HISTFILE` under the run directory and an own keychain namespace (`TERMIHUB_DEV_NAME=product-run-<run id>`), whose items the script deletes at the end.
- **Output:** `tests/system/artifacts/product-run/<run id>/` with `index.html` (the page; it also works opened as a file), `status.json`, `results.json` (per step: id, title, status `pass`/`fail`/`not-tested`/`human`, evidence, screenshots), `shots/<step>.png` window captures found by the test app's PID (each taken only once the screen is settled: the `renderSettled` bridge query reports no visible lazy-load spinner or skeleton, the expected form visible, fonts loaded and two idle animation frames; a screen that never settles fails the step instead of capturing a spinner); a step that declares `expect_testid` must have that element in frame for its main capture, else the step fails as a clearly labelled **harness error (wrong screen)** and its failure capture never reaches a reviewer — a step whose body closes what it shows takes its main capture with `self.shot()` before that cleanup, and `shots/manifest.json` (step, what the screen should show, theme, window size) for the UI-review agents.
- **Phases:** the core checklist (`test_product_run.py`), SSH (`test_product_run_ssh.py`: host-key prompt, remembered and changed keys, key / passphrase / agent / password / keyboard-interactive auth, jump host, server-side drop + Reconnect, bastion drop + auto-reconnect, Raspberry Pi) and the SFTP file browser (`test_product_run_files.py`: list, navigate, create, rename, delete, upload, download, drag, long path, remote → local paste) and the maintainer's UI complaints (`test_product_run_complaints.py`: automations listed by name with no step count; the file browser's one-line action row with a "…" menu; long paths that keep the leaf folder visible; graded from the `measureElement` bridge verb at the normal and the minimum sidebar width). Connection-type icons (`test_product_run_type_icons.py`): an SSH, a VNC and a local connection show three different sidebar glyphs, read from the `data-icon` attribute of each row's `connection-icon-<id>`; SSH is never a Wi-Fi glyph and VNC never the `>_` glyph. Credential feedback (`test_product_run_credential_feedback.py`): switching to a master password is confirmed once (the banner, no toast), a wrong master password leaves Unlock the primary button and marks the field invalid, and the OS Keychain switch confirmation names its action and says the vault is kept. Security with no storage (`test_product_run_cred_none_state.py`): the storage-off lines name the options as their cards do ("OS Keychain or Master password") and no New shared credential or Open backup & restore button is offered. Settings grouping (`test_product_run_settings_grouping.py`): the nav groups settings by object (Connections with Connection defaults, Serial, Monitoring and External files; Automation with Schedules; Plugins and Open in termiHub under General; Backup & restore and Import & migration under Security and data; only X server and Portable mode folded under Advanced), Settings ▸ Schedules opens the one list in the Automations sidebar instead of showing a second one, Security points to Backup & restore instead of its own password export, and Backup & restore restores an older password export. Restore with no storage (`test_product_run_restore_storage_off.py`): the restore preview says "Credentials will not be restored.", names the options in the Credentials row, offers "Set up storage…" (the storage chooser, after which Credentials can be restored), and "Restore and restart" is a filled button, never the Preview success state. Restore defaults (`test_product_run_backup_restore_defaults.py`): the restore preview never defaults to Replace (mergeable sections start ticked on Merge, Settings starts unticked with "stay as they are"), opens with the backup's origin, says restored passwords stay locked with the master password, and ticking Settings brings the replace warning, a red action and selects of one width. Undo restore (`test_product_run_restore_undo.py`): restoring Connections with Replace and the safety copy on restarts termiHub into a "Backup restored" notice that names the backup and the parts (the connection made after the backup is gone, the copy is in `restore-safety/` and its key in the run's own keychain service); Undo restore asks first, restarts again into "Restore undone" with the replaced connection back, no copy and no key left, and no secret of the run readable in the config dir. The class first asserts the app runs in the run's `product-run-<id>` keychain namespace and scratch profile, and restores nothing otherwise. Backup secrets (`test_product_run_backup_secrets.py`): Back up asks for one secret per step ("Step 1 of 3 · What to back up" with no password field, then the backup passphrase under "Everything in this file is locked with the backup passphrase.", then the master password on its own last step), the section list never scrolls inside the dialog, the empty kinds are one short line, and the settings page says "Back up…" with a one-line description. Restore scroll (`test_product_run_restore_scroll.py`): the restore preview's section list never scrolls or clips inside the dialog, kinds the backup holds nothing for are one short line naming them in its tooltip (no row reads "0 in backup"), Credentials follow Connections, and Settings stays unticked. Session end live (`test_product_run_session_end_live.py`): the run's native sshd drops an SSH session server-side and the status-bar SSH chip is graded live, greyed and named "Not connected." while down and normal again after Enter reconnects it, and Enter in a local terminal whose shell exited restarts it; the key goes through the `terminalKey` bridge verb, which types into xterm's input like a real key.
- **SSH hosts** (`termihub_harness/product_run/hosts.py`): the run starts the native sshd fixture (`native-sshd-fixture.sh up --jump-host --scratch-home`, unprivileged, key auth only, state under the run dir, `down` at the end), or uses the one a CI job provisioned and exported (`TERMIHUB_NATIVE_SSHD=1`; the Windows leg below) and a private `ssh-agent` with the fixture key, which is the app's only `SSH_AUTH_SOCK`. The Docker password and two-factor hosts are used only when a container runtime already works; the run never starts a VM, so without one those two steps are not tested and the page lists a setup hint at the top saying so.
- **Credentials, backup, RDP / VNC, monitoring, settings and themes**: `test_product_run_creds.py` grades the three credential stores (none, master password, OS keychain) with save, resolve on reconnect and after a restart, lock / unlock, a refused wrong master password, removal and migration between stores, then a backup with credentials, a profile wipe and a restore. The keychain is used only under the run's own service `termiHub-dev-product-run-<run id>` and read by attributes only (no prompt). Touch ID and the OS check before exporting keychain secrets are human steps. `test_product_run_desktop.py` connects VNC to a stdlib scripted server (`termihub_harness/vnc_server.py`, direct and over an SSH tunnel through the native sshd) and RDP to the sidecar's scripted server, uses real `rdp` / `vnc` hosts from the input file when given, grades host monitoring on the native sshd (stats update; a variant sshd whose exec sessions find no `sh` shows "not supported on this host"), opens every settings category without a JavaScript error, checks that numeric settings show their value in effect, and applies every built-in theme with captures of the main surfaces and a text-contrast grade.
- **Automations, agent, serial and telnet**: automations (`test_product_run_automations.py`: a macro created, edited and played on a local shell and over SSH, graded on the `$HOME` it printed; a workflow with a wait and a wait-for-output step run on both terminals at once; an on-output-match trigger; run history; the command palette; a 1-minute schedule; the boot migration to `automations.json` in `test_product_run_automation_migration.py`: legacy `macros.json` / `workflows.json` with an id collision and `run-macro` references are seeded before launch, converted with the converter's id rules and `migratedFrom` hashes while the legacy files stay byte-unchanged with one `.pre-automations.bak` each, a relaunch changes nothing, and an older build's `macros.json` edits are merged back, a both-sides edit as a `… (from older version)` copy), the one Automation history in `test_product_run_automation_history.py` (slice 9: a row run, a palette run and a nested `run-automation` run each leave one record with its unified origin label, rows show only the name, a status dot and the time, filtered by automation and cleared per automation after a confirmation), the one Automations sidebar in `test_product_run_automation_sidebar.py` (slice 6: a typed, a triggered and a scheduled automation in one list of names and states, every row action, run and stop, search, the narrowest sidebar, Run local process not offered without experimental features, the hidden-views migration), the remote agent (`test_product_run_agent.py`: the dev agent deployed to the run's sshd through the real "Set up agent" wizard and checked on disk, connect, a shell and the file browser through the agent, disconnect/reconnect, the update banner, and a fresh agent's row graded for its name shown as typed, a neutral "Not connected" dot with a Connect action and no stray period in the empty state), serial (`test_product_run_serial_telnet.py`: a `socat` virtual port with a small device that answers `ID?`, unplugged and plugged back in at the same path for auto-reconnect; the physical adapter from `serial.device` with unplug/replug human steps) and telnet against the run's own unprivileged server (`termihub_harness/product_run/telnet_server.py`: NAWS and terminal type, manual and auto-login, server-side drop and Reconnect). The runner builds the dev agent when it is missing.
- **Raspberry Pi and second display** (#470, #473, MT-NIN-03): `test_product_run_raspberry_pi.py` runs unattended against the Pi in `raspberry_pi` (key auth): a forced fresh "Set up agent" (host key trusted, Linux aarch64 / `linux-arm64` detected, installed, connected), `uname -m` in an agent shell, the deployed binary checked against the app's cached download, an aarch64 static ELF whose `--version` matches what it reported, the file browser on the Pi's home, the monitoring figures (the Pi's `MemTotal`, not this Mac's), `top` redrawn cleanly after the window shrinks and grows (graded from the buffer cell model and the grid size), a background session kept with its marker and shell PID across an agent disconnect + reconnect, and with `raspberry_pi.serial_device` the FT232R in the port list with its USB identity, a loopback echo shown once, unplug (waiting strip), replug (same session reopens) and Stop reconnecting (stays stopped after a replug). Unplug and replug run without hands: the hub port the adapter sits on is disabled and enabled in sysfs over ssh, which re-enumerates the adapter with a USB reset like a pulled cable (passwordless `sudo` on the Pi; the run refuses a hub, an odd sysfs name, a missing port `disable` file or a different vendor, and always enables the port again). A driver unbind/bind is not used: it does not reset the device, and an FT232R then drops the first packet written after the replug; `raspberry_pi.serial_replug` is `auto` (default, ask the operator when sysfs is not available), `sysfs` or `manual`. `test_product_run_second_display.py` moves the window onto each display of a different scale factor (`moveWindow`) and drops a file just right of the split divider there through the synthesised drag-drop events: only the right pane highlights and receives the quoted path. With one display it is not tested. `test_product_run_finder_drop.py` (#5093) does the same drop with a **real Finder drag** on the Retina (scale 2) display, so AppKit's own point conversion is graded too: a scratch file revealed in Finder (`open -R`, its item found through the Accessibility API on Finder's PID) is dragged with CGEvents at the HID tap and released just right of the divider; only the right pane's overlay may show and only the right pane may receive the quoted path. Run it alone with `scripts/internal/product-run.sh --real-pointer -- tests/test_product_run_finder_drop.py`. It is not tested (never failed) without a Retina display, without `--real-pointer`, while another termiHub runs (the installed app included), or without the Accessibility permission for the app the run was started from, which the reason names (System Settings > Privacy & Security > Accessibility).
- **Local shells** (`test_product_run_local_shells.py`): the new connection editor offers exactly the zsh, bash, fish and PowerShell 7 that are installed at a path the app looks at; each installed one opens a tab with Command Marks on, answers one probe line with its own name, `6*7` worked out by the shell, its version and the run's scratch `HOME` (`termihub_harness/product_run/local_shells.py`), and gets a failure and a success mark for `false` and `true`. A shell that is not installed is not tested, naming the paths looked at. No Docker and no fixture server.
- **Import & migration** (`test_product_run_imports.py`): every importer on Settings ▸ Import & migration runs against a fixture from `termihub_harness/product_run/imports.py` (invented `example.test` hosts). `~/.ssh/config` is written into the run's scratch `HOME` (never the real one): the dialog lists the three concrete hosts with target and jump host and no pattern block, the import saves user, host, port and jump chain into a folder, and a second import of the same config adds nothing: every host is marked as already in the folder and skipped. A CSV inventory is onboarded from one of those as the template, skipping the host already in the folder and saying so. A connections JSON export is previewed ("Found 2 connections, 1 folder") and imported, and a second export that repeats two reports "Imported 1 connection, skipped 2 that already exist". The committed MobaXterm fixture is picked through the stubbed file dialog: the preview shows type, target and folder per session and the Browser session under "Not imported" with its reason, and the import recreates the folders, resolves the key path into the scratch home and stores no password. Finally every imported connection must have a visible sidebar row.
- **Screen:** macOS must stay unlocked during the run (WKWebView stops painting and answering the bridge when locked). The runner refuses a locked screen and holds a `caffeinate` display assertion while it runs.
- **Hands-on sessions:** `--session mac|windows|pi` is one device's maintainer session of about 30 minutes. It runs only the product-run tests tagged `@pytest.mark.hands_on(<session>)` (human steps such as Touch ID and keychain sheets, the physical serial adapter, real RDP/VNC hosts, the second display, the Raspberry Pi, plus the steps they `require`) and the guided-manual tests (`@pytest.mark.manual`) for that platform; a guided test tagged `hands_on` runs only in the sessions it names. The guided prompts appear on the progress page as human steps under "Guided manual" (Done / It did not work / Skip), so no terminal prompt is needed. `mac` runs on macOS, `windows` on Windows, `pi` on macOS or Linux. `--session mac --dry-run` lists the selected tests without starting anything. Tag a new hands-on test with `@pytest.mark.hands_on("mac")` (see `termihub_harness/product_run/session.py`).

  ```bash
  ./scripts/internal/product-run.sh --session mac --dry-run   # the selected tests
  ./scripts/internal/product-run.sh --session mac             # the session
  ```

- **Human steps** (OS security sheets, physical actions) pause the run and show a prompt with a **Done** button on the page, retitle the page "Your turn" and post a macOS notification; `--unattended` records them as not tested. A keychain store switch asks only while a macOS keychain prompt (a `SecurityAgent` window) is on screen; a switch that stalls without one fails with the store status and the app log.
- **Builds:** `--build` rebuilds the test app, the RDP sidecar and its `rdp_test_server` example (`TERMIHUB_SKIP_RDP_HELPER=1` opts out); without `--build` the runner builds only a missing test app, without the sidecar.
- **Hover grades:** `with self.hovered(testid):` renders the hover for real — the OS pointer when global input is allowed (`--real-pointer`; refused while any other termiHub, the installed app included, is running), else the bridge's `forceHover` verb paints the app's own `:hover` rules. The evidence says which.
- **UI review:** after every run the script writes `review/` — `review-brief.md` (product context, per surface every screenshot with what it should show and the step's grade), `review-request.json` (one reviewer entry per surface with a self-contained prompt, theme and window size) and `contact/<surface>.png`. The coordinator spawns one read-only reviewer agent per entry; each writes `review/findings/<surface>.json` (schema: `termihub_harness/product_run/review_schema.py`). `scripts/internal/product-run-review.py merge <run>` validates them, dedupes into `review/findings.{md,json}` and the page shows a **UI review** section.

- **Grades and the review loop:** each reviewer also grades its surface 1–5, usability first (task success, understandability, recognisability, error recovery, then looks), and every finding carries the user `task` it gets in the way of and a concrete `recommendation`. `merge` writes `review/grades.json` (lowest grade per surface, previous grade and change), `review/history.json` (grade per round across linked runs) and a grade table at the top of `findings.md`; the page shows each surface's grade trend. To loop a weak surface after its fix landed:

  ```bash
  ./scripts/internal/product-run.sh --loop chooser,settings --dry-run   # decision + selected tests
  ./scripts/internal/product-run.sh --loop chooser,settings [--target-grade 4] [--max-rounds 3]
  ```

  The loop starts from the newest graded run (or `--previous DIR`) and re-runs only the tests behind the surfaces still below the target, plus the tests holding steps they `require`. Each step records its pytest node id. The new run dir links back through `review/previous-run` and `loop.json`. Its review request covers only the looped surfaces, and each prompt carries the previous grade, findings and trend: the reviewer gives a `fixed` / `still-present` / `regressed` / `unclear` verdict on each previous finding. It also lists the PRs that touched the surface since the previous run (`git log --first-parent` between the runs' commits from `run-info.json`, on the surface's test files and the app files named after it; best effort). Stop rule: `done` once every looped surface reaches the target (exit 0), `escalate` once `--max-rounds` loop rounds ran (exit 4); a round whose grades are not merged yet cannot be planned (exit 2). The decision is also printed by `merge` and stored in `history.json`.

  ```mermaid
  flowchart LR
      A[full run] --> B[prepare] --> C[independent reviewers] --> D[merge: grades + history]
      D -->|below target| E[fix] --> F["product-run.sh --loop"] --> B
      D -->|target reached| G[done]
      D -->|rounds used up| H[escalate]
  ```

  Coordinator note: the scripts only prepare requests; the coordinator spawns the reviewers. A reviewer must not have built or fixed the surface, so pick one who authored none of the PRs in its `touched_prs`, and use a fresh reviewer every round.

## Product run in CI

[`product-run.yml`](../../.github/workflows/product-run.yml) runs
`scripts/internal/product-run.sh --unattended --no-open` on an `ubuntu-24.04`
runner under Xvfb, with the test app Dev Build staged (see
[Post-merge smoke](ci.md#post-merge-smoke)), so it builds nothing. Human steps
and steps whose setup input is missing are reported as **not tested**; a failed
step fails the job. The job summary lists the counts and every step that did not
pass; the page, `results.json`, the screenshots and the UI-review hand-off are
uploaded as the `product-run` artifact.

It is a **weekly lane** (Saturdays, `11 8 * * 6`, after the release dry run):
`scheduled-dispatch.yml` dispatches it from the `product-run.yml` entry in
`LANES` (`scripts/internal/scheduled-lanes.mjs`), and the heartbeat watches it.
Start it by hand any time:

```bash
gh workflow run product-run.yml --ref develop
```

Do not add a `schedule:` to `product-run.yml` itself: a cron fires only from
`main`'s copy of the file and would run `main`'s YAML.
`test-app-artifact.test.mjs` asserts the lane is registered and the file has no
schedule of its own.

### Windows

[`product-run-windows.yml`](../../.github/workflows/product-run-windows.yml)
runs the same `product-run.sh --unattended --no-open` on a `windows-latest`
runner under Git Bash. Dev Build stages only a Linux test app, so this job
builds its own with `build-system-test-app.sh --debug --no-bundle` from the
commit it runs on, then warms up WebView2 once. The run cannot start the native
sshd fixture on Windows itself (it needs an elevated shell and a local test
user), so the job provisions it before the run, as the nightly's Windows legs
do (`native-sshd-fixture.sh up --github-env --jump-host --default-shell bash`:
Win32-OpenSSH on a loopback port, a test user, a bastion, Git Bash as the login
shell), exports the test user's profile as `TERMIHUB_NATIVE_SSHD_HOME`, builds
the release agent the agent phases deploy, and tears the fixture down at the
end with the shared `.github/actions/native-sshd-fixture-down`. The harness uses
a fixture the job exported (`TERMIHUB_NATIVE_SSHD=1` and its
`TERMIHUB_NATIVE_SSHD_*`) on any platform and leaves its teardown to the job.
Human and hardware steps and the Docker SSH hosts (the runner's Docker runs
Windows containers only) are **not tested**, never failed. The upload is the `product-run-windows` artifact, with the same
`review/review-request.json` hand-off.

[`release-candidate.yml`](../../.github/workflows/release-candidate.yml) calls
it on the candidate commit, so the release gate's product-run check covers
Linux (`product-run.yml`), Windows (this leg) and macOS (the maintainer's
hands-on session). Start it by hand on any ref:

```bash
gh workflow run product-run-windows.yml --ref develop
```

It is not a scheduled lane yet; `product-run-windows.test.mjs` pins the job and
the release-candidate call.

- **Writing a phase:** a `SystemTest` suite with `ProductRunUi` first in its bases (`termihub_harness/product_run`) wraps each check in `with self.step(id, title, expect=...)`. A failed step fails only that step; the test fails at the end of its call phase. See `tests/system/tests/test_product_run.py`.
