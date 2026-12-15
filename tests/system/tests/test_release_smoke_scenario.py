"""The release install-smoke real-input scenario (#6152) — normal lane.

Pure helpers of scripts/internal/release-smoke-scenario.py, plus its
``--prepare-only`` run: no app, no display, no input is injected.
"""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "scripts" / "internal" / "release-smoke-scenario.py"


def _load():
    spec = importlib.util.spec_from_file_location("release_smoke_scenario", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


scenario = _load()


@pytest.mark.parametrize(
    ("platform", "new_terminal", "settings", "close"),
    [
        ("linux", "ctrl+shift+`", "ctrl+,", "x11"),
        ("win32", "ctrl+shift+`", "ctrl+,", "wm-close"),
        ("darwin", "cmd+shift+`", "cmd+,", "menu"),
    ],
)
def test_shortcuts_and_close_follow_the_app_defaults(platform, new_terminal, settings, close):
    # app/src/services/keybindings.ts: new-terminal and open-settings defaults.
    assert scenario.shortcut("new-terminal", platform) == new_terminal
    assert scenario.shortcut("open-settings", platform) == settings
    assert scenario.default_close(platform) == close


def test_linux_scratch_profile_moves_home_xdg_and_history(tmp_path):
    env = scenario.scratch_env(tmp_path, {"HOME": "/home/runner", "PATH": "/bin"}, "linux")
    home = tmp_path / "home"
    assert env["HOME"] == str(home)
    assert env["HISTFILE"] == str(home / ".shell_history")
    assert env["XDG_DATA_HOME"] == str(home / ".local" / "share")
    assert env["XDG_CONFIG_HOME"] == str(home / ".config")
    assert env["PATH"] == "/bin"
    assert scenario.default_log_path(env, "linux") == (
        home / ".local" / "share" / "com.termihub.app" / "logs" / "termihub.log"
    )


def test_macos_log_follows_the_scratch_home(tmp_path):
    env = scenario.scratch_env(tmp_path, {"HOME": "/Users/runner"}, "darwin")
    assert env["ZDOTDIR"] == env["HOME"]
    assert scenario.default_log_path(env, "darwin") == (
        tmp_path / "home" / "Library" / "Logs" / "com.termihub.app" / "termihub.log"
    )


def test_windows_log_stays_in_localappdata(tmp_path):
    env = scenario.scratch_env(tmp_path, {"LOCALAPPDATA": "C:/Users/r/AppData/Local"}, "win32")
    assert scenario.default_log_path(env, "win32") == Path(
        "C:/Users/r/AppData/Local/com.termihub.app/logs/termihub.log"
    )


def test_prepare_scratch_writes_empty_shell_rc_files(tmp_path):
    scenario.prepare_scratch(tmp_path, "linux")
    home = tmp_path / "home"
    for rc in (".bashrc", ".zshrc", ".profile"):
        assert (home / rc).read_text() == ""
    assert (home / ".local" / "share").is_dir()


def test_nonce_is_letters_only():
    nonce = scenario.new_nonce()
    assert nonce.startswith("thub") and nonce.isalpha() and len(nonce) == 16
    assert scenario.new_nonce() != nonce


@pytest.mark.parametrize(
    "raw",
    [
        b"thubabc\n",  # bash / zsh
        b"thubabc \r\n",  # cmd.exe keeps the space before >
        "thubabc\r\n".encode("utf-16"),  # Windows PowerShell 5.1 (BOM)
        b"\xef\xbb\xbfthubabc\r\n",  # PowerShell 7 with a BOM
        "thubabc\r\n".encode("utf-16-le"),  # UTF-16 without a BOM
    ],
)
def test_read_marker_decodes_every_shell(tmp_path, raw):
    marker = tmp_path / "marker.txt"
    marker.write_bytes(raw)
    assert scenario.read_marker(marker) == "thubabc"


def test_read_marker_absent(tmp_path):
    assert scenario.read_marker(tmp_path / "missing.txt") is None


def test_echo_command_quotes_the_marker_path(tmp_path):
    marker = tmp_path / "a dir" / "marker.txt"
    assert scenario.echo_command("thubx", marker) == f'echo thubx > "{marker}"'


def test_banner_pid_and_error_lines():
    log = "\n".join(
        [
            '2026-12-02 INFO termihub: termiHub starting version="0.1.0" pid=4242',
            "2026-12-02 INFO termihub: Loading connections and folders",
            "2026-12-02 WARN frontend: [csp] violation: script-src blocked https://x",
            "2026-12-02 ERROR frontend: [unhandled] unhandled promise rejection: boom",
            "2026-12-02 INFO frontend: [settings] settings view shown",
        ]
    )
    assert scenario.banner_pid(log) == 4242
    assert scenario.banner_pid("nothing") is None
    found = scenario.error_lines(log)
    assert len(found) == 2
    assert "[csp] violation:" in found[0] and "[unhandled] " in found[1]


def test_app_log_reads_only_what_follows_the_start_offset(tmp_path):
    path = tmp_path / "termihub.log"
    path.write_text("old run [csp] violation: x\n")
    log = scenario.AppLog(path)
    with path.open("a") as handle:
        handle.write("new run\n")
    assert log.text() == "new run\n"
    assert scenario.error_lines(log.text()) == []


def test_prepare_only_runs_without_launching(tmp_path):
    exe = tmp_path / "termihub"
    exe.write_text("#!/bin/sh\nexit 3\n")
    exe.chmod(0o755)
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--exe", str(exe), "--scratch", str(tmp_path / "s"),
         "--prepare-only"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "prepare only: nothing launched" in result.stdout
    assert (tmp_path / "s" / "home" / ".bashrc").exists()


def test_rejects_a_missing_exe(tmp_path):
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--exe", str(tmp_path / "nope"), "--scratch",
         str(tmp_path / "s")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 2
    assert "not an executable file" in result.stderr


def test_os_input_loads_without_the_harness_package():
    # The shipped-binary smoke has no bridge: os_input must load on its own.
    os_input = scenario.load_os_input()
    assert callable(os_input.for_pid)
    assert callable(os_input.unavailable_reason)


# ── The whole scenario against a stub app and a stub input backend ──────────

STUB_APP = """#!/bin/sh
log="$1"
mkdir -p "$(dirname "$log")"
trap 'echo "INFO termihub: termiHub exited cleanly" >> "$log"; exit 0' TERM
echo "INFO termihub: termiHub starting version=\\"0.0.0\\" pid=$$" >> "$log"
echo "INFO termihub: Loading connections and folders" >> "$log"
while :; do sleep 0.1; done
"""


class _Win:
    def __init__(self, handle=7, width=800, height=600):
        self.handle, self.x, self.y, self.width, self.height = handle, 0, 0, width, height


class _StubInput:
    """Plays the app's side: a typed echo writes the marker, the shortcut logs Settings."""

    def __init__(self, log: Path, extra_line: str) -> None:
        self.log = log
        self.extra_line = extra_line
        self.keys: list[str] = []
        self.typed: list[str] = []

    def allow_pid(self, pid):
        pass

    def windows(self):
        # The event-target window (0x0) and a small helper come first in z-order.
        return [_Win(1, 0, 0), _Win(), _Win(3, 120, 40)]

    def activate(self, window=None):
        pass

    def click(self, x, y):
        pass

    def key(self, combo):
        self.keys.append(combo)
        if combo.endswith("+,"):
            with self.log.open("a") as handle:
                handle.write("INFO frontend: [settings] settings view shown\n")
                if self.extra_line:
                    handle.write(self.extra_line + "\n")

    def type_text(self, text):
        self.typed.append(text)
        if text.startswith("echo "):
            nonce, marker = text.strip()[5:].split(" > ", 1)
            Path(marker.strip('"')).write_text(nonce + "\n")


class _StubModule:
    OsInputUnavailable = RuntimeError
    GlobalInjectionRefused = PermissionError

    def __init__(self, stub):
        self.stub = stub

    def for_pid(self, pid):
        return self.stub


def _run_stub(tmp_path, monkeypatch, extra_line="", close="x11"):
    import os
    import signal

    exe = tmp_path / "app.sh"
    exe.write_text(STUB_APP)
    exe.chmod(0o755)
    log = tmp_path / "termihub.log"
    log.write_text("earlier run [csp] violation: ignored\n")
    args = scenario.parse_args(
        ["--exe", str(exe), "--scratch", str(tmp_path / "s"), "--out", str(tmp_path / "out"),
         "--log", str(log), "--close", close]
    )
    monkeypatch.setattr(scenario.time, "sleep", lambda _seconds: None)
    run = scenario.Scenario(args, _StubModule(_StubInput(log, extra_line)))
    run.args.exe = str(exe)
    # The stub app takes the log path as its argument.
    real_popen = scenario.subprocess.Popen
    monkeypatch.setattr(
        scenario.subprocess, "Popen", lambda argv, **kw: real_popen([*argv, str(log)], **kw)
    )
    monkeypatch.setattr(
        scenario, "x11_delete_windows", lambda pid: (os.kill(pid, signal.SIGTERM), 1)[1]
    )
    closed: list[int] = []

    def post_close(hwnd):
        closed.append(hwnd)
        os.kill(run.pid, signal.SIGTERM)

    monkeypatch.setattr(scenario, "win_post_close", post_close)
    run.closed = closed
    scenario.prepare_scratch(tmp_path / "s")
    try:
        run.run()
    finally:
        run.stop()
    return run


@pytest.mark.skipif(sys.platform == "win32", reason="the stub app is a POSIX shell script")
def test_scenario_passes_on_a_well_behaved_app(tmp_path, monkeypatch):
    run = _run_stub(tmp_path, monkeypatch)
    stub = run.osi_mod.stub
    assert stub.keys == [scenario.shortcut("new-terminal"), scenario.shortcut("open-settings")]
    assert stub.typed[-1] == "exit\n"
    # The earlier run's CSP line is before the start offset and does not count.
    assert run.check_log() == []
    assert any("quit cleanly" in p for p in run.passed)
    assert (tmp_path / "out" / "app.log").exists()


@pytest.mark.skipif(sys.platform == "win32", reason="the stub app is a POSIX shell script")
def test_scenario_reports_an_unhandled_error_line(tmp_path, monkeypatch):
    line = "ERROR frontend: [unhandled] uncaught error: x is undefined"
    run = _run_stub(tmp_path, monkeypatch, extra_line=line)
    assert run.check_log() == [line]


@pytest.mark.skipif(sys.platform == "win32", reason="the stub app is a POSIX shell script")
def test_windows_close_reaches_only_the_main_window(tmp_path, monkeypatch):
    # WM_CLOSE to every visible window of the PID also destroyed the windowing
    # library's 0x0 event-target window; the app then could not finish its own
    # close and never exited (#6337). A user closes the main window only.
    run = _run_stub(tmp_path, monkeypatch, close="wm-close")
    assert run.closed == [7]
    assert any("quit cleanly" in p for p in run.passed)


def test_main_window_is_the_largest_window_with_an_area():
    target_window = _Win(1, 0, 0)
    helper = _Win(3, 120, 40)
    main = _Win(7, 1280, 800)
    assert scenario.main_window([target_window, helper, main]) is main
    assert scenario.main_window([target_window]) is None
    assert scenario.main_window([]) is None


class _FakeWindow:
    def __init__(self, name, children=(), broken=False):
        self.name = name
        self.children = list(children)
        self.broken = broken

    def query_tree(self):
        if self.broken:
            raise RuntimeError("BadWindow")
        return self


def test_walk_windows_reaches_clients_reparented_into_wm_frames():
    # With openbox running, the app's main window is a grandchild of the root:
    # a root-children-only search missed it and the close never arrived (#6303).
    main = _FakeWindow("main")
    helper = _FakeWindow("gtk-helper")
    frame = _FakeWindow("frame", [_FakeWindow("decor", [main])])
    root = _FakeWindow("root", [frame, helper, _FakeWindow("gone", broken=True)])
    names = [w.name for w in scenario.walk_windows(root)]
    assert names == ["frame", "decor", "main", "gtk-helper", "gone"]


def test_lifecycle_smoke_also_walks_the_whole_window_tree():
    # The lifecycle smoke carries its own copy of the X11 close: keep it on the
    # whole tree too, so starting a window manager there cannot break it (#6303).
    script = (REPO / "scripts" / "internal" / "release-smoke-app-lifecycle.sh").read_text()
    assert "for win in root.query_tree().children" not in script
    assert "def walk(" in script
