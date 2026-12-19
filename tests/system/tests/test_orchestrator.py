"""Unit tests for the orchestrator's built-app discovery (no app launch).

Covers the release/debug/override resolution added so the fast local loop can run
against a `pnpm tauri build --debug` artifact instead of only a release build.
These are machinery tests (no `integration` marker) — they monkeypatch the repo
root and platform, so they need no build and run anywhere.
"""

from __future__ import annotations

import io
import sys
import threading
from pathlib import Path

import pytest

from termihub_harness import orchestrator


@pytest.fixture
def fake_repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Point the orchestrator at an empty temp 'repo' and a Linux layout."""
    monkeypatch.setattr(orchestrator, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Linux")
    monkeypatch.delenv("TERMIHUB_TEST_APP_BINARY", raising=False)
    return tmp_path


def _make_binary(repo: Path, profile: str) -> Path:
    """Create a stub app binary under ``target/<profile>`` for the Linux layout."""
    path = repo / "target" / profile / "termihub"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\n")
    return path


def test_prefers_release_over_debug(fake_repo: Path):
    release = _make_binary(fake_repo, "release")
    _make_binary(fake_repo, "debug")
    assert orchestrator.app_binary_path() == release


def test_falls_back_to_debug_build(fake_repo: Path):
    debug = _make_binary(fake_repo, "debug")
    assert orchestrator.app_binary_path() == debug


def test_env_override_wins(fake_repo: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _make_binary(fake_repo, "release")  # would otherwise be chosen
    override = tmp_path / "custom-termihub"
    override.write_text("#!/bin/sh\n")
    monkeypatch.setenv("TERMIHUB_TEST_APP_BINARY", str(override))
    assert orchestrator.app_binary_path() == override


def test_env_override_missing_file_raises(fake_repo: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("TERMIHUB_TEST_APP_BINARY", "/no/such/binary")
    with pytest.raises(FileNotFoundError, match="TERMIHUB_TEST_APP_BINARY"):
        orchestrator.app_binary_path()


def test_launch_path_resolves_a_symlinked_target(fake_repo: Path, tmp_path: Path):
    # The relaunch after a backup restore refuses a binary path through a
    # symlink on macOS (#5654), so a target/ linked to a build volume must be
    # launched by its real path.
    volume = tmp_path / "build-volume"
    real = volume / "debug" / "termihub"
    real.parent.mkdir(parents=True)
    real.write_text("#!/bin/sh\n")
    try:
        (fake_repo / "target").symlink_to(volume, target_is_directory=True)
    except OSError as err:  # Windows without the symlink privilege
        pytest.skip(f"cannot create a symlink here: {err}")
    assert orchestrator.app_binary_path() == fake_repo / "target/debug/termihub"
    launch = orchestrator.app_launch_path()
    assert launch == real.resolve()
    assert not any(p.is_symlink() for p in [launch, *launch.parents])


def test_no_build_raises_with_both_paths(fake_repo: Path):
    with pytest.raises(FileNotFoundError) as exc:
        orchestrator.app_binary_path()
    # The error names both the release and debug locations it looked in.
    # Path objects render with OS-native separators (backslashes on Windows),
    # so normalize before the substring check to stay separator-agnostic.
    message = str(exc.value).replace("\\", "/")
    assert "target/release" in message
    assert "target/debug" in message


def test_candidates_are_release_then_debug(fake_repo: Path):
    release, debug = orchestrator.app_binary_candidates()
    assert release == fake_repo / "target/release/termihub"
    assert debug == fake_repo / "target/debug/termihub"


# ── WebView2 child reaping on Windows teardown (issue #1022) ──────────────────


class _FakeStdout:
    """A stdout stand-in the pump thread can iterate (empty) and close."""

    def __iter__(self):
        return iter(())

    def close(self):
        pass


class _FakePopen:
    """A subprocess.Popen stand-in that never really launches anything."""

    def __init__(self):
        self.pid = 4321
        self.stdout = _FakeStdout()

    def poll(self):
        return None


class _FakeProc:
    """A psutil.Process stand-in recording terminate()/kill() calls.

    ``cmdline()`` is a method (not cached in ``.info``) to mirror the reaper's
    lazy fetch — it only reads the command line for name-matched processes.
    """

    def __init__(self, name, cmdline, *, survives=False):
        self.info = {"name": name}
        self._cmdline = cmdline
        self.survives = survives
        self.terminated = False
        self.killed = False
        self.cmdline_read = False

    def cmdline(self):
        self.cmdline_read = True
        return self._cmdline

    def terminate(self):
        self.terminated = True

    def kill(self):
        self.killed = True


def test_is_webview2_matches_pinned_data_dir():
    data_dir = Path(r"C:\Temp\inst-1\webview2-user-data")
    assert orchestrator._is_webview2_for_data_dir(
        "msedgewebview2.exe",
        ["msedgewebview2.exe", f"--user-data-dir={data_dir}", "--type=renderer"],
        data_dir,
    )


def test_is_webview2_rejects_other_process_names():
    data_dir = Path(r"C:\Temp\inst-1\webview2-user-data")
    # The app process itself references the folder via env but must not be reaped.
    assert not orchestrator._is_webview2_for_data_dir(
        "termihub.exe", ["termihub.exe", str(data_dir)], data_dir
    )


def test_is_webview2_rejects_other_instances_data_dir():
    mine = Path(r"C:\Temp\inst-1\webview2-user-data")
    theirs = Path(r"C:\Temp\inst-2\webview2-user-data")
    assert not orchestrator._is_webview2_for_data_dir(
        "msedgewebview2.exe",
        ["msedgewebview2.exe", f"--user-data-dir={theirs}"],
        mine,
    )


def test_is_webview2_normalises_case_and_separators():
    # WebView2 may report the path with different casing / mixed separators.
    data_dir = Path(r"C:\Temp\inst-1\webview2-user-data")
    assert orchestrator._is_webview2_for_data_dir(
        "MsEdgeWebView2.exe",
        ["--user-data-dir=c:/temp/inst-1/webview2-user-data"],
        data_dir,
    )


def test_terminate_webview2_children_noop_off_windows(monkeypatch):
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Linux")

    def _fail(*_a, **_k):
        raise AssertionError("process_iter must not run off Windows")

    monkeypatch.setattr(orchestrator.psutil, "process_iter", _fail)
    # Must return without touching psutil at all.
    orchestrator._terminate_webview2_children(Path("/whatever"))


def test_terminate_webview2_children_reaps_only_matching(monkeypatch):
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Windows")
    data_dir = Path(r"C:\Temp\inst-1\webview2-user-data")

    match = _FakeProc(
        "msedgewebview2.exe", ["--user-data-dir=" + str(data_dir), "--type=gpu-process"]
    )
    stubborn = _FakeProc(
        "msedgewebview2.exe",
        ["--user-data-dir=" + str(data_dir), "--type=renderer"],
        survives=True,
    )
    other_instance = _FakeProc(
        "msedgewebview2.exe", [r"--user-data-dir=C:\Temp\inst-2\webview2-user-data"]
    )
    app_proc = _FakeProc("termihub.exe", ["termihub.exe", str(data_dir)])
    procs = [match, stubborn, other_instance, app_proc]

    monkeypatch.setattr(orchestrator.psutil, "process_iter", lambda _attrs: procs)
    monkeypatch.setattr(
        orchestrator.psutil,
        "wait_procs",
        lambda victims, timeout: ([], [p for p in victims if p.survives]),
    )

    orchestrator._terminate_webview2_children(data_dir)

    assert match.terminated and not match.killed
    assert stubborn.terminated and stubborn.killed  # escalated after surviving
    assert not other_instance.terminated  # different instance — left alone
    assert not app_proc.terminated  # not a WebView2 host — left alone
    # Name pre-filter must skip the costly cmdline read for non-WebView2 procs.
    assert not app_proc.cmdline_read


def _make_app(monkeypatch, tmp_path, system):
    """Build an AppInstance with launch fully stubbed, on the given platform."""
    monkeypatch.setattr(orchestrator, "app_binary_path", lambda: tmp_path / "app.exe")
    monkeypatch.setattr(orchestrator.platform, "system", lambda: system)
    monkeypatch.setattr(orchestrator, "_terminate_webview2_children", lambda *_a, **_k: None)
    # Never touch a real PID for the fake process on stop().
    monkeypatch.setattr(orchestrator, "_terminate_tree", lambda *_a, **_k: None)
    captured = {}

    def _fake_popen(argv, *, env, **_kwargs):
        captured["argv"] = list(argv)
        captured["env"] = env
        return _FakePopen()

    monkeypatch.setattr(orchestrator.subprocess, "Popen", _fake_popen)
    instance = orchestrator.AppInstance(config_dir=tmp_path)
    return instance, captured


def test_start_pins_webview2_folder_on_windows(tmp_path, monkeypatch):
    instance, captured = _make_app(monkeypatch, tmp_path, "Windows")
    instance.start(9999)
    try:
        assert captured["env"]["WEBVIEW2_USER_DATA_FOLDER"] == str(
            instance._webview2_data_dir
        )
        assert instance._webview2_data_dir == tmp_path / "webview2-user-data"
    finally:
        instance.stop()


def test_start_omits_webview2_folder_off_windows(tmp_path, monkeypatch):
    instance, captured = _make_app(monkeypatch, tmp_path, "Linux")
    instance.start(9999)
    try:
        assert "WEBVIEW2_USER_DATA_FOLDER" not in captured["env"]
    finally:
        instance.stop()


def test_start_isolates_the_log_dir_inside_the_config_dir(tmp_path, monkeypatch):
    # The app's log, transcripts and crash reports stay in this instance (#4009),
    # so a test can seed `crash-reports/` and never touches the real log dir.
    instance, captured = _make_app(monkeypatch, tmp_path, "Linux")
    instance.start(9999)
    try:
        assert instance.log_dir == tmp_path / "logs"
        assert captured["env"]["TERMIHUB_LOG_DIR"] == str(tmp_path / "logs")
        assert instance.cli_env()["TERMIHUB_LOG_DIR"] == str(tmp_path / "logs")
    finally:
        instance.stop()


def test_start_passes_extra_args_after_the_binary(tmp_path, monkeypatch):
    instance, captured = _make_app(monkeypatch, tmp_path, "Linux")
    instance.start(9999, ["--workspace", "Dev"])
    try:
        assert captured["argv"] == [str(tmp_path / "app.exe"), "--workspace", "Dev"]
    finally:
        instance.stop()


def test_restart_args_apply_to_that_relaunch_only(tmp_path, monkeypatch):
    # A CLI launch (e.g. `--workspace`, #3778) must not stick to later restarts.
    instance, captured = _make_app(monkeypatch, tmp_path, "Linux")
    instance.start(9999)
    try:
        assert captured["argv"] == [str(tmp_path / "app.exe")]
        instance.restart(args=["--workspace", "Dev"])
        assert captured["argv"][1:] == ["--workspace", "Dev"]
        instance.restart()
        assert captured["argv"] == [str(tmp_path / "app.exe")]
    finally:
        instance.stop()


class _LinesStdout:
    """A stdout stand-in that yields the given lines then EOFs."""

    def __init__(self, lines):
        self._lines = lines

    def __iter__(self):
        return iter(self._lines)

    def close(self):
        pass


class _LinesPopen:
    """A Popen stand-in whose stdout replays ``lines``."""

    def __init__(self, lines):
        self.pid = 4322
        self.stdout = _LinesStdout(lines)

    def poll(self):
        return None


def _pump_instance(monkeypatch, tmp_path, *, echo_logs, lines):
    monkeypatch.setattr(orchestrator, "app_binary_path", lambda: tmp_path / "app.exe")
    inst = orchestrator.AppInstance(config_dir=tmp_path, echo_logs=echo_logs)
    inst._process = _LinesPopen(lines)
    inst._log_file = io.StringIO()
    return inst


def test_pump_echoes_to_console_when_enabled(tmp_path, monkeypatch, capsys):
    inst = _pump_instance(
        monkeypatch, tmp_path, echo_logs=True, lines=["boot A\n", "boot B\n"]
    )
    inst._pump_output()
    out = capsys.readouterr().out
    assert "boot A" in out and "boot B" in out
    assert "boot A" in inst._log_file.getvalue()  # and still captured


def test_pump_is_silent_on_console_when_disabled_but_still_logs(
    tmp_path, monkeypatch, capsys
):
    # Guided-manual runs disable the echo so prompts stay readable; the log file
    # must still receive everything (#957).
    inst = _pump_instance(monkeypatch, tmp_path, echo_logs=False, lines=["boot A\n"])
    inst._pump_output()
    assert capsys.readouterr().out == ""
    assert "boot A" in inst._log_file.getvalue()


# ─── Test-bridge build guard (#3664) ────────────────────────────────────────


def test_bridge_marker_matches_rust_constant():
    """The Python marker must equal the Rust one the app build embeds."""
    source = (
        Path(orchestrator.__file__).resolve().parents[3]
        / "app/src-tauri/src/utils/test_bridge.rs"
    ).read_text(encoding="utf-8")
    needle = 'pub const TEST_BRIDGE_BUILD_MARKER: &str = "'
    start = source.index(needle) + len(needle)
    rust_marker = source[start : source.index('"', start)]
    assert rust_marker.encode() == orchestrator.TEST_BRIDGE_BUILD_MARKER


def _binary_with(tmp_path: Path, content: bytes) -> Path:
    path = tmp_path / "termihub"
    path.write_bytes(content)
    return path


def test_binary_with_marker_passes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(orchestrator, "_bridge_build_checked", {})
    path = _binary_with(
        tmp_path, b"\x7fELF...." + orchestrator.TEST_BRIDGE_BUILD_MARKER + b"...."
    )
    assert orchestrator.binary_has_test_bridge(path)
    orchestrator.require_test_bridge_build(path)


def test_bridgeless_binary_fails_loudly_not_skips(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """A bridgeless build must raise, and not as FileNotFoundError (= a skip)."""
    monkeypatch.setattr(orchestrator, "_bridge_build_checked", {})
    path = _binary_with(tmp_path, b"\x7fELF no bridge compiled in")
    assert not orchestrator.binary_has_test_bridge(path)
    with pytest.raises(orchestrator.MissingTestBridgeError, match="test-bridge") as exc:
        orchestrator.require_test_bridge_build(path)
    assert not isinstance(exc.value, FileNotFoundError)
    assert "build-system-test-app.sh" in str(exc.value)


def test_empty_binary_has_no_marker(tmp_path: Path):
    assert not orchestrator.binary_has_test_bridge(_binary_with(tmp_path, b""))


#: A stand-in AppImage: ``--appimage-extract`` unpacks ``usr/bin`` like the
#: AppImage runtime does, holding a binary with (or without) the marker.
_FAKE_APPIMAGE = """#!/bin/sh
[ "$1" = "--appimage-extract" ] || exit 1
mkdir -p squashfs-root/usr/bin
printf '%s' "{payload}" > squashfs-root/usr/bin/termihub
"""


@pytest.mark.skipif(sys.platform == "win32", reason="an AppImage runs on Linux (POSIX sh here)")
@pytest.mark.parametrize("payload, expected", [("bridge", True), ("plain", False)])
def test_appimage_is_scanned_inside_its_squashfs(tmp_path: Path, payload, expected):
    """The marker sits in the compressed squashfs, not in the AppImage bytes (#6275)."""
    content = orchestrator.TEST_BRIDGE_BUILD_MARKER.decode() if payload == "bridge" else "no"
    appimage = tmp_path / "termiHub.AppImage"
    appimage.write_text(_FAKE_APPIMAGE.format(payload=content))
    appimage.chmod(0o755)
    assert orchestrator.binary_has_test_bridge(appimage) is expected


def test_an_appimage_that_cannot_run_has_no_marker(tmp_path: Path):
    appimage = tmp_path / "broken.AppImage"
    appimage.write_bytes(orchestrator.TEST_BRIDGE_BUILD_MARKER)  # not executable
    assert not orchestrator.binary_has_test_bridge(appimage)


def test_bridge_check_is_cached_per_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(orchestrator, "_bridge_build_checked", {})
    calls: list[Path] = []

    def _fake_scan(path: Path) -> bool:
        calls.append(path)
        return True

    monkeypatch.setattr(orchestrator, "binary_has_test_bridge", _fake_scan)
    path = _binary_with(tmp_path, b"x")
    orchestrator.require_test_bridge_build(path)
    orchestrator.require_test_bridge_build(path)
    assert len(calls) == 1


# ── WebView2 data-folder release (#4017, #6353) ─────────────────────────────
class _DyingProc:
    """A WebView2 host that is still listed for ``passes`` scans after its kill."""

    def __init__(self, cmdline, passes):
        self.pid = 777
        self.info = {"name": "msedgewebview2.exe"}
        self._cmdline = cmdline
        self.passes = passes
        self.kills = 0

    def cmdline(self):
        return self._cmdline

    def kill(self):
        self.kills += 1


def _scan_listing(monkeypatch, proc):
    """process_iter lists ``proc`` until it has been scanned ``proc.passes`` times."""

    def process_iter(_attrs):
        if proc.passes <= 0:
            return []
        proc.passes -= 1
        return [proc]

    monkeypatch.setattr(orchestrator.psutil, "process_iter", process_iter)


def _hold_lock(folder):
    lock = folder / orchestrator.WEBVIEW2_LOCKFILE
    lock.parent.mkdir(parents=True)
    lock.write_text("")
    return lock


def test_webview2_release_wait_is_a_noop_off_windows(tmp_path, monkeypatch):
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Linux")
    _hold_lock(tmp_path)
    assert orchestrator._wait_webview2_released(tmp_path, timeout=0.01) == (True, 0.0, "")


def test_webview2_release_wait_returns_once_the_lockfile_is_gone(tmp_path, monkeypatch):
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Windows")
    monkeypatch.setattr(orchestrator.psutil, "process_iter", lambda _attrs: [])
    lock = _hold_lock(tmp_path)
    # The dying browser releases the folder a moment after the reap.
    threading.Timer(0.2, lock.unlink).start()
    released, _waited, held = orchestrator._wait_webview2_released(tmp_path, timeout=5.0)
    assert released and held == ""
    assert not lock.exists()


def test_webview2_release_waits_for_a_host_that_outlives_the_lockfile(tmp_path, monkeypatch):
    """No lockfile is not enough: a killed instance's host still holds the folder.

    Nightly 50476990206: the relaunch hit 0x800700AA while the old instance's
    WebView2 still had its bridge sockets open (#6353).
    """
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Windows")
    host = _DyingProc([f"--user-data-dir={tmp_path}", "--type=utility"], passes=3)
    _scan_listing(monkeypatch, host)
    released, _waited, held = orchestrator._wait_webview2_released(tmp_path, timeout=5.0)
    assert released and held == ""
    assert host.passes == 0  # the wait lasted until the host was gone
    assert host.kills >= 1  # and killed the survivor again meanwhile


def test_webview2_release_ignores_another_instances_host(tmp_path, monkeypatch):
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Windows")
    other = _DyingProc([r"--user-data-dir=C:\Temp\inst-2\webview2-user-data"], passes=100)
    _scan_listing(monkeypatch, other)
    assert orchestrator._wait_webview2_released(tmp_path, timeout=5.0)[0] is True
    assert other.kills == 0


def test_webview2_release_wait_gives_up_and_names_what_held_it(tmp_path, monkeypatch):
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Windows")
    host = _DyingProc([f"--user-data-dir={tmp_path}", "--type=renderer"], passes=10_000)
    _scan_listing(monkeypatch, host)
    lock = _hold_lock(tmp_path)
    released, _waited, held = orchestrator._wait_webview2_released(tmp_path, timeout=0.2)
    assert released is False
    assert "pid 777 (renderer)" in held and str(lock) in held


def test_webview2_release_wait_passes_a_folder_never_used(tmp_path, monkeypatch):
    monkeypatch.setattr(orchestrator.platform, "system", lambda: "Windows")
    monkeypatch.setattr(orchestrator.psutil, "process_iter", lambda _attrs: [])
    assert orchestrator._wait_webview2_released(tmp_path, timeout=0.01)[0] is True


def test_stop_notes_a_held_webview2_folder_in_the_app_log(tmp_path, monkeypatch):
    instance, _captured = _make_app(monkeypatch, tmp_path, "Windows")
    monkeypatch.setattr(
        orchestrator,
        "_wait_webview2_released",
        lambda _folder: (False, 30.0, "pid 9 (utility)"),
    )
    instance.start(9999)
    instance.stop()
    log = instance.read_log()
    assert "[harness] WebView2 folder still held 30.0s after the kill: pid 9 (utility)" in log


def test_unset_env_keeps_a_variable_out_of_the_app_and_cli(tmp_path, monkeypatch):
    """A suite can stop the app inheriting e.g. ``SSH_AUTH_SOCK`` (#4339)."""
    binary = tmp_path / "termihub"
    binary.write_text("")
    monkeypatch.setattr(orchestrator, "app_binary_path", lambda: binary)
    monkeypatch.setenv("SSH_AUTH_SOCK", "/tmp/agent.sock")
    plain = orchestrator.AppInstance(config_dir=tmp_path / "plain")
    assert plain.launch_env()["SSH_AUTH_SOCK"] == "/tmp/agent.sock"
    isolated = orchestrator.AppInstance(config_dir=tmp_path / "cfg", unset_env=("SSH_AUTH_SOCK",))
    assert "SSH_AUTH_SOCK" not in isolated.launch_env()
    assert "SSH_AUTH_SOCK" not in isolated.cli_env()
