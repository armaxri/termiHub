#!/usr/bin/env bash
#
# Run the live Windows SSH-host agent tests for one OpenSSH DefaultShell (#3684).
#
# 1. Desktop -> Windows host: deploys + installs the agent to a real
#    Win32-OpenSSH host through a cmd.exe or PowerShell DefaultShell
#    (MT-AGENT-18/19), connects to it over SSH exec `--stdio` (MT-AGENT-20) and
#    re-attaches a named-pipe daemon session after a disconnect (MT-AGENT-24) --
#    app/src-tauri/src/terminal/agent_manager/windows_ssh_host_tests.rs.
# 2. Windows agent -> targets: an SSH session opened through a Windows-hosted
#    agent (MT-AGENT-26), with the default key and with the Windows ssh-agent
#    service (MT-AGENT-27), and the Docker engine over its named pipe
#    (MT-AGENT-28) -- crates/agent/tests/native_sshd_agent_backends.rs.
# 3. `bash` instead (#5015): with Git Bash as the DefaultShell, the core SSH
#    backend's shell probe must classify the host as a POSIX shell on Windows,
#    and a terminal session's first command and configured env var must work
#    with shell integration on -- native_05b/05c/05d of crates/core/tests/ssh_native.rs
#    (TERMIHUB_NATIVE_SSHD_LOGIN_SHELL=gitbash). Then (#5523) step 1's desktop
#    test through Git Bash: the deploy runs each step as an encoded
#    powershell.exe command (#5449), the forward-slash install path is stored
#    as the agent path (#5522), and the agent is launched and re-attached from
#    Git Bash. No spaced-path step, rollback, daemon-update or agent-side suite
#    there (the cmd / powershell legs cover those).
# 4. `powershell` also runs native_05b/05c/05d/05h/05j of
#    crates/core/tests/ssh_native.rs first (#5044): with the opt-in hook on, the login
#    banner stays and no setup text is left on screen, and a session loads the
#    user's profile exactly once (#5147) -- under Windows PowerShell 5.1, then
#    under PowerShell 7 (DefaultShell switched to pwsh.exe and back).
# 5. Both cmd and powershell then run the update-rollback test of
#    windows_ssh_host_tests/rollback.rs (#5219): a failed copy/move exits
#    non-zero through the DefaultShell, an update to a binary that cannot
#    start is rolled back to the previous agent, and a leftover
#    termihub-agent.previous.exe next to a broken install is restored.
#    Then the update-with-daemon-session test of
#    windows_ssh_host_tests/daemon_update.rs (#5254): an update while a session
#    daemon holds the installed exe installs, a broken one rolls back, and
#    the session survives both.
#    Every DefaultShell first runs the setup-outcome test of
#    windows_ssh_host_tests/setup_outcome.rs (#5992): the setup tab's lines are
#    typed into a real PTY shell, and a failed setup is reported failed although
#    the server sends exit code 0 for it, with the OLD agent still running (#5996).
# 6. `cmd` also runs native_05b/05i of crates/core/tests/ssh_native.rs first
#    (#5109): with the opt-in hook on, a cd is reported, no setup text is
#    left on screen and nothing of it is in the console's command history --
#    and with the hook off an env var's setup leaves neither (#5131).
#
# Steps: build the agent, set HKLM\SOFTWARE\OpenSSH\DefaultShell, bring up the
# native sshd fixture (native-sshd-fixture.sh, which hands over to its
# PowerShell twin on Windows), run exactly that shell's desktop test, then
# start the ssh-agent service with the fixture key and probe the Docker engine
# and run the agent-side suite, all with TERMIHUB_REQUIRE_WINDOWS_SSH=1; fail
# if any expected test skipped or did not run. On exit the sshd log is printed
# (on failure), the key is removed from the ssh-agent and the service restored,
# the fixture is torn down and the previous DefaultShell is restored.
#
# Windows only (Git Bash in an elevated shell, as on the GitHub windows runner):
# the DefaultShell is a Windows OpenSSH setting. The `Windows SSH Host` workflow
# (.github/workflows/windows-ssh-host.yml) runs it once per shell; the recipe
# lives here so a scheduled run (main's copy of the workflow) runs develop's.
#
# 7. Repro-only mode (#6364 stress dispatch): with
#    TERMIHUB_WINDOWS_SSH_RESIZE_REPRO_ONLY=1 the `bash` leg runs nothing but
#    the SSH resize-then-type leg of crates/core/tests/resize_input_repro.rs (control
#    without the nudge and production with it), with the knobs the workflow
#    passes through: TERMIHUB_RESIZE_INPUT_ROUNDS, TERMIHUB_RESIZE_INPUT_SSH_WAITS_MS
#    and TERMIHUB_RESIZE_INPUT_SSH_LOAD=sftp-transfer. No agent build, no
#    deploy; a failed repro fails the run.
#
# Usage:
#   scripts/internal/run-windows-ssh-host-suite.sh <cmd|powershell|bash> [extra cargo test args...]

set -euo pipefail

usage() {
  sed -n '3,70p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

case "${1:-}" in
  -h | --help)
    usage
    exit 0
    ;;
  cmd | powershell | bash)
    DEFAULT_SHELL="$1"
    shift
    ;;
  *)
    usage >&2
    echo "error: expected the DefaultShell to test: cmd, powershell or bash (got '${1:-}')" >&2
    exit 2
    ;;
esac

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) ;;
  *)
    echo "error: the Windows SSH-host suite needs a Windows host (Git Bash, elevated);" \
      "this is $(uname -s). Off Windows the tests skip under plain cargo test." >&2
    exit 2
    ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
FIXTURE="$SCRIPT_DIR/native-sshd-fixture.sh"
TEST_NAME="terminal::agent_manager::windows_ssh_host_tests::${DEFAULT_SHELL}_default_shell_deploy_install_connect_reattach"
# The update rollback through the same DefaultShell (#5219).
ROLLBACK_TEST="terminal::agent_manager::windows_ssh_host_tests::rollback::${DEFAULT_SHELL}_default_shell_update_rollback"
# The update under a running session daemon, same DefaultShell (#5254).
DAEMON_UPDATE_TEST="terminal::agent_manager::windows_ssh_host_tests::daemon_update::${DEFAULT_SHELL}_default_shell_update_with_daemon_session"
# The setup tab's outcome, every DefaultShell (#5992).
SETUP_TEST="terminal::agent_manager::windows_ssh_host_tests::setup_outcome::${DEFAULT_SHELL}_default_shell_setup_outcome"
AGENT_SUITE="native_sshd_agent_backends"
AGENT_TESTS=(
  ssh_session_through_agent_round_trips_resizes_and_closes_cleanly
  ssh_session_through_agent_authenticates_with_the_default_key
  ssh_session_through_agent_authenticates_with_the_ssh_agent
)
DOCKER_TEST="docker_engine_is_reached_over_its_named_pipe"
# The Git Bash DefaultShell leg's core SSH tests (#5015).
CORE_SUITE="ssh_native"
CORE_TESTS=(
  native_05b_remote_shell_probe_detects_the_login_shell
  native_05c_first_command_runs_with_shell_integration_on
  native_05d_env_vars_apply_in_the_login_shell_and_first_command_runs
  native_05g_windows_host_is_not_followed_without_the_hook
)
# The PowerShell DefaultShell leg's core SSH tests (#5044, #5147), run under
# Windows PowerShell 5.1 and then, when the runner has it, PowerShell 7.
PS_CORE_TESTS=(
  native_05b_remote_shell_probe_detects_the_login_shell
  native_05c_first_command_runs_with_shell_integration_on
  native_05d_env_vars_apply_in_the_login_shell_and_first_command_runs
  native_05h_powershell_hook_keeps_the_login_banner
  native_05j_powershell_profile_runs_once_per_session
)
# The cmd.exe DefaultShell leg's core SSH tests (#5109).
CMD_CORE_TESTS=(
  native_05b_remote_shell_probe_detects_the_login_shell
  native_05i_cmd_hook_follows_cd_and_leaves_no_history
)
OPENSSH_KEY='HKLM:\SOFTWARE\OpenSSH'
cd "$REPO_ROOT"

# Run one PowerShell command (Git Bash would mangle reg.exe's `/x` switches).
# A failure prints PowerShell's own error to stderr and exits 1; success always
# exits 0 -- `pwsh -Command` otherwise exits 1 whenever the last statement set
# `$?` to false, even for an error it was told to ignore (a silent failure).
run_pwsh() {
  pwsh -NoProfile -NonInteractive -Command "\$ErrorActionPreference = 'Stop'
    try { $1 } catch {
      [Console]::Error.WriteLine(\"pwsh: \$(\$_.Exception.Message)\")
      exit 1
    }
    exit 0"
}

set_default_shell() {
  # $1: `powershell`, `bash` (Git Bash), `cmd` / empty (OpenSSH's default,
  # cmd.exe), or an executable path (the value being restored).
  local value
  case "$1" in
    "" | cmd)
      # Remove only a value that exists: removing an absent one is an error.
      run_pwsh "if ((Test-Path '$OPENSSH_KEY') -and
          (Get-ItemProperty -Path '$OPENSSH_KEY').PSObject.Properties['DefaultShell']) {
        Remove-ItemProperty -Path '$OPENSSH_KEY' -Name DefaultShell
      }"
      return
      ;;
    powershell) value="(Join-Path \$env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe')" ;;
    bash) value="'$(git_bash_exe)'" ;;
    *) value="'$1'" ;;
  esac
  run_pwsh "New-Item -Path '$OPENSSH_KEY' -Force | Out-Null
    New-ItemProperty -Path '$OPENSSH_KEY' -Name DefaultShell -Value $value -PropertyType String -Force | Out-Null"
}

# Git for Windows' `bin\bash.exe` (it sets MSYSTEM, like the Git Bash
# launcher), as a Windows path: the Git install this Git Bash runs from.
git_bash_exe() {
  local exe
  local root
  root="$(cygpath -w /)"
  # `cygpath -w /` may end with a backslash (`C:\Program Files\Git\`).
  exe="${root%\\}\\bin\\bash.exe"
  [ -f "$(cygpath -u "$exe")" ] || {
    echo "error: Git Bash not found at $exe" >&2
    return 1
  }
  printf '%s' "$exe"
}

show_default_shell() {
  run_pwsh "if (Test-Path '$OPENSSH_KEY') {
    (Get-ItemProperty -Path '$OPENSSH_KEY').PSObject.Properties['DefaultShell'].Value
  }"
}

# Print the end of the fixture's sshd log. sshd holds it open while running
# (Git Bash's `tail` then fails with "Device or resource busy"), so stop the
# listener first; if the file is still locked, read it through .NET with full
# sharing.
print_sshd_log() {
  local log_win="$TERMIHUB_NATIVE_SSHD_DIR\\sshd.log"
  local log
  log="$(cygpath -u "$log_win")"
  "$FIXTURE" stop >/dev/null 2>&1 || echo "warning: could not stop the native sshd before reading its log" >&2
  [ -f "$log" ] || {
    echo "---- no native sshd log at $log ----" >&2
    return 0
  }
  echo "---- native sshd log (last 200 lines) ----" >&2
  if ! tail -n 200 "$log" >&2 2>/dev/null; then
    run_pwsh "\$fs = [System.IO.File]::Open('$log_win', 'Open', 'Read', 'ReadWrite, Delete')
      try { \$text = (New-Object System.IO.StreamReader(\$fs)).ReadToEnd() } finally { \$fs.Dispose() }
      \$text -split '\r?\n' | Select-Object -Last 200" >&2 ||
      echo "warning: could not read the native sshd log" >&2
  fi
}

# The Windows ssh-agent service, holding the fixture client key for the
# agent-auth test (MT-AGENT-27). The service ships disabled on the runner;
# its previous start type is restored on teardown.
SSH_AGENT_PREVIOUS_START=""
start_ssh_agent_with_fixture_key() {
  SSH_AGENT_PREVIOUS_START="$(run_pwsh "(Get-Service ssh-agent).StartType.ToString()")" ||
    return 1
  # pwsh ends its output lines with CRLF; keep only the value.
  SSH_AGENT_PREVIOUS_START="${SSH_AGENT_PREVIOUS_START//[$'\r\n']/}"
  run_pwsh "Set-Service -Name ssh-agent -StartupType Manual
    Start-Service ssh-agent
    \$add = Join-Path \$env:SystemRoot 'System32\\OpenSSH\\ssh-add.exe'
    & \$add \$env:TERMIHUB_NATIVE_SSHD_KEY
    if (\$LASTEXITCODE -ne 0) { throw \"ssh-add exited \$LASTEXITCODE\" }"
}

stop_ssh_agent() {
  [ -n "$SSH_AGENT_PREVIOUS_START" ] || return 0
  run_pwsh "\$add = Join-Path \$env:SystemRoot 'System32\\OpenSSH\\ssh-add.exe'
    & \$add -D 2>\$null
    Stop-Service ssh-agent -ErrorAction SilentlyContinue
    Set-Service -Name ssh-agent -StartupType '$SSH_AGENT_PREVIOUS_START'"
}

# Whether the runner's Docker engine answers (best effort: start the service
# first if it is installed but stopped).
docker_engine_up() {
  command -v docker >/dev/null 2>&1 || return 1
  run_pwsh "if (Get-Service docker -ErrorAction SilentlyContinue) {
      Start-Service docker -ErrorAction SilentlyContinue
    }" >/dev/null 2>&1 || true
  docker version --format '{{.Server.Os}}' >/dev/null 2>&1
}

# Fail unless every named test of the suite in log $1 passed and none skipped.
require_passed() {
  local log="$1" name
  shift
  for name in "$@"; do
    if ! grep -q "test $name ... ok" "$log"; then
      echo "::error::$name did not run and pass"
      exit 1
    fi
  done
  if grep -q 'SKIPPED:' "$log"; then
    echo "::error::a test skipped in the Windows SSH-host lane:"
    grep 'SKIPPED:' "$log"
    exit 1
  fi
}

# Copy the #6078 repro's one table, its conclusion and its mitigation line
# (log $1) to the log's end and the job summary, so one place answers the
# run's question.
report_6078() {
  local log="$1" block
  block="$(sed -n '/^#6078 table begin$/,/^#6078 table end$/p' "$log" |
    sed '/^#6078 table /d')"
  block="${block}${block:+$'\n\n'}$(grep -m1 '^#6078 conclusion:' "$log" || true)"
  block="${block}${block:+$'\n\n'}$(grep -m1 '^#6078 mitigation:' "$log" || true)"
  # #6364: what the host made of a resize (the probe), the SSH leg's control
  # vs the nudge per grid, and the nudge echoed as text.
  block="${block}${block:+$'\n\n'}$(grep '^#6364 ssh probe:' "$log" || true)"
  block="${block}${block:+$'\n\n'}$(grep '^#6364 ssh mitigation:' "$log" || true)"
  # The concurrent SFTP upload of a stress dispatch, when it ran.
  block="${block}${block:+$'\n\n'}$(grep -E '^#6364 ssh load: (control|production):' "$log" || true)"
  [ -n "${block//[$'\n']/}" ] || {
    echo "#6078: the repro printed no table (it failed before reporting; see above)"
    return 0
  }
  printf '\n%s\n' "$block"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '## #6078 resize then type\n\n%s\n' "$block" >>"$GITHUB_STEP_SUMMARY"
  fi
}

teardown() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ -n "${TERMIHUB_NATIVE_SSHD_DIR:-}" ]; then
    print_sshd_log || true
  fi
  stop_ssh_agent || echo "warning: could not restore the ssh-agent service" >&2
  "$FIXTURE" down || echo "warning: native sshd teardown failed" >&2
  set_default_shell "$PREVIOUS_SHELL" ||
    echo "warning: could not restore the DefaultShell (was '${PREVIOUS_SHELL:-<unset>}')" >&2
  exit "$rc"
}

# Each setup step names its failure: under `set -e` a bare failure would only
# show up as the teardown's lines and an exit code.
die() {
  echo "::error::$*" >&2
  exit 1
}

REPRO_ONLY="${TERMIHUB_WINDOWS_SSH_RESIZE_REPRO_ONLY:-}"
if [ "$REPRO_ONLY" = 1 ] && [ "$DEFAULT_SHELL" != bash ]; then
  echo "error: TERMIHUB_WINDOWS_SSH_RESIZE_REPRO_ONLY=1 needs the bash DefaultShell (got $DEFAULT_SHELL)" >&2
  exit 2
fi

PREVIOUS_SHELL="$(show_default_shell)" || die "could not read the OpenSSH DefaultShell (HKLM)"

if [ "$DEFAULT_SHELL" = bash ]; then
  git_bash_exe >/dev/null || die "could not locate Git Bash"
fi

# The deployed agent links the VC runtime statically, like the released one
# (#4175, release.yml / build-agents.*). The explicit --target keeps those
# RUSTFLAGS off build scripts and proc macros and gives the build its own
# target dir, so the `cargo test` builds below stay dynamic and are not rebuilt.
# Repro-only mode deploys nothing, so it needs no agent.
up_args=()
if [ "$REPRO_ONLY" != 1 ]; then
  HOST_TRIPLE="$(rustc -vV | awk '/^host:/ { print $2 }')"
  [ -n "$HOST_TRIPLE" ] || die "could not determine the Rust host triple"
  RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }-C target-feature=+crt-static" \
    cargo build --target "$HOST_TRIPLE" -p termihub-agent || die "could not build termihub-agent"
  AGENT_BIN="${CARGO_TARGET_DIR:-$REPO_ROOT/target}/$HOST_TRIPLE/debug/termihub-agent.exe"
  [ -f "$AGENT_BIN" ] || die "built agent not found at $AGENT_BIN"
  up_args=(--agent-binary "$AGENT_BIN")
fi

# Armed before `up`, so a half-started fixture is torn down too.
trap teardown EXIT
set_default_shell "$DEFAULT_SHELL" || die "could not set the OpenSSH DefaultShell to $DEFAULT_SHELL"
current_shell="$(show_default_shell)" || die "could not read back the OpenSSH DefaultShell"
echo "OpenSSH DefaultShell: ${current_shell:-<unset> (cmd.exe)}"

exports="$("$FIXTURE" up ${up_args[@]+"${up_args[@]}"})" ||
  die "native sshd fixture failed to come up (its log is above)"
eval "$exports"

# ---- Repro-only mode (#6364 stress dispatch): the SSH resize leg alone ----
if [ "$REPRO_ONLY" = 1 ]; then
  repro_log="$(mktemp)"
  echo "#6364 repro-only: rounds=${TERMIHUB_RESIZE_INPUT_ROUNDS:-default}" \
    "waits=${TERMIHUB_RESIZE_INPUT_SSH_WAITS_MS:-default}" \
    "load=${TERMIHUB_RESIZE_INPUT_SSH_LOAD:-none}"
  rc=0
  TERMIHUB_RESIZE_INPUT_REPRO=1 TERMIHUB_NATIVE_SSHD_LOGIN_SHELL=gitbash \
    cargo test -p termihub-core --features ssh --test resize_input_repro -- \
    --test-threads=1 --show-output ssh_resize_then_type 2>&1 | tee "$repro_log" || rc=$?
  report_6078 "$repro_log"
  require_passed "$repro_log" ssh::ssh_resize_then_type
  exit "$rc"
fi

# ---- Git Bash DefaultShell (#5015, #5523): core SSH tests, then the deploy ----
if [ "$DEFAULT_SHELL" = bash ]; then
  core_log="$(mktemp)"
  # Print the probe's answer and every setup byte (#4670) on a failure.
  TERMIHUB_NATIVE_SSHD_LOGIN_SHELL=gitbash TERMIHUB_TEST_SSH_TRACE=1 \
    cargo test -p termihub-core --features ssh --test "$CORE_SUITE" -- --test-threads=1 \
    --show-output "${CORE_TESTS[@]}" "$@" 2>&1 | tee "$core_log"
  require_passed "$core_log" "${CORE_TESTS[@]}"
fi

# ---- #6078: resize, then type, in bash: is a first byte lost? ----
# Measures Git Bash and MSYS2 UCRT64 bash in a local ConPTY and the Git Bash
# DefaultShell over SSH (crates/core/tests/resize_input_repro.rs): every round, which
# bytes arrived and the timing between our resize, our write and the output.
# Reported, not gating: the lane keeps grading the deploy while #6078 is open;
# a loss shows as a warning with its conclusion. Every kind and wait also runs
# without a resize (the control). Next to the MSYS bashes (each with its
# msys-2.0.dll path and runtime version) it measures two programs that read
# the console without MSYS, cmd.exe and pwsh, and MSYS2 bash on an up-to-date
# runtime when the workflow installed one (TERMIHUB_TEST_MSYS2_UPDATED_ROOT).
# One table and a conclusion line then say which outcome of #6078 the run
# shows; both also go to the job summary. Each MSYS bash also runs through the
# production spawner as the app spawns it (a nudge record right after each
# resize); the "#6078 mitigation:" line says whether those lost a byte. Only the unmitigated MSYS sessions are controls that may lose bytes;
# a loss anywhere else fails the repro (still only a warning here). The SSH
# leg (#6364) runs the Git Bash DefaultShell without and with the SSH resize
# nudge, each over the base grid and an app-like grid (columns and rows by
# several cells, two window-changes back to back, 0/250/500 ms waits); a
# "#6364 ssh probe:" block first says whether a window-change reaches the
# shell's console; "#6364 ssh mitigation:" says whether the nudged session lost
# a byte and whether the shell printed the nudge as text. TERMIHUB_RESIZE_INPUT_FLAG_GRID=1
# adds every pseudoconsole flag set and the sideloaded OpenConsole host, staged
# here (a failed fetch only drops those).
if [ "$DEFAULT_SHELL" = bash ]; then
  repro_log="$(mktemp)"
  conpty_dir="$(mktemp -d)/conpty-test-host"
  conpty_win=""
  if [ "${TERMIHUB_RESIZE_INPUT_FLAG_GRID:-}" = 1 ]; then
    if "$SCRIPT_DIR/fetch-conpty.sh" --arch x64 --dest "$conpty_dir"; then
      conpty_win="$(cygpath -w "$conpty_dir")"
    else
      echo "::warning::#6078: could not stage OpenConsole; its repro variants are not measured"
    fi
  fi
  if [ -z "${TERMIHUB_TEST_MSYS2_UPDATED_ROOT:-}" ]; then
    echo "::warning::#6078: no up-to-date MSYS2 installed; its runtime is not measured"
  fi
  if TERMIHUB_RESIZE_INPUT_REPRO=1 TERMIHUB_NATIVE_SSHD_LOGIN_SHELL=gitbash \
    TERMIHUB_TEST_CONPTY_DIR="$conpty_win" \
    cargo test -p termihub-core --features ssh,local-shell --test resize_input_repro -- \
    --test-threads=1 --show-output 2>&1 | tee "$repro_log"; then
    echo "#6078: no byte lost where the hold applies ($(grep -c '^summary' "$repro_log") kind/wait cells)"
  else
    conclusion="$(grep -m1 '^#6078 mitigation:' "$repro_log" || true)"
    conclusion="${conclusion:+$conclusion }$(grep -m1 '^#6364 ssh mitigation:' "$repro_log" || true)"
    summary="$(grep -E '^(== |summary .* [1-9][0-9]* (lost|silent))' "$repro_log" | tr '\n' ' ')"
    echo "::warning::#6078 resize-then-type lost bytes. ${conclusion:-$summary}"
  fi
  report_6078 "$repro_log"
fi

# ---- PowerShell DefaultShell (#5044): the opt-in hook keeps the banner ----
# Core SSH tests with shell integration on, as Windows PowerShell 5.1 and as
# PowerShell 7 (sshd reads the DefaultShell per session); the DefaultShell is
# set back to Windows PowerShell for the desktop test after.
run_powershell_core_tests() {
  # $1: the TERMIHUB_NATIVE_SSHD_LOGIN_SHELL value, `powershell` or `pwsh`;
  # the rest: the script's extra cargo test args.
  local login_shell="$1" ps_log
  shift
  ps_log="$(mktemp)"
  TERMIHUB_NATIVE_SSHD_LOGIN_SHELL="$login_shell" TERMIHUB_TEST_SSH_TRACE=1 \
    cargo test -p termihub-core --features ssh --test "$CORE_SUITE" -- --test-threads=1 \
    --show-output "${PS_CORE_TESTS[@]}" "$@" 2>&1 | tee "$ps_log"
  require_passed "$ps_log" "${PS_CORE_TESTS[@]}"
}
if [ "$DEFAULT_SHELL" = powershell ]; then
  run_powershell_core_tests powershell "$@"
  pwsh_exe="$(run_pwsh "(Get-Command pwsh.exe -ErrorAction Stop).Source")" || pwsh_exe=""
  pwsh_exe="${pwsh_exe//[$'\r\n']/}"
  if [ -n "$pwsh_exe" ]; then
    set_default_shell "$pwsh_exe" || die "could not set the OpenSSH DefaultShell to $pwsh_exe"
    echo "OpenSSH DefaultShell: $(show_default_shell)"
    run_powershell_core_tests pwsh "$@"
    set_default_shell powershell || die "could not set the OpenSSH DefaultShell back to powershell"
  else
    echo "::warning::no pwsh.exe on this runner; PowerShell 7 not graded (#5044)"
  fi
fi

# ---- cmd.exe DefaultShell (#5109): core SSH tests ----
if [ "$DEFAULT_SHELL" = cmd ]; then
  cmd_log="$(mktemp)"
  TERMIHUB_TEST_SSH_TRACE=1 cargo test -p termihub-core --features ssh --test "$CORE_SUITE" -- \
    --test-threads=1 --show-output "${CMD_CORE_TESTS[@]}" "$@" 2>&1 | tee "$cmd_log"
  require_passed "$cmd_log" "${CMD_CORE_TESTS[@]}"
fi

export TERMIHUB_WINDOWS_SSH_DEFAULT_SHELL="$DEFAULT_SHELL"
export TERMIHUB_REQUIRE_WINDOWS_SSH=1
log="$(mktemp)"
# --show-output (not --nocapture): the test's own lines print after it ends, so
# libtest's "test <name> ... ok" line stays contiguous for the check below.
cargo test -p termihub --lib "$TEST_NAME" -- --exact --show-output "$@" 2>&1 | tee "$log"
# Guard against a false green: the named test must have run and passed, and
# must not have skipped.
require_passed "$log" "$TEST_NAME"

# ---- Setup tab outcome (#5992): exit code 0 is not success ----
setup_log="$(mktemp)"
cargo test -p termihub --lib "$SETUP_TEST" -- --exact --show-output "$@" 2>&1 | tee "$setup_log"
require_passed "$setup_log" "$SETUP_TEST"

# The Git Bash leg ends here (#5523): the update and agent-side steps below are
# graded through the cmd / powershell legs. The EXIT trap restores the
# DefaultShell, also when a step above failed.
if [ "$DEFAULT_SHELL" = bash ]; then
  exit 0
fi

# ---- Update rollback (#5219): a broken update leaves the previous agent ----
# After the test above (it reuses the same install path), with the same test
# binary: a failed copy/move exits non-zero, an update to a binary that cannot
# start rolls back, and a leftover backup next to a broken install is restored.
rollback_log="$(mktemp)"
cargo test -p termihub --lib "$ROLLBACK_TEST" -- --exact --show-output "$@" 2>&1 |
  tee "$rollback_log"
require_passed "$rollback_log" "$ROLLBACK_TEST"

# ---- Update under a running session daemon (#5254) ----
# A daemon session holds the installed exe: the update must still install
# (the running exe is renamed aside), a broken one must roll back, and the
# session must survive both -- without killing anything by hand.
daemon_update_log="$(mktemp)"
cargo test -p termihub --lib "$DAEMON_UPDATE_TEST" -- --exact --show-output "$@" 2>&1 |
  tee "$daemon_update_log"
require_passed "$daemon_update_log" "$DAEMON_UPDATE_TEST"

# ---- Windows agent -> targets (MT-AGENT-26/27/28) ----
start_ssh_agent_with_fixture_key ||
  die "could not start the ssh-agent service with the fixture key"
export TERMIHUB_WINDOWS_SSH_AGENT=1
agent_tests=("${AGENT_TESTS[@]}")
skip_args=()
if docker_engine_up; then
  export TERMIHUB_WINDOWS_DOCKER=1
  agent_tests+=("$DOCKER_TEST")
else
  # Not every runner image ships a running engine; say so instead of failing.
  echo "::warning::no Docker engine answers on this runner; skipping $DOCKER_TEST (MT-AGENT-28)"
  skip_args=(--skip "$DOCKER_TEST")
fi
agent_log="$(mktemp)"
cargo test -p termihub-agent --test "$AGENT_SUITE" -- --test-threads=1 --show-output \
  ${skip_args[@]+"${skip_args[@]}"} "$@" 2>&1 | tee "$agent_log"
require_passed "$agent_log" "${agent_tests[@]}"
