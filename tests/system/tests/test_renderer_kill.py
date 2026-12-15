"""Pure tests for finding the app's renderer by process tree (#6374).

Fake process snapshots only; nothing is read from or sent to a real process.
"""

from __future__ import annotations

import pytest

from termihub_harness.renderer_kill import (
    EXPECTED_KIND,
    MACOS_WEBCONTENT,
    Proc,
    descendants,
    find_renderer_pids,
)

APP = 1000
OTHER_APP = 2000  # e.g. the maintainer's installed termiHub


def _edge(pid, ppid, kind, extra=()):
    return Proc(pid, ppid, "msedgewebview2.exe", ("msedgewebview2.exe", f"--type={kind}", *extra))


def test_descendants_follow_parent_links_and_survive_cycles():
    procs = [
        Proc(APP, 1, "termihub"),
        Proc(1001, APP, "a"),
        Proc(1002, 1001, "b"),
        Proc(1003, 1002, "c"),
        Proc(3000, 1, "unrelated"),
        Proc(4000, 4001, "loop"),
        Proc(4001, 4000, "loop"),
    ]
    assert [p.pid for p in descendants(APP, procs)] == [1001, 1002, 1003]
    assert descendants(4000, procs)[0].pid == 4001


def test_windows_finds_only_the_apps_own_webview2_renderers():
    procs = [
        Proc(APP, 1, "termihub.exe"),
        Proc(
            1100, APP, "msedgewebview2.exe", ("msedgewebview2.exe", "--embedded-browser-webview=1")
        ),
        _edge(1101, 1100, "renderer"),
        _edge(1102, 1100, "gpu-process"),
        _edge(1103, 1100, "utility"),
        _edge(1104, 1100, "renderer", ("--extension-process",)),
        Proc(1105, 1100, "crashpad_handler.exe"),
        # The installed app's WebView2: same names, another tree.
        Proc(OTHER_APP, 1, "termihub.exe"),
        Proc(2100, OTHER_APP, "msedgewebview2.exe"),
        _edge(2101, 2100, "renderer"),
    ]
    assert find_renderer_pids("win32", APP, 0.0, procs) == [1101]
    assert find_renderer_pids("win32", OTHER_APP, 0.0, procs) == [2101]


@pytest.mark.parametrize("name", ["WebKitWebProcess", "WebKitWebProces"])
def test_linux_finds_the_apps_webkitgtk_web_process_also_inside_a_sandbox(name):
    procs = [
        Proc(APP, 1, "termihub"),
        Proc(1200, APP, "WebKitNetworkProcess", ("/usr/lib/webkit2gtk-4.1/WebKitNetworkProcess",)),
        Proc(1201, APP, "bwrap", ("bwrap", "--args", "40")),
        Proc(1202, 1201, name, ("/usr/lib/webkit2gtk-4.1/WebKitWebProcess", "7", "41")),
        Proc(1203, APP, "WebKitGPUProcess"),
        Proc(OTHER_APP, 1, "termihub"),
        Proc(2200, OTHER_APP, "WebKitWebProcess"),
    ]
    assert find_renderer_pids("linux", APP, 0.0, procs) == [1202]


def test_linux_matches_by_executable_when_the_name_differs():
    procs = [
        Proc(APP, 1, "termihub"),
        Proc(1202, APP, "WebProcess", ("/usr/libexec/webkit2gtk-4.1/WebKitWebProcess", "7")),
    ]
    assert find_renderer_pids("linux", APP, 0.0, procs) == [1202]


def test_macos_attributes_webcontent_by_responsible_process():
    # XPC services are launchd's children: the tree says nothing, the
    # responsible PID says who asked for them.
    responsible = {1300: APP, 1301: APP, 1302: OTHER_APP, 1303: APP}
    procs = [
        Proc(APP, 1, "termihub", created=100.0),
        Proc(1300, 1, MACOS_WEBCONTENT, created=101.0),
        Proc(1301, 1, "com.apple.WebKit.GPU", created=101.0),
        Proc(1302, 1, MACOS_WEBCONTENT, created=50.0),
        Proc(1303, 1, MACOS_WEBCONTENT, created=102.0),
    ]
    assert find_renderer_pids("darwin", APP, 100.0, procs, responsible.get) == [1300, 1303]


def test_macos_unbundled_debug_app_shares_its_parents_responsibility():
    terminal = 77
    responsible = {APP: terminal, 1300: terminal, 1302: terminal}
    procs = [
        Proc(APP, 1, "termihub", created=100.0),
        Proc(1300, 1, MACOS_WEBCONTENT, created=101.0),
        Proc(1302, 1, MACOS_WEBCONTENT, created=10.0),  # older: someone else's
    ]
    assert find_renderer_pids("darwin", APP, 100.0, procs, responsible.get) == [1300]


def test_macos_never_names_a_sibling_test_apps_renderer():
    # Regression (nightly 2026-12-10): two xdist workers each ran a debug app
    # under the runner's responsibility, both started before either page
    # loaded. The shared-responsibility rule named the other worker's
    # WebContent too, so the renderer grade killed it and crashed an
    # unrelated serial test's app. With a rival app nothing is killed by
    # that rule.
    runner = 77
    sibling = 1007
    responsible = {APP: runner, sibling: runner, 1300: runner, 1301: runner}
    procs = [
        Proc(APP, 1, "termihub", created=100.0),
        Proc(sibling, 1, "termihub", created=100.1),
        Proc(1300, 1, MACOS_WEBCONTENT, created=101.0),  # APP's
        Proc(1301, 1, MACOS_WEBCONTENT, created=101.2),  # the sibling's
    ]
    assert find_renderer_pids("darwin", APP, 100.0, procs, responsible.get) == []
    assert find_renderer_pids("darwin", sibling, 100.1, procs, responsible.get) == []


def test_macos_keeps_directly_owned_renderers_beside_a_rival():
    runner = 77
    sibling = 1007
    responsible = {APP: runner, sibling: runner, 1300: APP, 1301: runner}
    procs = [
        Proc(APP, 1, "termihub", created=100.0),
        Proc(sibling, 1, "termihub", created=100.1),
        Proc(1300, 1, MACOS_WEBCONTENT, created=101.0),
        Proc(1301, 1, MACOS_WEBCONTENT, created=101.2),
    ]
    assert find_renderer_pids("darwin", APP, 100.0, procs, responsible.get) == [1300]


def test_macos_never_names_the_responsible_apps_own_renderer():
    # The maintainer runs the harness inside an installed termiHub: it is the
    # test app's responsible process and owns WebContent services of its own.
    responsible = {APP: OTHER_APP, OTHER_APP: OTHER_APP, 2300: OTHER_APP}
    procs = [
        Proc(OTHER_APP, 1, "termiHub", created=10.0),
        Proc(APP, OTHER_APP, "termihub", created=100.0),
        Proc(2300, 1, MACOS_WEBCONTENT, created=101.0),  # the installed app's new window
    ]
    assert find_renderer_pids("darwin", APP, 100.0, procs, responsible.get) == []


def test_macos_an_app_missing_from_the_snapshot_gets_no_shared_renderer():
    responsible = {APP: 77, 1300: 77}
    procs = [Proc(1300, 1, MACOS_WEBCONTENT, created=101.0)]
    assert find_renderer_pids("darwin", APP, 100.0, procs, responsible.get) == []


def test_the_app_itself_is_never_a_renderer():
    procs = [Proc(APP, 1, "msedgewebview2.exe", ("x", "--type=renderer"))]
    assert find_renderer_pids("win32", APP, 0.0, procs) == []


def test_an_unknown_platform_is_refused():
    with pytest.raises(ValueError):
        find_renderer_pids("sunos5", APP, 0.0, [])


def test_every_platform_names_the_kind_its_app_logs():
    import re
    from pathlib import Path

    source = (
        Path(__file__).resolve().parents[3] / "app/src-tauri/src/window/web_content.rs"
    ).read_text(encoding="utf-8")
    for platform, kind in EXPECTED_KIND.items():
        assert re.search(rf'"{re.escape(kind)}"', source), (platform, kind)
