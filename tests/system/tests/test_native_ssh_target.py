"""Unit tests for the native sshd as the system-test SSH target (#5176).

Pins :mod:`termihub_harness.native_ssh` without starting any sshd: the env
contract that selects it, which tests it skips on which platform, the
bastion's gateway count, and the server-control twin's session lookup and
``ssh`` plumbing (#5421).
"""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

import pytest

from termihub_harness import native_ssh
from termihub_harness.native_ssh import (
    NO_BASTION_REASON,
    NOT_PORTED_REASON,
    NativeBastionControl,
    NativeSshTarget,
    NativeSshTargetError,
    fixture_argv,
    gateway_count_from_output,
    per_connection_children,
    skip_reason,
    target_from_env,
)

ENV = {
    "TERMIHUB_SYSTEM_SSH_TARGET": "native",
    "TERMIHUB_NATIVE_SSHD_PORT": "22400",
    "TERMIHUB_NATIVE_SSHD_USER": "termihubssh",
    "TERMIHUB_NATIVE_SSHD_PASSWORD": "Tnabc123",
    "TERMIHUB_NATIVE_SSHD_DIR": "/tmp/state",
}

TARGET = NativeSshTarget(port=22400, username="u", password="p", state_dir="/s", jump_port=22401)


@pytest.mark.parametrize("value", [None, "", "compose", " Compose "])
def test_compose_or_unset_selects_no_native_target(value):
    env = {} if value is None else {"TERMIHUB_SYSTEM_SSH_TARGET": value}
    assert target_from_env(env) is None


def test_native_reads_the_fixture_exports():
    target = target_from_env({**ENV, "TERMIHUB_NATIVE_SSHD_JUMP_PORT": "22401"})
    assert target == NativeSshTarget(
        port=22400,
        username="termihubssh",
        password="Tnabc123",
        state_dir="/tmp/state",
        jump_port=22401,
    )
    assert target_from_env(ENV).jump_port is None


def test_native_without_a_password_fails_instead_of_skipping():
    env = {k: v for k, v in ENV.items() if k != "TERMIHUB_NATIVE_SSHD_PASSWORD"}
    with pytest.raises(NativeSshTargetError, match="TERMIHUB_NATIVE_SSHD_PASSWORD"):
        target_from_env(env)


def test_unknown_target_value_is_an_error():
    with pytest.raises(NativeSshTargetError, match="expected 'native' or 'compose'"):
        target_from_env({"TERMIHUB_SYSTEM_SSH_TARGET": "docker"})


def test_tests_without_ssh_fixtures_are_untouched():
    assert skip_reason(["app", "bridge"], None, target=TARGET, platform="darwin") is None


def test_unmarked_ssh_suite_is_skipped_as_not_ported():
    assert skip_reason(["ssh_fixtures"], None, target=TARGET, platform="darwin") == NOT_PORTED_REASON


def test_marked_suite_runs_only_on_its_platforms():
    marked = ("darwin",)
    assert skip_reason(["ssh_password_fixtures"], marked, target=TARGET, platform="darwin") is None
    assert (
        skip_reason(["ssh_password_fixtures"], marked, target=TARGET, platform="win32")
        == NOT_PORTED_REASON
    )


def test_a_test_that_also_needs_another_container_keeps_that_reason():
    """VNC over an SSH tunnel: the VNC container, not the SSH side, keeps it
    off, so it is left to that fixture's own skip at setup (#5176)."""
    names = ["ssh_password_fixtures", "vnc_fixtures"]
    containers = {"vnc_fixtures", "ssh_fixtures", "ssh_password_fixtures"}
    assert (
        skip_reason(names, None, target=TARGET, platform="darwin", container_fixtures=containers)
        is None
    )
    assert skip_reason(names, None, target=TARGET, platform="darwin") == NOT_PORTED_REASON


def test_jump_host_suite_needs_the_bastion():
    no_jump = NativeSshTarget(port=1, username="u", password="p", state_dir="/s")
    names = ["ssh_bastion_fixtures"]
    assert skip_reason(names, ("darwin",), target=no_jump, platform="darwin") == NO_BASTION_REASON
    assert skip_reason(names, ("darwin",), target=TARGET, platform="darwin") is None


class _Item:
    def __init__(self, fixturenames, marker=None):
        self.fixturenames = fixturenames
        self._marker = marker
        self.added = []

    def get_closest_marker(self, name):
        assert name == native_ssh.MARKER
        return self._marker

    def add_marker(self, marker):
        self.added.append(marker)


def test_apply_markers_skips_only_unported_ssh_tests():
    ported = _Item(["ssh_fixtures"], pytest.mark.native_sshd.mark)
    darwin_only = _Item(["ssh_fixtures"], pytest.mark.native_sshd(platforms=("darwin",)).mark)
    unported = _Item(["ssh_fixtures"])
    other = _Item(["app"])
    native_ssh.apply_markers([ported, darwin_only, unported, other], TARGET, platform="win32")
    assert ported.added == [] and other.added == []
    assert [m.kwargs["reason"] for m in darwin_only.added] == [NOT_PORTED_REASON]
    assert [m.kwargs["reason"] for m in unported.added] == [NOT_PORTED_REASON]


def test_apply_markers_is_a_noop_without_a_native_target():
    unported = _Item(["ssh_fixtures"])
    native_ssh.apply_markers([unported], None, platform="darwin")
    assert unported.added == []


def test_gateway_count_is_the_masters_children():
    assert per_connection_children("") == 0
    assert per_connection_children("3913\n3920\n") == 2


def test_gateway_count_reads_the_bastion_pid(tmp_path, monkeypatch):
    target = NativeSshTarget(port=1, username="u", password="p", state_dir=str(tmp_path), jump_port=2)
    bastion = NativeBastionControl(target, platform="darwin")
    assert bastion.gateway_sessions() == 0, "no pid file: the bastion is down"
    (tmp_path / "jump_sshd.pid").write_text("4242\n", encoding="utf-8")
    calls = []

    class _Done:
        stdout = "5001\n"

    def fake_run(cmd, **_kw):
        calls.append(cmd)
        return _Done()

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    assert bastion.gateway_sessions() == 1
    assert calls == [["pgrep", "-P", "4242"]]


def test_fixture_runs_through_the_sh_off_windows_and_the_ps1_on_windows():
    posix = fixture_argv("jump-stop", "/s", platform="darwin")
    assert posix[0] == "bash" and posix[1].endswith("native-sshd-fixture.sh")
    assert posix[2:] == ["jump-stop", "--dir", "/s"]
    win = fixture_argv("jump-stop", "C:\\state", platform="win32")
    assert win[0] == "pwsh" and "bash" not in win, "no bare bash: it can resolve to WSL's"
    assert win[win.index("-File") + 1].endswith("native-sshd-fixture.ps1")
    assert win[-4:] == ["-Action", "jump-stop", "-Dir", "C:\\state"]


def test_windows_bastion_is_driven_by_the_powershell_fixture(monkeypatch):
    bastion = NativeBastionControl(TARGET, platform="win32")
    calls = []

    class _Done:
        returncode = 0
        stderr = ""
        stdout = "native-sshd: ignored\r\n2\r\n"

    def fake_run(cmd, **_kw):
        calls.append(cmd)
        return _Done()

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    bastion.stop()
    bastion.start()
    assert bastion.gateway_sessions() == 2
    assert [cmd[0] for cmd in calls] == ["pwsh", "pwsh", "pwsh"]
    assert [cmd[cmd.index("-Action") + 1] for cmd in calls] == [
        "jump-stop",
        "jump-start",
        "jump-sessions",
    ]


def test_windows_gateway_count_needs_a_number():
    assert gateway_count_from_output("0\n") == 0
    with pytest.raises(RuntimeError):
        gateway_count_from_output("")
    with pytest.raises(RuntimeError):
        gateway_count_from_output("oops\n")


def test_jump_host_suite_runs_on_windows_with_the_bastion():
    names = ["ssh_bastion_fixtures"]
    assert skip_reason(names, ("darwin", "win32"), target=TARGET, platform="win32") is None


def test_bastion_control_needs_a_jump_port():
    with pytest.raises(NativeSshTargetError):
        NativeBastionControl(NativeSshTarget(port=1, username="u", password="p", state_dir="/s"))
    assert NativeBastionControl(TARGET).port == 22401


# ── NativeSshServerControl (#5421) ────────────────────────────────────────────
#: ``ps -A -o pid=,ppid=,uid=,args=`` around a root ``--password-login`` master
#: (100): a terminal connection (200 -> 201), a helper exec session (300 -> 301,
#: ``notty``), another user's connection, and an unrelated sshd elsewhere.
PS_ROOT_MASTER = """\
  100     1     0 sshd: /usr/sbin/sshd -f /s/sshd_config -E /s/sshd.log [listener]
  200   100     0 sshd-session: termihubssh [priv]
  201   200   601 sshd-session: termihubssh@ttys003
  202   201   601 -zsh
  300   100     0 sshd-session: termihubssh [priv]
  301   300   601 sshd-session: termihubssh@notty
  400   100     0 sshd-session: other [priv]
  401   400   602 sshd-session: other@ttys004
  500     1     0 sshd: /usr/sbin/sshd -D [listener]
  501   500     0 sshd-session: termihubssh [priv]
  502   501   601 sshd-session: termihubssh@ttys005
garbage line
"""

#: The unprivileged fixture: the handler runs as the login user too, and an
#: older OpenSSH titles its processes ``sshd:``.
PS_UNPRIVILEGED = """\
  100     1   501 sshd: /usr/sbin/sshd -f /s/sshd_config [listener] 0 of 200-300 startups
  200   100   501 sshd: arne [priv]
  201   200   501 sshd: arne@pts/0
"""


def test_terminal_sessions_are_the_login_users_tty_connections_to_the_master():
    pids = native_ssh.terminal_session_pids(
        PS_ROOT_MASTER, master_pid="100", username="termihubssh", uid=601
    )
    # Not the root handler (cannot be signalled), not the notty helper exec,
    # not another user, not a connection to a different sshd.
    assert pids == {"201"}


def test_unprivileged_sessions_include_the_handler():
    pids = native_ssh.terminal_session_pids(
        PS_UNPRIVILEGED, master_pid="100", username="arne", uid=501
    )
    assert pids == {"200", "201"}


def test_no_master_children_means_no_sessions():
    assert native_ssh.terminal_session_pids("", master_pid="100", username="u", uid=1) == set()


KEYED = NativeSshTarget(port=22400, username="u", password="p", state_dir="/s", key="/s/client")


def test_server_control_needs_a_key():
    assert native_ssh.NativeSshServerControl(KEYED, platform="darwin").available
    # #5449: Windows too, through the Git Bash login shell.
    assert native_ssh.NativeSshServerControl(KEYED, platform="win32").available
    assert not native_ssh.NativeSshServerControl(TARGET, platform="darwin").available
    assert not native_ssh.NativeSshServerControl(TARGET, platform="win32").available


def test_target_reads_the_client_key():
    target = target_from_env({**ENV, "TERMIHUB_NATIVE_SSHD_KEY": "/tmp/state/client_ed25519_key"})
    assert target.key == "/tmp/state/client_ed25519_key"


def test_ssh_argv_runs_sh_with_quoted_args_and_ignores_the_callers_config():
    argv = native_ssh.NativeSshServerControl(KEYED, platform="darwin").ssh_argv('cat -- "$1"', "/a b/it's")
    assert argv[:3] == ["ssh", "-F", "/dev/null"]
    assert argv[argv.index("-i") + 1] == "/s/client"
    assert argv[argv.index("-p") + 1] == "22400"
    assert "IdentitiesOnly=yes" in argv and "BatchMode=yes" in argv
    assert argv[-2] == "u@127.0.0.1"
    import shlex

    assert shlex.split(argv[-1]) == ["sh", "-c", 'cat -- "$1"', "sh", "/a b/it's"]


def test_server_control_writes_only_as_the_login_user():
    control = native_ssh.NativeSshServerControl(KEYED, platform="darwin")
    with pytest.raises(ValueError, match="only write as its login user"):
        control.write_file("/x", "x", user="testuser")
    with pytest.raises(ValueError, match="only write as its login user"):
        control.write_random_file("/x", 1, user="testuser")


def test_server_control_runs_over_ssh_and_reports_failures(monkeypatch):
    control = native_ssh.NativeSshServerControl(KEYED, platform="darwin")
    calls = []

    class _Result:
        def __init__(self, returncode, stdout=b"", stderr=b""):
            self.returncode, self.stdout, self.stderr = returncode, stdout, stderr

    replies = iter([_Result(0, b"/Users/u\n"), _Result(0, b"   4096\n"), _Result(1, b"", b"boom")])

    def fake_run(cmd, **kw):
        calls.append((cmd, kw.get("input")))
        return next(replies)

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    assert control.home() == "/Users/u"
    assert control.home() == "/Users/u", "cached: one ssh round trip"
    assert control.file_size("/Users/u/f") == 4096
    with pytest.raises(native_ssh.NativeSshExecError, match="boom"):
        control.remove_path("/Users/u/f")
    assert len(calls) == 3


def test_kill_sessions_refuses_non_pids():
    with pytest.raises(ValueError):
        native_ssh.NativeSshServerControl(KEYED, platform="darwin").kill_sessions(["123; rm -rf /"])


# ── The Windows server-control twin (#5449) ──────────────────────────────────
#: ``native-sshd-fixture.ps1 -Action sessions`` around master 100: an app's
#: terminal connection (200: shell below it), the twin's own exec (300: its
#: marker below it), a pre-auth connection (400: sshd only), and a process
#: that is no sshd child of the master (500).
WIN_SESSIONS = (
    '{"master":100,"processes":['
    '{"pid":200,"ppid":100,"name":"sshd.exe","cmd":"sshd.exe -R"},'
    '{"pid":201,"ppid":200,"name":"sshd.exe","cmd":"sshd.exe -z"},'
    '{"pid":202,"ppid":201,"name":"bash.exe","cmd":"C:\\\\Git\\\\bin\\\\bash.exe"},'
    '{"pid":300,"ppid":100,"name":"sshd.exe","cmd":"sshd.exe -R"},'
    '{"pid":301,"ppid":300,"name":"sshd.exe","cmd":"sshd.exe -z"},'
    '{"pid":302,"ppid":301,"name":"bash.exe","cmd":"bash.exe -c \\"sh -s termihub_server_control\\""},'
    '{"pid":400,"ppid":100,"name":"sshd.exe","cmd":"sshd.exe -R"},'
    '{"pid":401,"ppid":400,"name":"sshd.exe","cmd":"sshd.exe -y"},'
    '{"pid":500,"ppid":100,"name":"conhost.exe","cmd":"conhost.exe 0x4"}'
    "]}"
)


def test_windows_terminal_connections_are_the_masters_session_children():
    assert native_ssh.windows_terminal_connections(WIN_SESSIONS) == {"200"}
    assert native_ssh.windows_terminal_connections('{"master":null,"processes":[]}') == set()
    assert native_ssh.windows_terminal_connections("") == set()


def test_sftp_paths_become_git_bash_paths():
    assert native_ssh.git_bash_path("/C:/Users/u/f.txt") == "C:/Users/u/f.txt"
    assert native_ssh.git_bash_path("/d:") == "d:/"
    assert native_ssh.git_bash_path("/home/u") == "/home/u"


def test_windows_exec_sends_the_script_on_stdin_without_quotes_in_the_command():
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")
    argv = control.ssh_argv('cat -- "$1"', "/C:/x")
    assert argv[0].lower().endswith("openssh\\ssh.exe") or argv[0].endswith("OpenSSH/ssh.exe")
    assert argv[argv.index("-F") + 1] == "NUL"
    assert argv[-1] == native_ssh.WINDOWS_EXEC_COMMAND
    assert not set(argv[-1]) & set("\"'\\"), "Win32-OpenSSH mangles quotes"


def test_windows_script_sets_args_and_inlines_stdin_data():
    import base64
    import subprocess as sp

    script = native_ssh.NativeSshServerControl.windows_script(
        'mkdir -p "$(dirname "$1")" && cat > "$1"', "/C:/a b/it's", stdin=b"x\r\ny"
    ).decode()
    first, rest = script.split("\n", 1)
    import shlex

    assert shlex.split(first) == ["set", "--", "C:/a b/it's"]
    assert base64.b64encode(b"x\r\ny").decode() in rest
    # The script is valid sh (parse only).
    assert sp.run(["sh", "-n"], input=script.encode(), check=False).returncode == 0


def test_windows_script_runs_in_a_posix_sh(tmp_path):
    import subprocess as sp

    target = tmp_path / "sub" / "f.txt"
    script = native_ssh.NativeSshServerControl.windows_script(
        'mkdir -p "$(dirname "$1")" && cat > "$1"', str(target), stdin=b"a\r\nb\n"
    )
    sp.run(["sh", "-s", native_ssh.WINDOWS_EXEC_MARKER], input=script, check=True)
    assert target.read_bytes() == b"a\r\nb\n"


def test_windows_sessions_and_kills_go_through_the_powershell_fixture(monkeypatch):
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")
    calls = []

    class _Done:
        returncode = 0
        stderr = ""

        def __init__(self, stdout):
            self.stdout = stdout

    replies = iter([_Done(WIN_SESSIONS), _Done("")])

    def fake_run(cmd, **_kw):
        calls.append(cmd)
        return next(replies)

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    assert control.session_pids() == {"200"}
    control.kill_sessions({"200"})
    assert [c[0] for c in calls] == ["pwsh", "pwsh"]
    assert calls[0][calls[0].index("-Action") + 1] == "sessions"
    assert calls[1][-4:] == ["-Dir", "/s", "-Pids", "200"]
    assert calls[1][calls[1].index("-Action") + 1] == "kill-sessions"


def test_windows_home_is_the_sftp_form(monkeypatch):
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")

    class _Result:
        returncode = 0
        stdout = b"C:/Users/termihubssh\n"
        stderr = b""

    monkeypatch.setattr(native_ssh.subprocess, "run", lambda cmd, **kw: _Result())
    assert control.home() == "/C:/Users/termihubssh"


def test_ssh_server_control_picks_the_native_twin(monkeypatch):
    from termihub_harness import fixtures

    # The Docker control probes `docker info` when built; no runtime is needed here.
    monkeypatch.setattr(fixtures, "container_runtime", lambda: None)
    monkeypatch.setattr(fixtures, "NATIVE_SSH_TARGET", KEYED)
    assert isinstance(fixtures.ssh_server_control(), native_ssh.NativeSshServerControl)
    assert isinstance(
        fixtures.ssh_server_control(fixtures.SSH_KEYS_SERVICE), native_ssh.NativeSshServerControl
    )
    # Where the native target serves no fixture-specific host, the sudo and
    # SFTP-only hosts stay Docker; where it serves one, that one is native
    # (#5423: both on macOS; #7324: the SFTP-only host on Windows).
    here = (sys.platform,)
    hosts = {"ssh_permission_fixtures": (), "ssh_sftp_only_fixtures": ()}
    monkeypatch.setattr(native_ssh, "HOST_FIXTURE_PLATFORMS", hosts)
    for service in (fixtures.SSH_SUDO_SERVICE, fixtures.SSH_SFTP_ONLY_SERVICE):
        assert isinstance(fixtures.ssh_server_control(service), fixtures.SshServerControl)
    hosts["ssh_sftp_only_fixtures"] = here
    assert isinstance(
        fixtures.ssh_server_control(fixtures.SSH_SFTP_ONLY_SERVICE),
        native_ssh.NativeSshServerControl,
    )
    assert isinstance(
        fixtures.ssh_server_control(fixtures.SSH_SUDO_SERVICE), fixtures.SshServerControl
    )
    hosts["ssh_permission_fixtures"] = here
    for service in (fixtures.SSH_SUDO_SERVICE, fixtures.SSH_SFTP_ONLY_SERVICE):
        assert isinstance(fixtures.ssh_server_control(service), native_ssh.NativeSshServerControl)
    # The no-sudo host's files are another user's: no control of it is offered.
    assert isinstance(
        fixtures.ssh_server_control(fixtures.SSH_NOSUDO_SERVICE), fixtures.SshServerControl
    )
    monkeypatch.setattr(fixtures, "NATIVE_SSH_TARGET", None)
    control = fixtures.ssh_server_control()
    assert isinstance(control, fixtures.SshServerControl)
    assert control.home() == "/home/testuser"


# ── Deployed agent on the native sshd (#5424) ─────────────────────────────────
def test_plain_agent_suites_are_served_on_macos_and_windows():
    """#5511: the plain deployed-agent fixture is served on both native lanes;
    the agent-host variants stay macOS only."""
    for plat in ("darwin", "win32"):
        assert native_ssh.serves_agent(plat)
        assert native_ssh.served_fixtures(plat) >= native_ssh.PLAIN_AGENT_FIXTURES
    assert native_ssh.serves_agent_variants("darwin")
    assert not native_ssh.serves_agent_variants("win32")
    assert native_ssh.served_fixtures("darwin") >= native_ssh.AGENT_FIXTURES
    assert not native_ssh.served_fixtures("win32") & native_ssh.AGENT_VARIANT_FIXTURES
    assert not native_ssh.serves_agent("linux")


def test_unmarked_agent_suite_is_not_ported_on_both_native_lanes():
    names = ["remote_agent_fixtures"]
    containers = {"remote_agent_fixtures", "remote_agent_pending_fixtures", "vnc_fixtures"}
    for plat in ("darwin", "win32"):
        unmarked = skip_reason(names, None, target=TARGET, platform=plat, container_fixtures=containers)
        assert unmarked == NOT_PORTED_REASON
        marked = skip_reason(
            names, ("darwin", "win32"), target=TARGET, platform=plat, container_fixtures=containers
        )
        assert marked is None
    darwin_only = skip_reason(
        names, ("darwin",), target=TARGET, platform="win32", container_fixtures=containers
    )
    assert darwin_only == NOT_PORTED_REASON


def test_agent_variants_are_served_on_macos_too():
    """#5444: the armed, real-swap and keyboard-interactive agent hosts run as
    variant sshds of the fixture, so unmarked they skip as not ported on macOS;
    a test that also needs another container keeps that container's reason."""
    containers = {"remote_agent_pending_fixtures", "remote_agent_update_swap_fixtures", "vnc_fixtures"}
    for name in ("remote_agent_pending_fixtures", "remote_agent_update_swap_fixtures"):
        assert (
            skip_reason([name], None, target=TARGET, platform="darwin", container_fixtures=containers)
            == NOT_PORTED_REASON
        )
        assert (
            skip_reason([name], ("darwin",), target=TARGET, platform="darwin", container_fixtures=containers)
            is None
        )
        assert (
            skip_reason([name], None, target=TARGET, platform="win32", container_fixtures=containers)
            is None
        )
    both = ["remote_agent_pending_fixtures", "vnc_fixtures"]
    assert (
        skip_reason(both, None, target=TARGET, platform="darwin", container_fixtures=containers)
        is None
    )


class _FakeSsh:
    """Replays ssh results per script substring and records what ran."""

    def __init__(self, replies):
        self.replies = replies
        self.calls = []

    def __call__(self, cmd, **kw):
        import shlex as _shlex

        script = _shlex.split(cmd[-1])[2]
        self.calls.append((script, kw.get("input")))
        for needle, out in self.replies:
            if needle in script:
                value = out(script) if callable(out) else out

                class _R:
                    returncode = 0
                    stdout = value
                    stderr = b""

                return _R()
        raise AssertionError(f"unexpected script {script!r}")


def test_install_agent_streams_and_renames_then_verifies(tmp_path, monkeypatch):
    import hashlib

    binary = tmp_path / "termihub-agent"
    binary.write_bytes(b"AGENT-BINARY")
    digest = hashlib.sha256(b"AGENT-BINARY").hexdigest()
    state = {"installed": False}

    def exists(_):
        return b"yes" if state["installed"] else b"no"

    def install(_):
        state["installed"] = True
        return b""

    fake = _FakeSsh(
        [
            ('"$HOME"', b"/Users/u"),
            ("[ -e", exists),
            ("mv -f", install),
            ("sha256", f"{digest}  -\n".encode()),
        ]
    )
    monkeypatch.setattr(native_ssh.subprocess, "run", fake)
    control = native_ssh.NativeSshServerControl(KEYED, platform="darwin")
    assert control.install_agent(binary) == "/Users/u/.local/bin/termihub-agent"
    streamed = [inp for script, inp in fake.calls if "mv -f" in script]
    assert streamed == [b"AGENT-BINARY"]
    # Already installed with the same digest: no second upload.
    fake.calls.clear()
    control.install_agent(binary)
    assert not [s for s, _ in fake.calls if "mv -f" in s]


def test_install_agent_fails_on_a_digest_mismatch(tmp_path, monkeypatch):
    binary = tmp_path / "termihub-agent"
    binary.write_bytes(b"AGENT-BINARY")
    monkeypatch.setattr(native_ssh, "AGENT_INSTALL_SETTLE_S", 0.0)
    fake = _FakeSsh(
        [('"$HOME"', b"/Users/u"), ("[ -e", b"no"), ("mv -f", b""), ("sha256", b"00 -\n")]
    )
    monkeypatch.setattr(native_ssh.subprocess, "run", fake)
    with pytest.raises(native_ssh.NativeSshExecError, match="expected"):
        native_ssh.NativeSshServerControl(KEYED, platform="darwin").install_agent(binary)
    # Every attempt installed again before giving up.
    installs = [s for s, _ in fake.calls if "mv -f" in s]
    assert len(installs) == native_ssh.AGENT_INSTALL_ATTEMPTS


def test_install_agent_waits_out_a_parallel_installers_move_aside(tmp_path, monkeypatch):
    """Another worker's install leaves the path briefly missing (#6353)."""
    import hashlib

    binary = tmp_path / "termihub-agent"
    binary.write_bytes(b"AGENT-BINARY")
    digest = hashlib.sha256(b"AGENT-BINARY").hexdigest()
    monkeypatch.setattr(native_ssh.time, "sleep", lambda _s: None)
    reads = iter([None, None, digest])

    class _Missing:
        returncode = 1
        stdout = b""
        stderr = b"sh: line 2: termihub-agent: No such file or directory"

    def sha(cmd, **kw):
        value = next(reads)
        if value is None:
            return _Missing()
        return fake_ok(cmd, **kw)

    fake_ok = _FakeSsh(
        [
            ('"$HOME"', b"/Users/u"),
            ("[ -e", b"no"),
            ("mv -f", b""),
            ("sha256", f"{digest}  -\n".encode()),
        ]
    )

    def fake(cmd, **kw):
        import shlex as _shlex

        if "sha256" in _shlex.split(cmd[-1])[2]:
            return sha(cmd, **kw)
        return fake_ok(cmd, **kw)

    monkeypatch.setattr(native_ssh.subprocess, "run", fake)
    control = native_ssh.NativeSshServerControl(KEYED, platform="darwin")
    assert control.install_agent(binary) == "/Users/u/.local/bin/termihub-agent"
    # One install: the missing reads were waited out, not reinstalled over.
    assert len([s for s, _ in fake_ok.calls if "mv -f" in s]) == 1


class _FakeWindowsSsh:
    """Replays Windows exec results per script substring (the script is on stdin)."""

    def __init__(self, replies):
        self.replies = replies
        self.calls = []

    def __call__(self, cmd, **kw):
        assert cmd[-1] == native_ssh.WINDOWS_EXEC_COMMAND
        stdin = kw.get("input") or b""
        self.calls.append(stdin)
        for needle, out in self.replies:
            if needle.encode() in stdin.split(b"\n", 2)[1]:
                value = out(stdin) if callable(out) else out

                class _R:
                    returncode = 0
                    stdout = value
                    stderr = b""

                return _R()
        raise AssertionError(f"unexpected script {stdin[:200]!r}")


WIN_AGENT = "C:/Users/termihubssh/AppData/Local/termiHub/agent/termihub-agent.exe"


def test_windows_agent_path_is_the_deploy_location_in_forward_slash_form(monkeypatch):
    fake = _FakeWindowsSsh([("LOCALAPPDATA", f"{WIN_AGENT}\n".encode())])
    monkeypatch.setattr(native_ssh.subprocess, "run", fake)
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")
    assert control.windows_agent_path() == WIN_AGENT
    # Resolved once per control.
    control.windows_agent_path()
    assert len(fake.calls) == 1


@pytest.mark.parametrize(
    "out",
    [
        "C:/Users/a b/AppData/Local/termiHub/agent/termihub-agent.exe",
        "C:/Users/a;b/AppData/Local/termiHub/agent/termihub-agent.exe",
        "C:/Users/../AppData/Local/termiHub/agent/termihub-agent.exe",
        "/c/Users/u/AppData/Local/termiHub/agent/termihub-agent.exe",
        "C:/Users/u/AppData/Local/termiHub/agent/termihub-agent",
        "",
    ],
)
def test_windows_agent_path_refuses_what_the_app_cannot_launch_unquoted(monkeypatch, out):
    fake = _FakeWindowsSsh([("LOCALAPPDATA", out.encode())])
    monkeypatch.setattr(native_ssh.subprocess, "run", fake)
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")
    with pytest.raises(native_ssh.NativeSshExecError, match="unquoted"):
        control.windows_agent_path()


def test_windows_install_agent_uploads_raw_then_renames(tmp_path, monkeypatch):
    import hashlib

    data = bytes(range(256)) * 4
    binary = tmp_path / "termihub-agent.exe"
    binary.write_bytes(data)
    digest = hashlib.sha256(data).hexdigest()
    state = {"installed": False}
    uploads = []

    def install(_stdin):
        state["installed"] = True
        return b""

    script_fake = _FakeWindowsSsh(
        [
            ("LOCALAPPDATA", WIN_AGENT.encode()),
            ("[ -e", lambda _: b"yes" if state["installed"] else b"no"),
            ("mkdir -p", b""),
            ('mv -f "$2"', install),
            ("sha256", f"{digest}  -\n".encode()),
        ]
    )

    def fake_run(cmd, **kw):
        if cmd[-1].startswith("cat >"):
            uploads.append((cmd[-1], kw.get("input")))

            class _R:
                returncode = 0
                stdout = b""
                stderr = b""

            return _R()
        return script_fake(cmd, **kw)

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")
    assert control.install_agent(binary) == WIN_AGENT
    (command, sent), = uploads
    # The binary goes to cat as is, beside the agent, under a marked command
    # without quotes; the rename names that temp file.
    assert sent == data
    assert command.startswith(f"cat >{WIN_AGENT}.tmp.")
    assert command.endswith(f"; : {native_ssh.WINDOWS_EXEC_MARKER}")
    assert not set(command) & set("\"'\\")
    tmp = command[len("cat >") : command.index(";")]
    (rename,) = [c for c in script_fake.calls if b'mv -f "$2"' in c]
    assert shlex.split(rename.split(b"\n", 1)[0].decode()) == ["set", "--", WIN_AGENT, tmp]
    with pytest.raises(ValueError, match="variants"):
        control.install_agent(binary, home="C:/x")


@pytest.mark.parametrize("path", ["C:/a b/x.exe", "C:/a'b/x.exe", "C:/a;b/x.exe", "C:\\a\\x.exe", ""])
def test_windows_upload_command_refuses_paths_it_cannot_name_unquoted(path):
    with pytest.raises(ValueError, match="unquoted"):
        native_ssh.windows_upload_command(path)


def test_windows_upload_and_rename_run_in_a_posix_sh(tmp_path):
    """The upload command and the rename script, run for real in the local
    ``sh`` (dash on Linux, bash elsewhere): the bytes land intact and an
    existing agent is replaced, with nothing left beside it."""
    import shutil
    import subprocess as sp

    missing = [tool for tool in ("sh", "cat", "mv", "rm") if shutil.which(tool) is None]
    assert not missing, f"the install needs {missing} on this host"
    dest = tmp_path / "termiHub" / "agent" / "termihub-agent.exe"
    dest.parent.mkdir(parents=True)
    dest.write_bytes(b"old agent")
    tmp = f"{dest}.tmp.1-2"
    data = b"\x00\x01binary\r\n\xff" * 5000
    upload = native_ssh.windows_upload_command(tmp)
    sp.run(["sh", "-c", upload], input=data, check=True)
    script = native_ssh.NativeSshServerControl.windows_script(
        native_ssh.WINDOWS_AGENT_INSTALL_SCRIPT, str(dest), tmp
    )
    result = sp.run(["sh", "-s", native_ssh.WINDOWS_EXEC_MARKER], input=script, capture_output=True)
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    assert dest.read_bytes() == data
    assert sorted(p.name for p in dest.parent.iterdir()) == ["termihub-agent.exe"]


def test_system_test_agent_binary_is_an_exe_for_a_windows_triple():
    from termihub_harness import fixtures

    assert fixtures.system_test_agent_binary("x86_64-pc-windows-msvc").name == "termihub-agent.exe"
    assert fixtures.system_test_agent_binary("aarch64-apple-darwin").name == "termihub-agent"


def test_agent_service_control_is_native_on_macos(monkeypatch):
    from termihub_harness import fixtures

    monkeypatch.setattr(fixtures, "container_runtime", lambda: None)
    monkeypatch.setattr(fixtures, "NATIVE_SSH_TARGET", KEYED)
    monkeypatch.setattr(native_ssh, "AGENT_PLATFORMS", (sys.platform,))
    assert isinstance(
        fixtures.ssh_server_control(fixtures.REMOTE_AGENT_SERVICE),
        native_ssh.NativeSshServerControl,
    )
    monkeypatch.setattr(native_ssh, "AGENT_PLATFORMS", ())
    control = fixtures.ssh_server_control(fixtures.REMOTE_AGENT_SERVICE)
    assert isinstance(control, fixtures.SshServerControl)
    assert control.agent_crash_dir() == "/home/testuser/.config/termihub-agent/logs/crash-reports"


# ── Agent-host variants (#5444) ───────────────────────────────────────────────
def test_variant_ports_are_fixed_offsets_above_the_main_sshd():
    ports = {name: native_ssh.variant_port(TARGET, name) for name in ("pending", "swap", "kbdint")}
    assert ports == {"pending": 22410, "swap": 22411, "kbdint": 22412}
    assert TARGET.jump_port not in ports.values()


def test_variant_up_passes_its_port_env_and_kbdint(monkeypatch, tmp_path):
    target = NativeSshTarget(port=1000, username="u", password="p", state_dir=str(tmp_path))
    calls = []

    class _Done:
        returncode = 0
        stdout = "log line\n/home/v/pending\n"
        stderr = ""

    def fake_run(cmd, **_kw):
        calls.append(cmd)
        return _Done()

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    variant = native_ssh.NativeAgentVariant(target, "kbdint")
    assert variant.up({"A": "1", "B": "two"}, kbdint=True) == "/home/v/pending"
    (cmd,) = calls
    assert cmd[2:7] == ["variant-up", "--variant", "kbdint", "--port", "1012"]
    assert cmd[7:11] == ["--setenv", "A=1", "--setenv", "B=two"]
    assert "--kbdint" in cmd and cmd[-2:] == ["--dir", str(tmp_path)]


def test_variant_up_failure_is_an_error_not_a_skip(monkeypatch, tmp_path):
    target = NativeSshTarget(port=1000, username="u", password="p", state_dir=str(tmp_path))

    class _Failed:
        returncode = 1
        stdout = ""
        stderr = "--kbdint needs a --password-login fixture"

    monkeypatch.setattr(native_ssh.subprocess, "run", lambda *_a, **_k: _Failed())
    with pytest.raises(native_ssh.NativeSshExecError, match="password-login"):
        native_ssh.NativeAgentVariant(target, "kbdint").up(kbdint=True)


def test_ed25519_matches_the_rfc8032_vector():
    from termihub_harness import ed25519

    # RFC 8032 section 7.1, TEST 2 (one-byte message 0x72).
    seed = bytes.fromhex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb")
    assert ed25519.public_key(seed).hex() == (
        "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c"
    )
    assert ed25519.sign(seed, b"\x72").hex() == (
        "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da"
        "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"
    )


def test_ed25519_reads_the_committed_test_only_key():
    from termihub_harness import ed25519
    from termihub_harness.fixtures import TEST_ONLY_UPDATE_KEY

    seed = ed25519.seed_from_pem(TEST_ONLY_UPDATE_KEY.read_text(encoding="utf-8"))
    assert len(seed) == 32
    signature = ed25519.sign_agent_update(b"agent bytes", TEST_ONLY_UPDATE_KEY)
    import base64

    assert len(base64.b64decode(signature)) == 64
    with pytest.raises(ValueError):
        ed25519.seed_from_pem("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n")


# ── Fixture-specific hosts (#5423) ────────────────────────────────────────────
def test_fixture_specific_hosts_are_served_on_macos():
    hosts = set(native_ssh.HOST_FIXTURES)
    assert hosts == {"ssh_permission_fixtures", "ssh_banner_fixtures", "ssh_sftp_only_fixtures"}
    assert set(native_ssh.HOST_FIXTURE_PLATFORMS) == hosts
    assert native_ssh.served_fixtures("darwin") >= hosts
    assert not native_ssh.served_host_fixtures("linux")
    containers = hosts | {"vnc_fixtures"}
    for name in hosts:
        # Unmarked: not ported on macOS; marked: runs.
        assert (
            skip_reason([name], None, target=TARGET, platform="darwin", container_fixtures=containers)
            == NOT_PORTED_REASON
        )
        assert (
            skip_reason([name], ("darwin",), target=TARGET, platform="darwin", container_fixtures=containers)
            is None
        )


def test_windows_serves_the_banner_and_sftp_only_hosts_only():
    """#7324: the Windows fixture has the hosts that are sshd config alone; the
    sudo hosts keep the container fixture's own skip reason there."""
    served = {"ssh_banner_fixtures", "ssh_sftp_only_fixtures"}
    assert native_ssh.served_host_fixtures("win32") == served
    assert not native_ssh.serves_host("ssh_permission_fixtures", "win32")
    assert not native_ssh.serves_host("ssh_fixtures", "win32"), "not a host fixture"
    containers = set(native_ssh.HOST_FIXTURES) | {"vnc_fixtures"}

    def reason(name, platforms):
        return skip_reason(
            [name], platforms, target=TARGET, platform="win32", container_fixtures=containers
        )

    for name in served:
        # Marked for Windows: runs. Marked for macOS only, or unmarked: not ported.
        assert reason(name, ("darwin", "win32")) is None
        assert reason(name, ("darwin",)) == NOT_PORTED_REASON
        assert reason(name, None) == NOT_PORTED_REASON
    for platforms in (None, ("darwin",), ("darwin", "win32")):
        assert reason("ssh_permission_fixtures", platforms) is None


def test_the_ported_host_suites_are_marked_for_windows():
    """The seven tests #7324 moves off the bulk-windows skip budget."""
    import ast

    tests_dir = Path(__file__).resolve().parent
    counts = {}
    for module, fixture in (
        ("test_ssh_banner.py", "ssh_banner_fixtures"),
        ("test_sftp_only_host_live.py", "ssh_sftp_only_fixtures"),
        ("test_editor_permissions_live.py", "ssh_permission_fixtures"),
    ):
        tree = ast.parse((tests_dir / module).read_text(encoding="utf-8"))
        for cls in (node for node in tree.body if isinstance(node, ast.ClassDef)):
            decorators = [ast.unparse(d) for d in cls.decorator_list]
            if not any(f"usefixtures('{fixture}')" in d for d in decorators):
                continue
            marker = next(d for d in decorators if "native_sshd" in d)
            tests = [
                n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name.startswith("test_")
            ]
            counts[fixture] = (len(tests), "'win32'" in marker)
    assert counts["ssh_banner_fixtures"] == (2, True)
    assert counts["ssh_sftp_only_fixtures"] == (5, True)
    # The sudo hosts stay off Windows: their three tests keep skipping there.
    assert counts["ssh_permission_fixtures"] == (3, False)


def test_variant_argv_translates_the_host_flags_for_the_powershell_twin(tmp_path):
    posix = native_ssh.variant_argv(
        "variant-up", str(tmp_path), "--variant", "banner", "--port", "1015", "--banner",
        platform="darwin",
    )
    assert posix[0] == "bash" and posix[2:] == [
        "variant-up", "--variant", "banner", "--port", "1015", "--banner", "--dir", str(tmp_path),
    ]
    win = native_ssh.variant_argv(
        "variant-up", str(tmp_path), "--variant", "sftponly", "--port", "1016", "--sftp-only",
        platform="win32",
    )
    assert win[0] == "pwsh" and win[-1] == "-SftpOnly"
    tail = win[win.index("-Action") :]
    assert tail == [
        "-Action", "variant-up", "-Dir", str(tmp_path),
        "-Variant", "sftponly", "-Port", "1016", "-SftpOnly",
    ]
    assert native_ssh.variant_argv(
        "variant-log", str(tmp_path), "--variant", "banner", platform="win32"
    )[-2:] == ["-Variant", "banner"]
    # A flag the Windows fixture does not have must not be dropped silently.
    for flag in ("--sudoer", "--second-user", "--elevated-target", "--kbdint", "--setenv"):
        with pytest.raises(ValueError, match="Windows native sshd fixture has no"):
            native_ssh.variant_argv("variant-up", str(tmp_path), flag, platform="win32")


def test_windows_variant_up_calls_the_powershell_twin_and_returns_the_home(monkeypatch, tmp_path):
    target = NativeSshTarget(port=1000, username="u", password="p", state_dir=str(tmp_path))
    calls = []

    class _Done:
        returncode = 0
        stdout = "/C:/Users/termihubssh\n"
        stderr = "native-sshd: variant banner sshd listening"

    def fake_run(cmd, **_kw):
        calls.append(cmd)
        return _Done()

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    variant = native_ssh.NativeAgentVariant(target, "banner", platform="win32")
    home = variant.up(flags=native_ssh.HOST_VARIANT_FLAGS["banner"])
    assert home == "/C:/Users/termihubssh"
    (cmd,) = calls
    assert cmd[0] == "pwsh"
    assert cmd[cmd.index("-Action") + 1] == "variant-up"
    assert cmd[-5:] == ["-Variant", "banner", "-Port", "1015", "-Banner"]
    # No per-variant env or keyboard-interactive host on Windows: refused
    # before the fixture is called, as an error and not a quiet plain host.
    for kwargs in ({"env": {"A": "1"}}, {"kbdint": True}):
        with pytest.raises(native_ssh.NativeSshExecError, match="Windows native sshd fixture"):
            variant.up(**kwargs)
    with pytest.raises(native_ssh.NativeSshExecError, match="has no --sudoer"):
        native_ssh.NativeAgentVariant(target, "sudo", platform="win32").up(
            flags=native_ssh.HOST_VARIANT_FLAGS["sudo"]
        )
    assert len(calls) == 1


def test_every_host_is_a_variant_with_flags_and_its_own_port():
    names = [name for hosts in native_ssh.HOST_FIXTURES.values() for name in hosts]
    assert sorted(names) == sorted(native_ssh.HOST_VARIANT_FLAGS)
    ports = {name: native_ssh.variant_port(TARGET, name) for name in native_ssh.VARIANT_PORT_OFFSETS}
    assert len(set(ports.values())) == len(ports), "two variants share a port"
    assert TARGET.jump_port not in ports.values()
    assert ports["sudo"] == 22413 and ports["sftponly"] == 22416
    # Only the sudo host gets the sudo rule; the no-sudo host is the second user.
    assert "--sudoer" in native_ssh.HOST_VARIANT_FLAGS["sudo"]
    assert "--sudoer" not in native_ssh.HOST_VARIANT_FLAGS["nosudo"]
    assert "--second-user" in native_ssh.HOST_VARIANT_FLAGS["nosudo"]


def test_variant_up_passes_the_host_flags(monkeypatch, tmp_path):
    target = NativeSshTarget(port=1000, username="u", password="p", state_dir=str(tmp_path))
    calls = []

    class _Done:
        returncode = 0
        stdout = "/home/v/sudo\n"
        stderr = ""

    def fake_run(cmd, **_kw):
        calls.append(cmd)
        return _Done()

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    variant = native_ssh.NativeAgentVariant(target, "sudo")
    assert variant.ensure(flags=native_ssh.HOST_VARIANT_FLAGS["sudo"]) == "/home/v/sudo"
    (cmd,) = calls
    assert cmd[2:7] == ["variant-up", "--variant", "sudo", "--port", "1013"]
    assert cmd[7:9] == ["--sudoer", "--elevated-target"]


@pytest.fixture
def fixture_state(tmp_path, monkeypatch):
    """A fake fixture state dir (no sshd), and a ``sudo`` shim that records any call.

    The real script runs against it: every refusal below must happen before
    anything privileged, so the shim must never be called.
    """
    if sys.platform == "win32":
        pytest.skip("the fixture script's POSIX path")
    state = tmp_path / "state"
    state.mkdir()
    (state / "sshd_config").write_text("# fake\n", encoding="utf-8")
    (state / "port").write_text("1\n", encoding="utf-8")
    shims = tmp_path / "bin"
    shims.mkdir()
    marker = tmp_path / "sudo-called"
    shim = shims / "sudo"
    shim.write_text(f"#!/bin/sh\necho \"$@\" >> '{marker}'\nexit 1\n", encoding="utf-8")
    shim.chmod(0o755)
    monkeypatch.setenv("PATH", f"{shims}:{os.environ['PATH']}")
    for name in ("CI", "TERMIHUB_NATIVE_SSHD_ALLOW_SYSTEM_USER", "GITHUB_ACTIONS"):
        monkeypatch.delenv(name, raising=False)
    return state, marker


def _fixture_sh(*args):
    return subprocess.run(
        ["bash", str(native_ssh._FIXTURE_SH), *args],
        capture_output=True,
        text=True,
        timeout=60,
    )


@pytest.mark.parametrize("flag", ["--sudoer", "--second-user", "--elevated-target"])
def test_system_changes_refuse_off_ci(fixture_state, flag):
    state, marker = fixture_state
    result = _fixture_sh("variant-up", "--variant", "sudo", "--port", "2", flag, "--dir", str(state))
    assert result.returncode != 0
    assert "runs only on CI" in result.stderr
    assert not marker.exists(), "nothing privileged may run before the guard"
    assert not (state / "variants" / "sudo").exists()


def test_system_changes_need_the_root_fixture_even_when_allowed(fixture_state, monkeypatch):
    state, marker = fixture_state
    monkeypatch.setenv("TERMIHUB_NATIVE_SSHD_ALLOW_SYSTEM_USER", "1")
    result = _fixture_sh("variant-up", "--variant", "sudo", "--port", "2", "--sudoer", "--dir", str(state))
    assert result.returncode != 0
    assert "needs a --password-login fixture" in result.stderr
    assert not marker.exists()


def test_sudoer_and_second_user_exclude_each_other(fixture_state):
    state, marker = fixture_state
    result = _fixture_sh(
        "variant-up", "--variant", "x", "--port", "2", "--sudoer", "--second-user", "--dir", str(state)
    )
    assert result.returncode != 0
    assert "exclude each other" in result.stderr
    assert not marker.exists()


@pytest.mark.parametrize(
    ("state_file", "content", "message"),
    [
        ("sudoers_dropin", "/etc/sudoers", "unexpected sudoers file"),
        ("elevated_target", "/etc/passwd", "unexpected file"),
        ("second_user", "someone", "unexpected user"),
    ],
)
def test_down_removes_only_the_recorded_fixed_paths(fixture_state, state_file, content, message):
    state, marker = fixture_state
    (state / state_file).write_text(content + "\n", encoding="utf-8")
    result = _fixture_sh("down", "--dir", str(state))
    assert result.returncode != 0
    assert message in result.stderr
    assert not marker.exists()


def test_down_without_system_changes_is_idempotent(fixture_state):
    state, marker = fixture_state
    for _ in range(2):
        result = _fixture_sh("down", "--dir", str(state))
        assert result.returncode == 0, result.stderr
    assert not state.exists()
    assert not marker.exists()


# ── Only this app's connection is dropped (#6600) ────────────────────────────


def test_lsof_peer_ports_reads_the_server_side_sockets():
    output = "\n".join(
        [
            "p300",
            "f5",
            "n127.0.0.1:22400->127.0.0.1:51001",
            "p301",
            "f3",
            "n[::1]:22400->[::1]:51002",
            # The login user's own outbound socket to the sshd: its client end.
            "p302",
            "n127.0.0.1:51003->127.0.0.1:22400",
            # Another port entirely.
            "p303",
            "n127.0.0.1:8080->127.0.0.1:51004",
            "pbogus",
            "n127.0.0.1:22400->127.0.0.1:51005",
        ]
    )
    assert native_ssh.lsof_peer_ports(output, 22400) == {"300": 51001, "301": 51002}


def test_windows_peer_ports_parses_the_fixture_json():
    peers = native_ssh.windows_peer_ports('{"200":51001,"210":51002}')
    assert peers == {"200": 51001, "210": 51002}
    assert native_ssh.windows_peer_ports("{}") == {}
    assert native_ssh.windows_peer_ports("") == {}


def test_own_connections_keeps_only_the_apps_peers():
    peers = {"300": 51001, "310": 51009}
    assert native_ssh.own_connections({"300", "310", "320"}, peers, {51001}) == {"300"}
    assert native_ssh.own_connections({"300"}, peers, set()) == set()


def test_new_sessions_leaves_a_parallel_workers_connection_alone(monkeypatch):
    """Nightly 47586846206: a parallel worker's connection landed in the diff."""
    control = native_ssh.NativeSshServerControl(KEYED, platform="darwin")
    sessions = iter([{"100"}, {"100", "300", "310"}])
    ports = iter([{50000}, {50000, 51001}])
    monkeypatch.setattr(control, "session_pids", lambda: next(sessions))
    monkeypatch.setattr(native_ssh, "app_client_ports", lambda pid, port: next(ports))
    seen = []

    def peer_ports(pids):
        seen.append(set(pids))
        # 310 is the other worker's app, connected from its own port.
        return {"300": 51001, "310": 51777}

    monkeypatch.setattr(control, "peer_ports", peer_ports)
    before = control.session_snapshot(1234)
    assert before == native_ssh.SessionSnapshot(frozenset({"100"}), frozenset({50000}))
    assert control.new_sessions(before, 1234) == {"300"}
    assert seen == [{"300", "310"}]


def test_new_sessions_is_empty_until_the_app_has_connected(monkeypatch):
    control = native_ssh.NativeSshServerControl(KEYED, platform="darwin")
    monkeypatch.setattr(native_ssh, "app_client_ports", lambda pid, port: {50000})
    monkeypatch.setattr(control, "session_pids", lambda: {"100", "310"})
    monkeypatch.setattr(control, "peer_ports", lambda pids: pytest.fail("no app connection yet"))
    before = native_ssh.SessionSnapshot(frozenset({"100"}), frozenset({50000}))
    assert control.new_sessions(before, 1234) == set()


def test_app_client_ports_finds_this_process_connection():
    import socket

    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.bind(("127.0.0.1", 0))
    server.listen(1)
    client = socket.create_connection(server.getsockname())
    accepted, _ = server.accept()
    try:
        port = server.getsockname()[1]
        local = client.getsockname()[1]
        assert local in native_ssh.app_client_ports(os.getpid(), port)
        # The listener itself, and sockets to other ports, are no clients of it.
        assert port not in native_ssh.app_client_ports(os.getpid(), port)
    finally:
        for sock in (accepted, client, server):
            sock.close()


def test_app_client_ports_needs_the_app_pid():
    with pytest.raises(ValueError, match="PID"):
        native_ssh.app_client_ports(None, 22400)


def test_posix_peer_ports_run_lsof_as_the_login_user(monkeypatch):
    control = native_ssh.NativeSshServerControl(KEYED, platform="darwin")
    calls = []

    def fake_run(script, *args, **_kw):
        calls.append((script, args))
        return "p300\nn127.0.0.1:22400->127.0.0.1:51001\n"

    monkeypatch.setattr(control, "_run", fake_run)
    assert control.peer_ports({"310", "300"}) == {"300": 51001}
    assert "lsof" in calls[0][0] and calls[0][1] == ("300,310",)
    with pytest.raises(ValueError):
        control.peer_ports(["1; rm -rf /"])


def test_windows_peer_ports_go_through_the_powershell_fixture(monkeypatch):
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")
    calls = []

    class _Done:
        returncode = 0
        stderr = ""
        stdout = '{"200":51001}'

    def fake_run(cmd, **_kw):
        calls.append(cmd)
        return _Done()

    monkeypatch.setattr(native_ssh.subprocess, "run", fake_run)
    assert control.peer_ports({"200"}) == {"200": 51001}
    assert calls[0][calls[0].index("-Action") + 1] == "client-ports"
    assert calls[0][-2:] == ["-Pids", "200"]


# ── Windows: pairing connections with sockets in creation order (#6882) ─────
# On the runner the master owns every accepted socket and sshd keeps its log
# locked, so the fixture's exact "ports" is empty and the harness pairs the
# master's connections with its sockets by creation time.


def test_windows_peer_ports_pairs_connections_with_sockets_by_creation_time():
    peers = native_ssh.windows_peer_ports(
        json.dumps(
            {
                "ports": {},
                "connections": [
                    {"pid": 300, "created": 1_000_120},
                    {"pid": 200, "created": 1_000_020},
                ],
                "sockets": [
                    # All owned by the master (7): the TCP table cannot tell them apart.
                    {"port": 51002, "owner": 7, "created": 1_000_100},
                    {"port": 51001, "owner": 7, "created": 1_000_000},
                    # Accepted, but its connection's sshd is not spawned yet.
                    {"port": 51003, "owner": 7, "created": 1_000_200},
                ],
            }
        )
    )
    assert peers == {"200": 51001, "300": 51002}


def test_pair_by_creation_follows_the_masters_accept_order_under_a_backlog():
    """Two clients connect before the master spawns the first connection's sshd."""
    peers = native_ssh.pair_by_creation(
        [("200", 1_000_300), ("300", 1_000_500)],
        [(51002, 1_000_010), (51001, 1_000_000)],
    )
    assert peers == {"200": 51001, "300": 51002}


def test_pair_by_creation_keeps_exact_matches_and_pairs_the_rest():
    peers = native_ssh.pair_by_creation(
        [("200", 1_000_020), ("300", 1_000_120), ("400", 1_000_220)],
        [(51001, 1_000_000), (51002, 1_000_100), (51003, 1_000_200)],
        {"300": 51002},
    )
    assert peers == {"200": 51001, "300": 51002, "400": 51003}


def test_pair_by_creation_never_gives_a_connection_a_later_socket():
    # 300's socket is not in the table (it is closing): it stays unpaired
    # rather than taking the socket of the connection after it.
    peers = native_ssh.pair_by_creation(
        [("300", 1_000_000), ("400", 1_000_500)],
        [(51004, 1_000_400)],
    )
    assert peers == {"400": 51004}


def test_pair_by_creation_allows_rounding_slack_only():
    slack = native_ssh.CREATION_SLACK_MS
    peers = native_ssh.pair_by_creation([("200", 1_000_000)], [(51001, 1_000_000 + slack)])
    assert peers == {"200": 51001}
    late = native_ssh.pair_by_creation([("200", 1_000_000)], [(51001, 1_000_001 + slack)])
    assert late == {}


def test_windows_peer_ports_skips_entries_without_a_creation_time():
    peers = native_ssh.windows_peer_ports(
        json.dumps(
            {
                "ports": {"500": 51005},
                "connections": [{"pid": 200, "created": None}, {"pid": 300, "created": 1_000_100}],
                "sockets": [
                    {"port": 51001, "created": 0},
                    {"port": 51002, "created": 1_000_050},
                    {"port": 51005, "created": 1_000_000},
                ],
            }
        )
    )
    assert peers == {"500": 51005, "300": 51002}


def test_new_sessions_on_windows_finds_the_apps_connection_without_the_log(monkeypatch):
    """Nightly 47883132862: the fixture knew no port exactly, the wait timed out."""
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")
    ports = iter([{50000}, {50000, 51002}])
    sessions = iter([{"100"}, {"100", "200", "300"}])
    monkeypatch.setattr(native_ssh, "app_client_ports", lambda pid, port: next(ports))
    monkeypatch.setattr(control, "session_pids", lambda: next(sessions))
    fixture_json = json.dumps(
        {
            "ports": {},
            "connections": [
                {"pid": 100, "created": 900_000},
                {"pid": 200, "created": 1_000_020},
                {"pid": 300, "created": 1_000_120},
            ],
            "sockets": [
                {"port": 50000, "owner": 7, "created": 899_990},
                {"port": 51001, "owner": 7, "created": 1_000_000},
                {"port": 51002, "owner": 7, "created": 1_000_100},
            ],
        }
    )
    monkeypatch.setattr(control, "_windows_fixture", lambda action, *extra: fixture_json)
    before = control.session_snapshot(1234)
    # 200 is a parallel worker's connection (port 51001); 300 is this app's.
    assert control.new_sessions(before, 1234) == {"300"}
    note = control.attribution_note()
    assert "[51002]" in note and "'300': 51002" in note and "fixture:" in note


def test_attribution_note_names_the_gap_when_nothing_is_mapped(monkeypatch):
    control = native_ssh.NativeSshServerControl(KEYED, platform="win32")
    assert "never polled" in control.attribution_note()
    monkeypatch.setattr(native_ssh, "app_client_ports", lambda pid, port: {51002})
    monkeypatch.setattr(control, "session_pids", lambda: {"300"})
    monkeypatch.setattr(control, "_windows_fixture", lambda action, *extra: '{"ports":{}}')
    before = native_ssh.SessionSnapshot(frozenset(), frozenset())
    assert control.new_sessions(before, 1234) == set()
    note = control.attribution_note()
    assert "[51002]" in note and "['300']" in note and "peer ports {}" in note


def test_wait_for_own_sessions_names_the_last_poll_on_a_timeout():
    from types import SimpleNamespace

    from termihub_harness.systemtest import SystemTest

    class _Control:
        def new_sessions(self, before, app_pid):
            return set()

        def attribution_note(self):
            return "app's new client ports [51002], new connections ['300'], peer ports {}"

    test = SystemTest.__new__(SystemTest)
    test.app = SimpleNamespace(pid=1234)

    def timed_out(predicate, *, what, **_kw):
        assert predicate() is False
        raise AssertionError(f"timed out waiting for {what} (last error: None)")

    test.wait = timed_out
    with pytest.raises(AssertionError, match=r"last poll: app's new client ports \[51002\]"):
        test.wait_for_own_sessions(_Control(), None, what="its sshd session")
    test.wait = lambda predicate, **_kw: predicate() or {"300"}
    assert test.wait_for_own_sessions(_Control(), None) == {"300"}
