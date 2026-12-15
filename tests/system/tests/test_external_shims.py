"""Unit tests for the external-app PATH shims (#4932).

These run the generated launchers for real on the host platform — an ``sh``
script on macOS/Linux, a ``.cmd`` batch file on Windows — the same way the app
runs them in the integration lane, so a quoting or recorder bug fails here in
the normal lane, not only in the nightly run. No app, bridge or Docker.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from termihub_harness.external_shims import (
    FAKE_CODE_VERSION,
    AxWindow,
    ExplorerTitle,
    HandoffShims,
    Invocation,
    close_matching_new_windows,
    close_new_browser_windows,
    close_new_folder_windows,
    explorer_folder_titles,
    is_new_window_frame,
    long_path,
    new_titles_naming,
    new_window_owner_pids,
    parse_shell_windows,
    path_from_location_url,
    same_path,
    title_names_folder,
    window_frames,
    window_numbers,
    window_shows_url,
    write_launcher,
)


@pytest.fixture
def shims():
    recorder = HandoffShims(("code", "xdg-open"))
    try:
        yield recorder
    finally:
        recorder.close()


def _run_tool(shims: HandoffShims, tool: str, *args: str) -> subprocess.CompletedProcess:
    """Resolve ``tool`` through the shim ``PATH`` and run it like the app does."""
    env = {**os.environ, **shims.app_env()}
    if sys.platform == "win32":
        # The app runs `cmd /c code <path>` on Windows (app/src-tauri/src/utils/vscode.rs).
        argv = ["cmd", "/c", tool, *args]
    else:
        resolved = shutil.which(tool, path=env["PATH"])
        assert resolved is not None and same_path(str(Path(resolved).parent), str(shims.dir))
        argv = [resolved, *args]
    return subprocess.run(argv, env=env, capture_output=True, text=True, timeout=30)


def test_code_version_probe_reports_an_installed_vscode(shims):
    done = _run_tool(shims, "code", "--version")
    assert done.returncode == 0, done.stderr
    assert FAKE_CODE_VERSION in done.stdout
    [probe] = shims.invocations("code")
    assert probe.is_probe and shims.handoffs("code") == []


def test_handoff_records_the_exact_argv_including_spaces(shims, tmp_path):
    target = tmp_path / "folder with spaces" / "notes file.txt"
    target.parent.mkdir()
    target.write_text("x", encoding="utf-8")
    done = _run_tool(shims, "code", str(target))
    assert done.returncode == 0, done.stderr
    inv = shims.wait_for_handoff("code", lambda i: i.target is not None, timeout=5)
    assert inv.argv == (str(target),)
    assert same_path(inv.target, str(target))


def test_xdg_open_shim_records_the_folder(shims, tmp_path):
    done = _run_tool(shims, "xdg-open", str(tmp_path))
    assert done.returncode == 0, done.stderr
    assert [i.argv for i in shims.handoffs("xdg-open")] == [(str(tmp_path),)]
    assert shims.handoffs("code") == []


def test_code_wait_applies_the_configured_edit_before_exiting(shims, tmp_path):
    target = tmp_path / "remote-copy.txt"
    target.write_text("original\n", encoding="utf-8")
    shims.wait_edit = "edited-by-shim\n"
    done = _run_tool(shims, "code", "--wait", str(target))
    assert done.returncode == 0, done.stderr
    assert target.read_text(encoding="utf-8") == "original\nedited-by-shim\n"
    shims.wait_edit = None
    assert shims.wait_edit is None


def test_wait_for_handoff_times_out_with_what_was_recorded(shims, tmp_path):
    _run_tool(shims, "code", str(tmp_path))
    with pytest.raises(AssertionError, match="recorded:"):
        shims.wait_for_handoff("code", lambda i: False, timeout=0.3)


def test_app_env_prepends_only_the_shim_dir(shims):
    env = shims.app_env(base_path=os.pathsep.join(["/a", "/b"]))
    assert env == {"PATH": os.pathsep.join([str(shims.dir), "/a", "/b"])}


def test_close_removes_the_shim_dir():
    recorder = HandoffShims(("code",))
    recorder.close()
    assert not recorder.dir.exists()


@pytest.mark.parametrize("platform", ["win32", "linux", "darwin"])
def test_launcher_shape_per_platform(tmp_path, platform):
    path = write_launcher(
        tmp_path, "code", tmp_path / "rec.py", tmp_path / "log.jsonl", platform=platform
    )
    text = path.read_text(encoding="utf-8")
    if platform == "win32":
        assert path.name == "code.cmd" and "%*" in text
    else:
        assert path.name == "code" and text.startswith("#!/bin/sh\n") and '"$@"' in text
    assert "-I" in text


def test_invocation_target_and_probe():
    assert Invocation("code", ("--wait", "/x"), "/").target == "/x"
    assert Invocation("code", (), "/").target is None
    assert Invocation("code", ("--version",), "/").is_probe


# -- Explorer probe helpers (#5290) --------------------------------------------


def test_location_url_maps_to_a_windows_path():
    assert path_from_location_url("file:///C:/Users/a%20b/thub_x") == r"C:\Users\a b\thub_x"
    assert path_from_location_url("file://server/share/dir") == r"\\server\share\dir"
    assert path_from_location_url("::{20D04FE0-3AEA-1069-A2D8-08002B30309D}") is None
    assert path_from_location_url("") is None


def test_shell_windows_lines_yield_paths_and_url_paths():
    lines = [
        "C:\\Users\\runneradmin\tfile:///C:/Users/runneradmin\trunneradmin",
        "::{F874310E-B6B7-47DC-BC84-B9E6B38F5903}\t\tHome",
        "\tfile:///C:/Users/runneradmin/AppData/Local/Temp/thub_x\tthub_x",
    ]
    assert parse_shell_windows(lines) == [
        r"C:\Users\runneradmin",
        "::{F874310E-B6B7-47DC-BC84-B9E6B38F5903}",
        r"C:\Users\runneradmin\AppData\Local\Temp\thub_x",
    ]


@pytest.mark.parametrize(
    "title, expected",
    [
        ("thub_handoff_ab12", True),
        ("thub_handoff_ab12 - File Explorer", True),
        ("THUB_HANDOFF_AB12 - File Explorer", True),
        (r"C:\Users\runneradmin\AppData\Local\Temp\thub_handoff_ab12", True),
        (r"C:\Users\runneradmin\AppData\Local\Temp\thub_handoff_ab12 - File Explorer", True),
        ("runneradmin", False),
        ("runneradmin - File Explorer", False),
        ("Temp - File Explorer", False),
        ("thub_handoff_ab123", False),
        ("", False),
    ],
)
def test_title_names_folder_matches_how_explorer_titles_windows(title, expected):
    folder = r"C:\Users\runneradmin\AppData\Local\Temp\thub_handoff_ab12"
    assert title_names_folder(title, folder) is expected


def test_only_new_windows_and_tabs_count():
    folder = r"C:\Users\runneradmin\AppData\Local\Temp\thub_x\handoff-subfolder"
    stale_tab = ExplorerTitle(11, 10, "tab", "handoff-subfolder - File Explorer")
    home = ExplorerTitle(10, 10, "frame", "runneradmin - File Explorer")
    before = [home, stale_tab]
    new_tab = ExplorerTitle(12, 10, "tab", "handoff-subfolder - File Explorer")
    assert new_titles_naming(before, before, folder) == []
    assert new_titles_naming(before, [*before, new_tab], folder) == [new_tab]
    parent = ExplorerTitle(13, 10, "tab", "thub_x - File Explorer")
    assert new_titles_naming(before, [*before, parent], folder) == []


def test_long_path_and_title_probe_are_inert_off_windows():
    assert long_path(r"C:\Users\RUNNER~1\x", platform="linux") == r"C:\Users\RUNNER~1\x"
    assert long_path("", platform="win32") == ""
    assert explorer_folder_titles(platform="darwin") == []


def test_long_path_keeps_an_existing_folder(tmp_path):
    """On Windows ``GetLongPathNameW`` expands it; elsewhere it is unchanged."""
    target = tmp_path / "a long folder name"
    target.mkdir()
    assert same_path(long_path(str(target)), str(target))
    assert long_path(str(target)).endswith("a long folder name")


def _cg_window(number, pid, *, layer=0, width=400, height=300, name="", x=10, y=40):
    return {
        "kCGWindowNumber": number,
        "kCGWindowOwnerPID": pid,
        "kCGWindowLayer": layer,
        "kCGWindowBounds": {"X": x, "Y": y, "Width": width, "Height": height},
        "kCGWindowName": name,
    }


def test_only_new_app_windows_of_other_processes_are_close_candidates():
    """The Finder windows a hand-off opened are the new layer-0 windows of a
    process that is neither the test app nor the harness (nightly 48643369627)."""
    app_pid, harness_pid, finder_pid, other_pid = 100, 200, 344, 59946
    before = frozenset({1, 2})
    infos = [
        _cg_window(1, other_pid),  # was there before the click: someone else's
        _cg_window(2, finder_pid),  # an older window of the same app: not new
        _cg_window(3, app_pid),  # the test instance's own window
        _cg_window(4, harness_pid),  # a harness partner window
        _cg_window(5, 340, layer=25),  # menu-bar extra, not an app window
        _cg_window(6, 341, width=1, height=1),  # a 1x1 helper window
        _cg_window(7, finder_pid, name="thub_handoff_ab12"),
        _cg_window(8, finder_pid, name="handoff-subfolder"),
    ]
    assert new_window_owner_pids(before, infos, (app_pid, harness_pid)) == [finder_pid]
    assert new_window_owner_pids(frozenset({1, 2, 7, 8}), infos, (app_pid, harness_pid)) == []


def test_finder_window_titles_name_the_opened_folder():
    """Finder titles a folder window with the folder's name, as Explorer 10 does."""
    workspace = "/private/var/folders/xy/T/thub_handoff_ab12"
    assert title_names_folder("thub_handoff_ab12", workspace)
    assert title_names_folder("handoff-subfolder", f"{workspace}/handoff-subfolder")
    # The temp folder a window falls back to once the workspace is removed is
    # not one the test opened, so it is never closed by name.
    assert not title_names_folder("T", workspace)


def test_closing_folder_windows_is_inert_off_macos_or_without_a_snapshot():
    assert window_numbers(platform="linux") is None
    assert window_numbers(platform="win32") is None
    assert close_new_folder_windows(["/tmp/x"], frozenset(), platform="linux") == 0
    assert close_new_folder_windows(["/tmp/x"], None, platform="darwin") == 0
    assert close_new_folder_windows([], frozenset(), platform="darwin") == 0


# ── #7288: the browser window "Open in Browser" opened ───────────────────────

SERVED = "http://localhost:51234"


class _FakeText:
    def __init__(self, title="", document="", address=""):
        self.title = title
        self._texts = [title, document, address]

    def browser_texts(self):
        return list(self._texts)


class _FakeAx:
    """A browser's Accessibility windows; records which ones were closed."""

    def __init__(self):
        self.windows = {}
        self.closed = []

    def add(self, pid, name, frame, **text):
        def close():
            self.closed.append(name)
            return True

        self.windows.setdefault(pid, []).append(AxWindow(frame, _FakeText(**text), close))

    def __call__(self, pid):
        return self.windows.get(pid, [])


def _close_browser_pass(before, infos, ax, exclude=(100, 200)):
    return close_matching_new_windows(
        before,
        infos,
        lambda w: window_shows_url(w.browser_texts(), SERVED),
        exclude=exclude,
        app_windows=ax,
    )


def test_browser_window_shows_only_the_served_origin():
    assert window_shows_url(["Index of /", "http://localhost:51234/", ""], SERVED)
    assert window_shows_url(["", "", "localhost:51234/"], SERVED)  # Chrome's address field
    assert window_shows_url(["127.0.0.1:51234/ - Firefox"], SERVED)  # loopback spellings
    assert window_shows_url(["http://[::1]:51234/sub/"], SERVED)
    # Titles alone never match: the user may have any page titled like that.
    assert not window_shows_url(["Failed to open page", "", ""], SERVED)
    assert not window_shows_url(["Index of /", "", "localhost"], SERVED)
    # Another port, a longer port, another host: the user's own pages.
    assert not window_shows_url(["http://localhost:5123/"], SERVED)
    assert not window_shows_url(["http://localhost:512345/"], SERVED)
    assert not window_shows_url(["http://example.com:51234/"], SERVED)
    assert not window_shows_url(["https://localhost/"], SERVED)
    assert not window_shows_url(["http://localhost:51234/"], "not a url")


def test_a_frame_shared_with_an_old_window_is_never_new():
    a, b = (10, 40, 800, 600), (60, 90, 800, 600)
    assert is_new_window_frame(b, [b], [a])
    assert is_new_window_frame((61, 90, 800, 600), [b], [a])  # rounding slack
    assert not is_new_window_frame(a, [b], [a])
    assert not is_new_window_frame(a, [a], [a])  # a new window right on top of an old one
    assert not is_new_window_frame(None, [b], [])
    assert not is_new_window_frame(b, [], [])


def test_window_frames_split_a_process_into_new_and_old():
    before = frozenset({1, 2})
    infos = [
        _cg_window(1, 500, x=0),
        _cg_window(2, 500, layer=3, x=5),  # an old panel still counts as old
        _cg_window(3, 500, x=50),
        _cg_window(4, 500, layer=25, x=70),  # a new non-app window is not new
        _cg_window(5, 600, x=90),  # another process
    ]
    new, old = window_frames(before, infos, 500)
    assert new == [(50, 40, 400, 300)]
    assert old == [(0, 40, 400, 300), (5, 40, 400, 300)]


def test_the_users_own_browser_windows_are_never_closed():
    """The user runs the suite with their own browser open (#7288).

    Their window existed before the click, so it stays even when the hand-off
    opened the served page as a tab in it; their new window on another page
    stays too. Only the new window on the served origin is closed.
    """
    browser, app, harness = 59946, 100, 200
    users_old, users_new, ours = (0, 25, 1200, 800), (300, 300, 900, 700), (40, 60, 1000, 700)
    before = frozenset({10, 11})
    infos = [
        _cg_window(10, browser, x=0, y=25, width=1200, height=800),
        _cg_window(11, browser, x=0, y=25, width=1200, height=800, layer=0),
        _cg_window(20, browser, x=300, y=300, width=900, height=700),
        _cg_window(21, browser, x=40, y=60, width=1000, height=700),
        _cg_window(22, app),
    ]
    ax = _FakeAx()
    # The served page became the user's active tab: same URL, old window.
    ax.add(browser, "users-old", users_old, title="Index of /", document=SERVED + "/")
    ax.add(browser, "users-new", users_new, title="Mail", document="https://mail.example/")
    ax.add(browser, "ours", ours, title="Index of /", document=SERVED + "/")
    ax.add(app, "app", (10, 40, 400, 300), document=SERVED + "/")
    assert _close_browser_pass(before, infos, ax, exclude=(app, harness)) == 1
    assert ax.closed == ["ours"]


def test_nothing_is_closed_when_the_hand_off_opened_no_new_window():
    """A tab in an existing window, or a browser not reachable: nothing new."""
    browser = 59946
    before = frozenset({10})
    infos = [_cg_window(10, browser)]
    ax = _FakeAx()
    ax.add(browser, "users", (10, 40, 400, 300), title="x", document=SERVED + "/")
    assert _close_browser_pass(before, infos, ax) == 0
    assert ax.closed == []


def test_a_new_window_without_the_served_address_stays():
    """A Safari error page titled "Failed to open page" with no address shown
    cannot be told from the user's own, so it is left alone."""
    browser = 59946
    infos = [_cg_window(30, browser)]
    ax = _FakeAx()
    ax.add(browser, "error", (10, 40, 400, 300), title="Failed to open page")
    assert _close_browser_pass(frozenset(), infos, ax) == 0
    assert ax.closed == []


def test_closing_browser_windows_is_inert_off_macos_or_without_a_snapshot():
    assert close_new_browser_windows(SERVED, frozenset(), platform="linux") == 0
    assert close_new_browser_windows(SERVED, frozenset(), platform="win32") == 0
    assert close_new_browser_windows(SERVED, None, platform="darwin") == 0
    assert close_new_browser_windows("not a url", frozenset(), platform="darwin") == 0
