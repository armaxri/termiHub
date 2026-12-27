# Native OS lanes and grades

## Agent-crate Docker Rust tests — nightly `agent-docker-integration` job

Separate from the Python bridge lanes, the agent crate has **Rust**
real-daemon Docker integration suites: `crates/agent/tests/docker_integration.rs` (7
tests, including session monitoring of a distroless and a `/proc` container,
and browsing files inside a container through its session daemon), `crates/agent/tests/docker_deferred_update_integration.rs` (1 test), and the
Docker case in `crates/agent/tests/self_update_integration.rs`
(`active_docker_session_is_never_interrupted`). Each carries a `#[ignore]`, so
the per-PR `cargo test --workspace` gate ([`code-quality.yml`](../../.github/workflows/code-quality.yml)
→ _Run Tests_) never runs them — real-daemon tests are slow and must not flake
the fast merge gate. They also keep a `docker_ready()` self-skip for a host with
no Docker, which `TERMIHUB_REQUIRE_DOCKER=1` turns into a failure.

The [`system-integration.yml`](../../.github/workflows/system-integration.yml)
`agent-docker-integration` job (Linux-only; the suites are `#![cfg(unix)]` and
the macOS/Windows runners have no usable Linux Docker daemon) is where they
actually execute. It first asserts `docker info` succeeds, then runs
`cargo test -p termihub-agent --test docker_integration --test docker_deferred_update_integration --test self_update_integration -- --ignored`
with `TERMIHUB_REQUIRE_DOCKER=1`, so an unreachable daemon or a container that
will not start fails the job instead of skipping to a false green.
`--ignored` selects exactly those 9 Docker tests (the three files carry no other
`#[ignore]`; the non-Docker `self_update` tests are filtered out), and the step
fails when fewer than 9 passed or any printed `SKIPPED:`. This is the
`#[ignore]`-plus-dedicated-`-- --ignored`-job pattern.

## `require_docker!` — visible skips and enforceable presence

The `crates/core/tests` integration suites (SSH/telnet/monitoring/tunnel/SFTP/…) and
the desktop `app/src-tauri/tests/sftp_transfer.rs` / `sftp_transfer_resume.rs` suites gate each test behind a
runtime `require_docker!` / `require_sftp_stress!` guard rather than `#[ignore]`,
so they compile and self-skip when the Docker fixtures are not up. The desktop
crate's in-crate Docker tests — the elevated-save tests in
`app/src-tauri/src/files/sftp.rs` and the agent-deploy test in
`app/src-tauri/src/utils/remote_exec.rs` — use the same gate through
`utils::docker_fixture_gate::fixture_ready`. Two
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

`sftp_transfer_resume.rs` also injects faults: it kills the
fixture's `sftp-server` serving a transfer mid-flight through a long-lived
`docker exec --privileged` shell into `$TERMIHUB_TEST_PROJECT-sftp-stress`
(privileged because OpenSSH marks `sftp-server` non-dumpable, hiding its
`/proc/<pid>/fd`), then asserts the queue's auto-retry resumed rather than
restarted and the file is byte-exact. Without `docker exec` access those tests
print `SKIPPED:` (or fail under `TERMIHUB_REQUIRE_DOCKER=1`).

The [`integration-fixtures.yml`](../../.github/workflows/integration-fixtures.yml)
lane (nightly, post-merge on `develop` pushes touching `tests/docker`/`crates/core/tests`/backend
and core session-plumbing paths, never on a PR, and via the release candidate run on every release commit — see
[Release integration gate](../contributing.md#release-integration-gate)) brings the
fixtures up and runs these suites with `TERMIHUB_REQUIRE_DOCKER=1`, so a
missing fixture reds the lane. It brings up every profile a gated test needs
(default, `stress`, `fault`, `network`, `ftp`, `vnc`, `rdp`) and runs
`termihub-core` with all features under nextest's `live-fixtures` profile, the desktop
`sftp_transfer` / `sftp_transfer_resume` suites and the in-crate
`elevated_save` / `agent_deploy` tests, each one test at a time. The profile ends a
test that hangs after 5 minutes and fails it by name, and every suite step has a limit of its
own, so one hang never hides the rest. A new gated suite whose fixture sits in another profile must
add that profile to the lane's bring-up in the same PR, or it will hard-fail
there.

## Native sshd fixture (macOS, Windows, Linux)

The Docker fixtures cannot run on the hosted macOS and Windows runners, so the
**sshd-only** journeys also run against the platform's **own** OpenSSH server:

- **Fixture:** [`scripts/internal/native-sshd-fixture.sh`](../../scripts/internal/native-sshd-fixture.sh)
  `up | stop | start | env | down`.
  - On **macOS/Linux** it runs `/usr/sbin/sshd` **unprivileged** as the current
    user on a loopback port (`22400 + TERMIHUB_TEST_PORT_OFFSET` or the next free
    one). It uses a temporary ed25519 host key, a temporary client key, and an
    `authorized_keys` of `tests/fixtures/ssh-keys` plus that client key, with
    `UsePAM no` / `StrictModes no`. There is no root and no change to the
    system sshd.
  - On **Windows** (Git Bash) it hands over to
    [`native-sshd-fixture.ps1`](../../scripts/internal/native-sshd-fixture.ps1),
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
- **Suite:** [`crates/core/tests/ssh_native.rs`](../../crates/core/tests/ssh_native.rs) covers
  key login, the whole fixture key-type matrix, rejection of an unauthorized key
  and a wrong passphrase, exec stdout/stderr/exit status/stdin, an interactive
  shell round trip, a byte-exact SFTP file journey (mkdir, upload, stat,
  download, rename, list, delete) and a local TCP forward. It gates on
  `require_native_sshd!()`. With `TERMIHUB_NATIVE_SSHD` unset and no fixture it
  prints `SKIPPED:`. Once the flag is set, a missing fixture **panics** (the
  native twin of `TERMIHUB_REQUIRE_DOCKER`).
- **Nightly:** the `native-sshd` job in
  [`integration-fixtures.yml`](../../.github/workflows/integration-fixtures.yml)
  runs [`scripts/internal/run-native-sshd-suites.sh`](../../scripts/internal/run-native-sshd-suites.sh)
  (fixture up with `--scratch-home` → suite → sshd log on failure → teardown) on `ubuntu-latest`,
  `macos-latest` and `windows-latest`. It also runs on manual dispatch and in the
  release gate, but not on the path-filtered `develop` push runs. Its ubuntu leg then grades
  the hidden fish setup on a real **fish 3.x** login shell too:
  [`run-native-sshd-fish3-suite.sh`](../../scripts/internal/run-native-sshd-fish3-suite.sh)
  installs Debian bookworm's fish 3.6 (checksum-pinned), makes it the fixture
  user's login shell, runs `native_05b..05d` with
  `TERMIHUB_NATIVE_SSHD_LOGIN_SHELL=fish3` and restores the shell. The test
  output, with every setup byte, is uploaded as the `fish3-ssh-trace` artifact. The Windows agent
  reconnect grade uses the same fixture (see
  [the agent reconnect grade](system-harness.md#agent-reconnect-across-a-prolonged-transport-drop)). Scheduled runs use
  `main`'s copy of the workflow; to grade a branch, dispatch the workflow on it.
  Nothing in the recipe lives in the workflow file, so it cannot drift from the
  code it runs.

**Scratch home.** On macOS/Linux the fixture runs as the login user,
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

## System-test SSH suites on the native sshd

The app-driven SSH/SFTP suites in `tests/system/` run on macOS and Windows
too, against the same fixture. The macOS/Windows integration lane in
[`system-integration.yml`](../../.github/workflows/system-integration.yml) brings it
up with `--password-login --jump-host` (plus `--default-shell bash` on Windows)
and sets `TERMIHUB_SYSTEM_SSH_TARGET=native`. Then
[`termihub_harness/native_ssh.py`](../../tests/system/termihub_harness/native_ssh.py)
takes over:

- `SSH_PASSWORD_PORT`, `SSH_KEYS_PORT`, `SSH_USERNAME` and `SSH_PASSWORD` point
  at the native sshd and its dedicated user. The repo's fixture keys are in its
  `authorized_keys`. The jump-host bastion is the fixture's second sshd, and the
  target is the first one.
- `ssh_fixtures`, `ssh_password_fixtures` and `ssh_bastion_fixtures` return the
  native target instead of starting containers.
- Only suites marked `@pytest.mark.native_sshd` (optionally
  `platforms=("darwin",)`) run. Every other test that asks for one of those
  fixtures is skipped with `SSH suite not ported to the native sshd fixture`, which has its own skip budget.
- `test_ssh_tunnels.py` uses the native fixture on macOS and Windows.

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
master's per-connection children. On Windows the bastion is a second
scheduled task (`termihub-native-sshd-jump`); the harness calls the PowerShell
fixture directly there, and its `jump-sessions` action does the count.

**Windows login shell.** Win32-OpenSSH starts `cmd.exe` by default,
and many suites type POSIX commands (`echo`, `touch`, `exit`). The lane passes
`--default-shell bash`, which sets the OpenSSH `DefaultShell` to Git for
Windows' `bin\bash.exe` for the fixture's lifetime, as
`run-windows-ssh-host-suite.sh` does for its Git Bash leg. `down` restores the
value it replaced. `cmd` and `powershell` are accepted too.

The monitoring suites run there too. The app's SSH stats command
(`HOST_MONITORING_COMMAND` in `crates/core/src/monitoring/parser.rs`) reads `/proc`
on any host that is not macOS, and under a Git Bash login that is the MSYS
runtime's emulated `/proc`. On macOS it reads `sysctl`, `vm_stat`, `df`, `top`
and `netstat` instead, so the monitoring suites run on the macOS native target
as well.

**Server-side checks.** Suites that inspect or control the server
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

On Windows the same twin runs its steps in the fixture's Git Bash
login shell. The script goes over stdin to `sh -s`, because Win32-OpenSSH does
not hand quotes in an exec command to the `DefaultShell` intact. Paths are in
SFTP form (`/C:/Users/termihubssh`, what the app's browser shows), and the twin
passes them to Git Bash as `C:/...`. The connections run as SYSTEM, so the
elevated PowerShell fixture lists them (`sessions`, as JSON) and ends them
(`kill-sessions`, only direct children of its own sshd master; a PID that
already ended between the two steps is skipped and logged, and the call waits
until the killed connections have exited). A connection
counts when a non-sshd process runs below it and none carries the twin's own
exec marker.

Parallel xdist workers share the one native sshd, so a server-drop test never
kills every connection that appeared since it connected: that diff also holds
the connections other workers opened meanwhile. Instead
`session_snapshot(app_pid)` / `new_sessions(before, app_pid)` keep only the
connection whose peer is this test's own app. The client ports come from the
app's sockets (`psutil`), and the server side names each connection's peer:
`lsof` as the login user on macOS, and the fixture's `client-ports` action on
Windows. That action names a connection's port exactly when it can (the TCP
table, else the PID-prefixed sshd log line that logged the client port), and
also lists every connection and established server-side socket with its
creation time. On the runner the master owns every accepted socket and sshd
keeps its log locked, so the harness pairs the master's connections with its
sockets in creation order, the order the master accepts and spawns them. A wait for the session that times out names the app's ports, the
connections seen and the ports mapped to them.

**Deployed agent (macOS and Windows).** `remote_agent_fixtures` builds the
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

On Windows the same build makes `termihub-agent.exe` (the harness runs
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

**Agent-host variants (macOS).** The armed (Apply Now), real-swap and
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

**Fixture-specific hosts (macOS).** The editor-permission, banner and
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

**Banner and SFTP-only hosts on Windows.** The Windows fixture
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

| Suite(s)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | macOS                                                                                   | Windows                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `test_credential_store.py`, `test_ssh_keys.py`, `test_ssh_extended.py`, `test_ssh_password_extended.py`, `test_ssh_env_vars.py`, `test_ssh.py` (password, prompt flow, key auth, session output, server disconnect), `test_ssh_tunnels.py`, `test_ssh_baseline.py`, `test_sftp_infra.py`, `test_ssh_agent_error.py`, SSH connect flash, jump host, `test_transfer_view_live.py`, `test_transfer_relaunch.py`, `test_transfer_queue.py`, `test_transfer_bulk_controls.py`, `test_file_browser_drag_sftp_live.py`, SFTP VS Code handoff, `test_ssh_sftp_cwd.py`, external SSH spawn, `test_session_sftp_no_orphan_on_quit.py` | yes                                                                                     | yes                                                                                  |
| `test_ssh_monitoring.py`, `test_ssh_monitoring_settings.py`, `test_ssh.py` (monitoring)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | yes: the stats command detects macOS and reads `sysctl`, `vm_stat`, `top` and `netstat` | yes: the MSYS runtime behind the Git Bash login emulates `/proc`                     |
| `test_file_browser_remote_to_local.py`, `test_remote_agent_live.py`, `test_agent_update_banner_live.py`, `test_agent_crash_notice_live.py`, `test_remote_agent.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                          | yes                                                                                     | yes: a host agent at the app's deploy location; the agent definitions carry its path |
| the agent-host variants (Apply Now, real swap, keyboard-interactive)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | yes                                                                                     | no: extra sshds of the fixture that only the macOS fixture starts                    |
| `test_ssh_banner.py`, `test_sftp_only_host_live.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | yes                                                                                     | yes: `variant-up` of the Windows fixture                                             |
| `test_editor_permissions_live.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | yes                                                                                     | no: Windows has no sudo host                                                         |
| `test_telnet_jump_host.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | yes: the bastion reaches the in-test telnet server on loopback                          | no: the in-test telnet server needs a POSIX pty                                      |

**What stays on the Linux lane in `tests/system/`.** These suites still skip on
macOS and Windows. Each skip reason has a capped fragment in
`tests/system/skip-allowlist.d/` (`5176-*.json`), so one more suite skipping for
that reason fails the lane:

| Suite(s)                                                                                                            | Why                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test_telnet.py`, `test_ftp_file_browser_live.py`, `test_vnc_file_transfer.py`, the VeNCrypt suite of `test_vnc.py` | need a telnet daemon, the `ftp-server` container, or Xvfb-backed VNC servers                                                                       |
| `test_ssh_kbd_interactive.py`, X11 suites                                                                           | fixture-specific servers: a two-factor PAM module, X11 forwarding                                                                                  |
| `test_editor_permissions_live.py` (Windows only)                                                                    | fixture-specific servers: sudo/no-sudo hosts with a root-owned file                                                                                |
| `test_network_tools_agent_live.py`                                                                                  | on the native target the agent host is this computer, so "the agent's sockets, not this computer's" cannot be told apart (its own skip reason)     |
| `test_agent_service_free_port_live.py`                                                                              | the suite holds its port, host keys and SSH key in the agent container; on the native target the agent host is this computer (its own skip reason) |

The render, status-bar, resize, reconnect and Tight JPEG suites of
`test_vnc.py` do run on macOS and Windows: their `vnc_server_fixtures`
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

## Agent deploy, probe, update and reattach on the native sshd

[`native_sshd_deploy_journey_tests.rs`](../../app/src-tauri/src/terminal/agent_manager/native_sshd_deploy_journey_tests.rs)
is the live half of the in-process deploy tests. It runs on Linux,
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
[`scripts/internal/run-native-sshd-deploy-journey.sh`](../../scripts/internal/run-native-sshd-deploy-journey.sh)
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
instead. The in-process host tests drive the install half.
[`agent_deploy_prologue_tests.rs`](../../app/src-tauri/src/terminal/agent_deploy_prologue_tests.rs)
drives what runs before it in `deploy_agent`, `stage_agent_binary`,
`update_agent` and `probe_remote_agent`. The fake host listens on a loopback
port, so the production `connect_and_authenticate` dials it. A local file
stands in for the `AppHandle`-bound binary resolution.

## Windows SSH host: agent deploy, connect, reattach and backends

The same Windows native sshd fixture doubles as a **Windows remote-agent
host**. [`windows_ssh_host_tests.rs`](../../app/src-tauri/src/terminal/agent_manager/windows_ssh_host_tests.rs)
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
4. **Update rollback.** `windows_ssh_host_tests/rollback.rs` checks
   that a failed backup, restore or install copy/move exits non-zero through
   the `DefaultShell`. It installs a working agent and then a binary that
   cannot start, and expects `RolledBack` with the original exe back at the
   install path and still running. A leftover `termihub-agent.previous.exe`
   next to a broken install must be restored by the next deploy.

A third walkthrough, `bash_default_shell_deploy_install_connect_reattach`,
runs steps 1 to 3 with Git Bash as the `DefaultShell`. The deploy
must run every step as an encoded `powershell.exe` command. The
install path it reports is stored as the agent path through the
`ConnectionManager`, in the forward-slash `C:/…` form, and the
connect then launches the stored path from Git Bash. This leg has no
spaced-path step: the encoded deploy refuses an install path with a space.

Binary resolution (cache, bundle or download, plus the release-signature
check) needs a Tauri `AppHandle`. The test therefore uploads a locally built
`termihub-agent.exe`, and everything from the upload on is the production path.

[`scripts/internal/run-windows-ssh-host-suite.sh`](../../scripts/internal/run-windows-ssh-host-suite.sh)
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
[`crates/agent/tests/native_sshd_agent_backends.rs`](../../crates/agent/tests/native_sshd_agent_backends.rs)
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
[`crates/agent/tests/local_agent_integration.rs`](../../crates/agent/tests/local_agent_integration.rs)
(buffer replay after a reattach or reconnect, a fresh agent recovering a dead
agent's session, shell state and a running loop surviving the swap) run on
Windows over named pipes as well, in the post-merge `Agent Live Tests (Windows,
serial)` job. Only the exactly-once replay count stays unix-only, because
ConPTY repaints its screen.

The [`windows-ssh-host.yml`](../../.github/workflows/windows-ssh-host.yml) lane
runs the recipe once per shell: nightly, on manual dispatch, and post-merge on
`develop` pushes that touch the deploy/connect paths (never on a PR). Off Windows, or without
`TERMIHUB_WINDOWS_SSH_DEFAULT_SHELL`, the tests print `SKIPPED:` and pass.

## Linux polkit D-Bus path

The Linux OS re-auth verifier's result mapping is unit-tested against a fake
authority; the **real** D-Bus transport
([`polkit/dbus.rs`](../../app/src-tauri/src/credential/os_auth/polkit/dbus.rs):
`EnumerateActions`, `CheckAuthorization` with a `system-bus-name` subject,
`CancelCheckAuthorization` on timeout) is covered headlessly by
[`tests/docker/polkit/`](../../tests/docker/polkit/). A Debian container runs a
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
[`integration-fixtures.yml`](../../.github/workflows/integration-fixtures.yml) lane
(nightly, and post-merge on `develop` pushes touching `tests/docker/**`, the polkit
module or the policy file) — not in the per-PR lane, since it needs a system bus. The real desktop
agents' dialogs (GNOME Shell, KDE) remain a manual check — MT-CRED-14 on the
[release-gating checklist](manual.md#release-gating-manual-checklist).

## Real OS keychain: deferred backup-restore import

A backup restore into the OS-keychain store defers its credential import until
the startup swap succeeded. Unit tests use the `keyring` mock or a fake
store. The seal service is injected through `OsKeychainStore::with_index_and_seal`
(no `cfg!(test)`), so unit tests run the shipped deferring store and cover
both arms; the `unseal_and_write` failure branches (store or seal key unavailable,
wrong or invalid key id, truncated seal) have named fake-store tests in
[`backup/tests_deferred_import.rs`](../../app/src-tauri/src/backup/tests_deferred_import.rs).
The real path —
the seal key in the OS credential store, the import applied after the swap, the
key deleted afterwards, and a failed swap leaving the keychain unchanged — is
covered by the opt-in tests in
[`backup/tests_real_keychain.rs`](../../app/src-tauri/src/backup/tests_real_keychain.rs).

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
preflight returns without prompting), and fails unless both ran. Neither
shows UI, so they run headlessly on the runner.

Also on macOS, the wrapper runs the OS keychain store tests in
[`commands/credential_real_keychain_tests.rs`](../../app/src-tauri/src/commands/credential_real_keychain_tests.rs)
under a per-run keychain namespace (`TERMIHUB_DEV_NAME=ci-<run>`, so the
service is `termiHub-dev-ci-<run>`; the tests refuse any other namespace): a
read of a never-written key, set/get/delete, choosing the OS keychain store and
switching to a master password, back, and to `none`, and a leftover item another
binary wrote (`/usr/bin/security`, the shape an earlier, differently signed
build leaves), which must read as absent, not block a switch, and be replaced
when the same account is saved (both the dev-build and the release item
policy). An update test re-signs a copy of the test binary ad-hoc (a new code
directory hash, as every ad-hoc signed update has; a release signed with the stable identity
keeps its designated requirement instead) and runs one ignored
helper test in it: the copy cannot read what the original saved, gets the
recovery message, and saves over it. They disable keychain user interaction,
so no access prompt appears.

CI runs the wrapper on every leg of the `Run Tests` job (`code-quality.yml`; the
`.cmd` twin on Windows) — on every PR touching Rust and every push to `develop`,
so ubuntu, macOS and Windows grade the real-keychain path continuously,
reusing the already-built lib test binary. The end-to-end check in the real app
(MT-CRED-18) is automated in the integration lane by
[`test_os_credential_store.py`](../../tests/system/tests/test_os_credential_store.py),
see [OS credential stores in the harness](#os-credential-stores-in-the-harness).

## OS credential stores in the harness

[`test_os_credential_store.py`](../../tests/system/tests/test_os_credential_store.py)
drives the built app through its UI and reads the OS credential store directly
with [`termihub_harness/os_store.py`](../../tests/system/termihub_harness/os_store.py).
It grades MT-CRED-01/02/03 (a saved password lands in
the OS store under the app's service and account `<connection-id>:password`)
and MT-CRED-18 (a backup restore imports its credentials after the startup swap
and leaves no `termiHub-backup-restore` seal key; a failed swap, forced by
locking the restored `connections.json`, keeps everything unchanged). A suite
opts in with `os_credential_store = True`; the harness opens the store before
the app launches and closes it afterwards. Each store gives the app a fresh
keychain namespace (`TERMIHUB_DEV_NAME=ci-<hex>`): the test-bridge app is an
isolated build, so its items live under `termiHub-dev-ci-<hex>` and
`termiHub-backup-restore-dev-ci-<hex>`, never under the installed app's names
or another run's.

[`test_os_credential_store_first_save.py`](../../tests/system/tests/test_os_credential_store_first_save.py)
automates the first-save flow on a fresh profile: Save credentials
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

## Shell-integration artifacts in the harness

[`test_shell_integration_artifacts.py`](../../tests/system/tests/test_shell_integration_artifacts.py)
seeds four shell-integration entries, clicks **Settings → Open in termiHub → Add to
Finder** (File Explorer / your file manager on the other platforms), and reads back
what the OS file manager reads
([`termihub_harness/shell_artifacts.py`](../../tests/system/termihub_harness/shell_artifacts.py)).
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

## External-app hand-offs in the harness

[`test_external_app_handoffs.py`](../../tests/system/tests/test_external_app_handoffs.py)
grades what the app hands to programs it does not own, without installing or
starting any of them. A suite lists the tools to shim in
`external_app_shims = ("code", "xdg-open")`; the harness then writes a
recording launcher per tool (an `sh` script, or a `.cmd` file on Windows) into a
temporary directory and puts it first on the **app's** `PATH` only
([`termihub_harness/external_shims.py`](../../tests/system/termihub_harness/external_shims.py)).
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

## Network-dependent grades

[`test_plugin_discovery_https.py`](../../tests/system/tests/test_plugin_discovery_https.py)
(MT-APP-03) is the one integration suite that needs the internet: the app
fetches the real plugin index from GitHub and installs a pinned package,
`tests/fixtures/plugins/clock-widget-1.0.0.termihub-plugin` at the commit that
added it, by its raw URL and SHA-256, into the instance's isolated config dir.
It runs in the nightly lane on every OS (the `integration` marker; per-PR CI
never reaches the network).

Before the app fetches anything, the test probes the same URL from the harness
([`termihub_harness/https_probe.py`](../../tests/system/termihub_harness/https_probe.py)).
No answer (DNS, TLS, connect or timeout failure) or an HTTP 5xx/429 is a GitHub
outage: the test skips with a `network unavailable: cannot reach …` reason,
the one skip `tests/system/skip-allowlist.d/` admits for this module. Any other answer is
graded, so a 404 (a deleted index, a wrong default URL) fails the lane.

The default index URL points at `main`. While `main` does not ship plugin
discovery yet (the test asks `main` for its `plugin_index.rs`), a develop or
release-candidate grade loads the same index path from `develop` through the
custom index URL setting; once `main` ships it, the default index must load from
`main`.

## Real OS input grades

The bridge drives the app with synthetic DOM events, which never pass through
the OS keyboard layout, window focus or the OS pointer.
[`termihub_harness/os_input`](../../tests/system/termihub_harness/os_input/)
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
exited. Global input goes to whatever window is in front, and every test
app is pinned always-on-top at the same spot, so under two workers the
other worker's app could take the foreground and the tab tear-off would release
its tab onto that app. The step has its own skip-guard lanes,
`os-input-macos` and `os-input-windows`, and runs even when the bulk step
failed. Linux needs no split: its bulk lane already runs one worker.

Two guards keep the grades exclusive. An OS-input suite fails, never
skips, in a session with more than one xdist worker. Before every
calibration, the harness also waits up to 10 s for any other termiHub process
to exit. That covers an app leaked by an earlier session or a crashed worker,
a parallel worker's app and an installed termiHub. If one is still alive, the
grade fails with `ForeignAppAlive`, which names each PID, who launched it and
whether that pytest process still runs. The guard only reads the process
table: it never signals a foreign process or sends it input. The
frontmost-window refusal (`GlobalInjectionRefused`) also names a foreign termiHub that holds the foreground.

**One failure per environment refusal, no reruns.** The OS-input step
runs with `--reruns 0`: a grade is honest on its first attempt. Some failures
are the same for every test of the step: global input not allowed on this
host, a foreign termiHub alive (`ForeignAppAlive`), or a host that cannot inject
at all (a missing tool or permission, or a shared xdist session; on CI also
whatever `unavailable_reason` reports). They are `EnvironmentRefusal`s. The
first one ends the session after that test, with one message naming the lane
(`os-input-macos` / `os-input-windows`) and the cause, instead of failing every
grade the same way. A per-test miss is not a refusal and does not stop the
session: a calibration that found no window, or another app's window in front
at one moment. A cover such as a system alert is still stepped around.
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

| Suite                                                                               | Grades                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`test_os_input_keyboard.py`](../../tests/system/tests/test_os_input_keyboard.py)   | MT-NIN-15 (dead keys: US-International on Linux and Windows, Option combos on macOS), German AltGr+E → € and the ^ dead key (Linux), MT-NIN-31 (real Caps Lock), MT-KB-01..04 (copy/paste shortcuts, plain Ctrl+C on macOS/Linux), terminal select-all (Cmd+A / Ctrl+Shift+A selects the output, plain Ctrl+A reaches the shell on Windows/Linux), the command-palette chords (Cmd+P and Cmd+Shift+P / Ctrl+Shift+P from a terminal and the editor, Escape closes; bare Ctrl+P stays previous-history on Linux), MT-NIN-20 (focus after an app switch), MT-NIN-21 (focus after the native Save dialog), MT-NIN-23 (keys reach only the focused one of two windows), MT-SHI-02 (spawn raises the window), MT-LOCAL-08 (macOS key repeat) |
| [`test_os_input_pointer.py`](../../tests/system/tests/test_os_input_pointer.py)     | MT-NIN-07 (tab tear-off), MT-CONN-01 (connection into a folder), MT-FB-20 (editor tab to another panel), MT-UI-26/27/28/30 and MT-NIN-30 (right-click), MT-NIN-22 (one click into an inactive window focuses the clicked pane)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [`test_os_input_tearoff.py`](../../tests/system/tests/test_os_input_tearoff.py)     | Tab tear-off across windows: a tab dropped onto another window moves there with its session; torn off onto the desktop it opens under the pointer, clamped onto the work area; the only tab of a secondary window moves that window, or joins main and the window closes                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [`test_os_input_macos_app.py`](../../tests/system/tests/test_os_input_macos_app.py) | MT-WIN-01..04 (Dock reopen, Cmd+Q, Dock / AppleScript quit and Log Out, as Apple events by PID)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

The OS-input suites run in their own `-n 1` step: a second xdist worker's
PowerShell sessions share the runner's PSReadLine history, and its history
predictions would swallow a grade's Enter on Windows.

On a missed calibration move, the Windows and macOS backends name the window
under the pointer and list every window on the desktop. On macOS the active app
is not what a pointer event hits: another process's always-on-top window can
sit over the test window while the test app is active, so the macOS listing
comes from `CGWindowList`, front to back. That is how a DevTools window,
opened by an unconsumed Ctrl+Shift+C in the debug test app, was found.

Still guided: MT-NIN-16 (OS emoji picker) and the IME candidate window
(MT-NIN-10..14) — native UI no input injection can judge.

MT-NIN-21 drives the real native Save dialog with keys: Cmd/Ctrl+S on a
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

MT-NIN-22 and MT-NIN-23 need one window of several in front. MT-NIN-22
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
window manager as running. Trusting the root property alone would run every
suite after the first without a window manager: no click-to-focus, and
`termihub spawn` could not raise the window.

MT-LOCAL-08 (macOS key repeat) posts its autorepeat key-downs at the HID tap,
not to the PID. AppKit drops every autorepeat key-down posted with
`CGEventPostToPid`, in a plain `NSTextView` as much as in WKWebView. At the HID
tap they arrive as repeats, and press-and-hold left enabled swallows them just
as it swallows a held physical key: a probe window on the runner image inserted
one character out of 31 with press-and-hold on, all 31 with it off, and all 31
when it set `ApplePressAndHoldEnabled=false` after its window and webview
existed (termiHub's timing). The accent picker window itself never opens on a
hosted runner, so the grade is the swallowed repeats, not the window.

## Native file drop grades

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
- **The native half, on macOS and Windows.**
  `termihub_harness/os_input/native_dnd` starts the same two partners as
  native windows: AppKit through pyobjc on macOS (an `NSDraggingSource`
  writing file URLs, a view registered for `public.file-url`), Win32 through
  ctypes on Windows (`DoDragDrop` of a shell data object, an `IDropTarget`
  reading `CF_HDROP`). The real pointer (HID-tap events / `SendInput`, held to
  the same PID and frontmost checks) drags between them and the app, through
  WKWebView's / WebView2's drop target and the `drag` crate's
  `NSDraggingSession` / `DoDragDrop` backend. The suite runs in the OS-input
  step (`-n 1`, the desktop to itself).

| Suite                                                                                   | Grades                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`test_os_file_drop.py`](../../tests/system/tests/test_os_file_drop.py)                 | MT-NIN-01 (three awkward names quoted per platform; the shell receives exactly those paths), MT-UI-34 (the highlight follows the cursor between two panes and the drop lands only in the pane under it; nothing on the tab bar), MT-NIN-05 (drop onto the file browser copies), MT-FB-30 (5000 entries stay virtualised and accept a drop)                                                                                                                  |
| [`test_os_file_drop_xdnd.py`](../../tests/system/tests/test_os_file_drop_xdnd.py)       | real XDND drops onto the terminal and the file browser (MT-NIN-01/05 natively, the X11 half of MT-NIN-04), MT-NIN-02 (a real drop over the far one of two split panes lands only there, at devicePixelRatio 2 in the display-grades job), MT-NIN-06 (a row dragged out lands in the other app's folder; dragged back over termiHub it neither highlights nor inserts), MT-FB-31 (a file, a file+folder selection and an SFTP folder with its tree drag out) |
| [`test_os_input_native_drag.py`](../../tests/system/tests/test_os_input_native_drag.py) | the same native grades on macOS and Windows: real drops onto the terminal and the file browser (MT-NIN-01/05), MT-NIN-02 (a real drop released over the right, then the left, of two split panes lands only there; the devicePixelRatio is printed), MT-NIN-06, MT-FB-31 for local rows (a file and a file+folder selection); the SFTP drag-out needs the Docker fixtures and stays on Linux                                                                |
| [`test_vnc_file_transfer.py`](../../tests/system/tests/test_vnc_file_transfer.py)       | MT-RD-10 (two files and a folder dropped on a tunnelled VNC session: the overlay names the folder and SSH host, the tree uploads, a second drop keeps both); MT-RD-11/12 (a direct VNC connection's linked SSH file route: picker preselect and host warning, upload, no route after delete, password asked only on action and saved)                                                                                                                       |

MT-NIN-02 (a drop hits the pane under the cursor on a scaled display) runs in
the `display-grades` job's Linux step at `GDK_SCALE=2`, so devicePixelRatio is 2:
the synthetic hit-testing grade plus two real XDND drops, one
released over the far one of two split panes. The step sets
`TERMIHUB_EXPECT_DEVICE_PIXEL_RATIO=2`, which fails it if the scale did not
take, and keeps the XDND partner windows unscaled. Tauri's drop `position` is
device pixels only on Windows; on Linux (GTK) and macOS (AppKit) it is already
CSS pixels. So `useOsFileDrop` divides by `devicePixelRatio` on Windows alone
(`dropPositionToCss`, unit-tested per platform), and the synthetic drops emit
the same per-platform units.

On macOS and Windows the same split-pane drop runs natively in the OS-input
step (`test_os_input_native_drag.py`): an AppKit / OLE partner drags a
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

## Live WSL distro lane

The WSL backend's pure logic is unit-tested on every platform, but the regular
Windows test leg has no distribution installed, so every live WSL test there
self-skips. [`wsl_live_tests.rs`](../../crates/core/src/backends/wsl_live_tests.rs) drives
the **real** `wsl.exe`, ConPTY session and `\\wsl$` share instead:

| Test                                                                          | Proves                                                                                                     |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `live_wsl_list_dir_reports_symlinks_and_targets`                              | file, directory and dangling links are flagged over the UNC share, with their targets                      |
| `live_wsl_init_script_is_created_0600_with_exact_content_and_never_clobbered` | the distro-side init script is mode `0600` with the exact content, and a second create is refused          |
| `live_wsl_session_sources_init_script_silently_self_cleans_and_tracks_cwd`    | a real session shows only the `source` line, installs the hook, deletes the script and emits OSC 7 on `cd` |
| `queued_copy::live_wsl_queued_folder_copy_round_trips_windows_and_wsl`        | a folder with a queued (above-threshold) file copies Windows → `//wsl$/<distro>/…` → Windows, byte-exact   |

Without a distribution the tests print `SKIPPED:`; with
**`TERMIHUB_REQUIRE_WSL=1`** a missing one is a hard failure (the WSL twin of
`TERMIHUB_REQUIRE_DOCKER`). `TERMIHUB_WSL_DISTRO` pins the distribution,
otherwise the first installed one is used. Run them on a Windows machine with
WSL:

```bash
cargo test -p termihub-core --no-default-features --features "wsl,local-transfer" \
  --lib backends::wsl::live_tests:: -- --test-threads=1
```

The [`wsl-live.yml`](../../.github/workflows/wsl-live.yml) lane installs WSL 2 +
Debian 12 on `windows-latest` with
[`Vampire/setup-wsl`](https://github.com/Vampire/setup-wsl), wrapped by
`.github/actions/setup-wsl-debian`. That action downloads the Debian file with
`scripts/internal/fetch-wsl-distro.sh` (resumable, retried, SHA-256 pinned,
cached) and tries the install twice. If the runner cannot provide WSL, the run
shows a `WSL environment failure` annotation instead of a test failure.
The lane runs the tests under `TERMIHUB_REQUIRE_WSL=1` — nightly, on manual dispatch, and
post-merge on `develop` pushes that touch the WSL backend, the shell-integration commands or
the local transfer executor. It never runs on a PR: installing WSL plus a
Windows build of the core crate costs several minutes.

Its second job, `wsl-spawn-grades`, drives the desktop app through the
Python harness against **two** distributions: it imports Alpine's minirootfs
(pinned by SHA-256) next to Debian and runs
`tests/system/tests/test_external_spawn.py::TestWslSpawnGrades`. MT-SHI-01:
`termihub spawn --pick` lists every distribution and the picked non-default one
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

## In-app update rehearsal

[`update-rehearsal.yml`](../../.github/workflows/update-rehearsal.yml) proves the in-place update
path end to end without a release and without the real updater key. It runs after `develop`
pushes that touch the updater path and weekly as a scheduled lane (Saturdays, dispatched by
`scheduled-dispatch.yml`; the heartbeat fails when it has no green `develop` run for 8
days); never per PR.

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

Third job: `msi` (`windows-latest`, its own desktop, steps under Git Bash). N's MSI is
installed per machine under Program Files (`update-rehearsal-msi.ps1`; `runneradmin` with UAC
off, so the passive `msiexec` the updater starts elevates silently) and N+1's expected
`termihub.exe` comes from an administrative extract. The Windows Installer restarts the app
after the MSI without this process's environment, so the test build carries its `TERMIHUB_*`
variables as percent-encoded `--termihub-env=NAME=VALUE` arguments in `LAUNCHAPPARGS` and reads
them back first thing at startup (`app/src-tauri/src/utils/installer_identity.rs`). That seam is
compiled into **test-bridge builds only**: a release build never takes its environment from its
arguments and keeps refusing the in-place update to an isolated instance
(`ReleasePageReason::IsolatedInstance`). The harness finds the restarted app by the carried
bridge port on its command line.

```bash
gh workflow run update-rehearsal.yml --ref develop
```

The suite binds to what the app does, not to its wording: the refusal is the
`update-install-error` notice with `data-kind="signature"` (an `AppUpdateErrorKind`), never a
toast text. The app offers no second download of a version whose signature it refused,
so the signed install starts after a restart of `N`.

The staging half runs locally and per PR in `check-script-headless.sh` on dummy bundles, for
both the AppImage and the `.app` target. The MSI staging needs the Windows Installer, so it runs
only in the `msi` job.
