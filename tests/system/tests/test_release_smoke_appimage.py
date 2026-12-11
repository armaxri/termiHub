"""The release smoke's AppImage host-environment check (#7348) — normal lane.

Pure helpers of scripts/internal/release-smoke-appimage.py, plus the whole
scenario against a stub app and a stub input backend: no AppImage, no display,
no input is injected.
"""

from __future__ import annotations

import importlib.util
import os
import signal
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "scripts" / "internal" / "release-smoke-appimage.py"


def _load():
    spec = importlib.util.spec_from_file_location("release_smoke_appimage", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


appimage = _load()
scenario = appimage.scenario

APPDIR = "/tmp/appimage_extracted_0123abcd"
HOST = {"PATH": "/usr/local/bin:/usr/bin", "HOME": "/home/me", "LD_LIBRARY_PATH": "/opt/host/lib"}


def test_parse_env0_reads_names_values_and_multiline_values():
    raw = b"A=1\0B=two\nlines\0EMPTY=\0=nameless\0noequals\0"
    assert appimage.parse_env0(raw) == {"A": "1", "B": "two\nlines", "EMPTY": ""}


def test_a_clean_shell_has_no_leak():
    shell = {**HOST, "TERM": "xterm-256color", "PWD": "/home/me"}
    assert appimage.image_leaks(shell, HOST, APPDIR) == []


@pytest.mark.parametrize(
    "name",
    ["PYTHONHOME", "PYTHONPATH", "GIO_MODULE_DIR", "APPDIR", "ARGV0", "APPIMAGE", "GTK_THEME",
     "GTK_PATH"],
)
def test_a_variable_of_the_image_is_a_leak_whatever_its_value(name):
    leaks = appimage.image_leaks({**HOST, name: "Adwaita"}, HOST, APPDIR)
    assert len(leaks) == 1 and leaks[0].startswith(f"{name} is set by the image")


def test_a_value_naming_the_image_or_a_mount_is_a_leak():
    shell = {
        **HOST,
        "PATH": f"{APPDIR}/usr/bin:/usr/bin",
        "XDG_DATA_DIRS": "/tmp/.mount_termiHabc123/usr/share:/usr/share",
    }
    leaks = appimage.image_leaks(shell, HOST, APPDIR)
    assert [leak.split(" ", 1)[0] for leak in leaks] == ["PATH", "XDG_DATA_DIRS"]


def test_the_hosts_own_value_of_an_image_variable_is_no_leak():
    # The host started the app with LD_LIBRARY_PATH=/opt/host/lib: the shell
    # gets that value back. The image's own entry in front of it is a leak.
    assert appimage.image_leaks(dict(HOST), HOST, APPDIR) == []
    mixed = {**HOST, "LD_LIBRARY_PATH": f"{APPDIR}/usr/lib:/opt/host/lib"}
    assert len(appimage.image_leaks(mixed, HOST, APPDIR)) == 1
    changed = {**HOST, "LD_LIBRARY_PATH": "/somewhere/else"}
    assert len(appimage.image_leaks(changed, HOST, APPDIR)) == 1


def test_the_app_must_really_run_as_the_appimage(tmp_path):
    file = tmp_path / "termiHub.AppImage"
    file.write_text("")
    good = {"APPDIR": APPDIR, "APPIMAGE": str(file), "LD_LIBRARY_PATH": f"{APPDIR}/usr/lib"}
    assert appimage.not_an_appimage_start(good, file) is None
    assert "no APPDIR" in appimage.not_an_appimage_start({"APPIMAGE": str(file)}, file)
    other = {**good, "APPIMAGE": "/elsewhere/other.AppImage"}
    assert "not the file" in appimage.not_an_appimage_start(other, file)
    bare = {"APPDIR": APPDIR, "APPIMAGE": str(file)}
    assert "nothing a shell could inherit" in appimage.not_an_appimage_start(bare, file)


def test_usage_error_without_an_appimage(tmp_path):
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--scratch", str(tmp_path)],
        capture_output=True, text=True, check=False,
    )
    assert result.returncode == 2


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
    handle, x, y, width, height = 7, 0, 0, 800, 600


class _StubInput:
    """Plays the app's side: the typed probe runs in a "shell" with ``shell_env``."""

    def __init__(self, log: Path, shell_env: dict) -> None:
        self.log, self.shell_env, self.typed = log, shell_env, []

    def allow_pid(self, pid):
        pass

    def windows(self):
        return [_Win()]

    def activate(self, window=None):
        pass

    def click(self, x, y):
        pass

    def key(self, combo):
        if combo.endswith("+,"):
            with self.log.open("a") as handle:
                handle.write("INFO frontend: [settings] settings view shown\n")

    def type_text(self, text):
        self.typed.append(text)
        if text.startswith("echo "):
            nonce, marker = text.strip()[5:].split(" > ", 1)
            Path(marker.strip('"')).write_text(nonce + "\n")
        elif text.startswith("sh "):
            # The real probe script, run with the environment the shell "has".
            subprocess.run(["sh", text.strip()[3:].strip('"')], env=self.shell_env, check=True)


class _StubModule:
    OsInputUnavailable = RuntimeError
    GlobalInjectionRefused = PermissionError

    def __init__(self, stub):
        self.stub = stub

    def for_pid(self, pid):
        return self.stub


def _run(tmp_path, monkeypatch, shell_extra=None, app_env=None):
    exe = tmp_path / "termiHub.AppImage"
    exe.write_text(STUB_APP)
    exe.chmod(0o755)
    log = tmp_path / "termihub.log"
    args = appimage.parse_args(
        ["--appimage", str(exe), "--scratch", str(tmp_path / "s"), "--out", str(tmp_path / "out")]
    )
    args.log = str(log)
    monkeypatch.setattr(scenario.time, "sleep", lambda _seconds: None)
    shell_env = {"PATH": os.environ["PATH"], **(shell_extra or {})}
    run = appimage.AppImageScenario(args, _StubModule(_StubInput(log, shell_env)))
    real_popen = scenario.subprocess.Popen
    launched = {}

    def popen(argv, **kw):
        # subprocess.run (the stub shell's probe) comes through here too.
        if argv != [str(exe)]:
            return real_popen(argv, **kw)
        launched["env"] = kw["env"]
        return real_popen([*argv, str(log)], **kw)

    monkeypatch.setattr(scenario.subprocess, "Popen", popen)
    monkeypatch.setattr(
        scenario, "x11_delete_windows", lambda pid: (os.kill(pid, signal.SIGTERM), 1)[1]
    )
    if app_env is None:
        app_env = {"APPDIR": APPDIR, "APPIMAGE": str(exe), "PYTHONHOME": f"{APPDIR}/usr/"}
    monkeypatch.setattr(appimage, "read_app_env", lambda pid: app_env)
    scenario.prepare_scratch(tmp_path / "s")
    failure = ""
    try:
        run.run()
    except scenario.ScenarioFailure as exc:
        failure = str(exc)
    finally:
        run.stop()
    return run, failure, launched


pytestmark_posix = pytest.mark.skipif(
    sys.platform == "win32", reason="the stub app is a POSIX shell script"
)


@pytestmark_posix
def test_passes_when_the_shell_has_the_hosts_environment(tmp_path, monkeypatch):
    run, failure, launched = _run(tmp_path, monkeypatch)
    assert failure == ""
    # The runtime is told to extract and run, and to keep the folder.
    assert launched["env"]["APPIMAGE_EXTRACT_AND_RUN"] == "1"
    assert launched["env"]["NO_CLEANUP"] == "1"
    assert any("nothing of the image" in p for p in run.passed)
    assert any("python3 starts" in p for p in run.passed)
    assert any("quit cleanly" in p for p in run.passed)
    assert "PATH=" in (tmp_path / "out" / "shell-env.txt").read_text()


@pytestmark_posix
def test_fails_when_the_shell_inherits_the_image(tmp_path, monkeypatch):
    _run_, failure, _ = _run(
        tmp_path, monkeypatch, shell_extra={"GTK_PATH": f"{APPDIR}/usr/lib/gtk-3.0", "ARGV0": "x"}
    )
    assert "inherited the AppImage's environment" in failure
    assert "GTK_PATH names the image" in failure and "ARGV0 is set by the image" in failure


@pytestmark_posix
def test_fails_when_python_cannot_start_in_the_shell(tmp_path, monkeypatch):
    fake = tmp_path / "fakebin"
    fake.mkdir()
    (fake / "python3").write_text("#!/bin/sh\necho 'No module named encodings' >&2\nexit 1\n")
    (fake / "python3").chmod(0o755)
    _run_, failure, _ = _run(
        tmp_path, monkeypatch, shell_extra={"PATH": f"{fake}:{os.environ['PATH']}"}
    )
    assert "python3 -c 1 exited 1" in failure and "encodings" in failure


@pytestmark_posix
def test_fails_when_the_start_was_not_an_appimage_start(tmp_path, monkeypatch):
    _run_, failure, _ = _run(tmp_path, monkeypatch, app_env={"PATH": "/usr/bin"})
    assert "did not start as an AppImage" in failure
