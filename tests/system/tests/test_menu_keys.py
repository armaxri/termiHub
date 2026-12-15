"""App-free unit tests for the macOS menu-key grade's helpers (#6953)."""

from __future__ import annotations

import os

import pytest

from termihub_harness.clipboard import pasteboard_change_count
from termihub_harness.menu_keys import (
    CANVAS_TEST_ID,
    CTRL_SCANCODE,
    EDIT_KEYS,
    FORWARDED,
    MENU_KEYS,
    MENU_TOOK_IT,
    NOT_FORWARDED,
    QUIT_KEY,
    WINDOW_KEYS,
    KeyResult,
    ctrl_chord_received,
    key_events,
    page_saw_command_key,
    pasteboard_changed,
    quit_target_refusal,
    remote_verdict,
    report,
    same_file,
    verdict,
)

C = MENU_KEYS["c"].scancode


def chord(code: int) -> list[str]:
    return [
        f"key 0x{CTRL_SCANCODE:02x} down",
        f"key 0x{code:02x} down",
        f"key 0x{code:02x} up",
        f"key 0x{CTRL_SCANCODE:02x} up",
    ]


# ── key table ────────────────────────────────────────────────────────────────
def test_key_table_covers_every_menu_key_once():
    graded = (*EDIT_KEYS, *WINDOW_KEYS, QUIT_KEY)
    assert sorted(graded) == sorted(MENU_KEYS)
    assert len(set(graded)) == len(graded)
    # The rdp-sidecar keymap's set-1 codes (crates/rdp-sidecar/src/keymap.rs).
    assert MENU_KEYS["a"].scancode == 0x1E
    assert MENU_KEYS["q"].scancode == 0x10
    assert len({k.scancode for k in MENU_KEYS.values()}) == len(MENU_KEYS)
    for key in MENU_KEYS.values():
        assert key.code == f"Key{key.key.upper()}"


def test_select_all_is_graded_before_copy():
    # A Select All the menu took makes a later local Copy visible.
    assert EDIT_KEYS.index("a") < EDIT_KEYS.index("c")


# ── remote witness ───────────────────────────────────────────────────────────
def test_key_events_parses_keys_and_skips_the_rest():
    lines = ["key 0x1d down", "button left up 1,2", "key zz down", "key 0x2e sideways", "key 0x2e up"]
    assert key_events(lines) == [(0x1D, True), (0x2E, False)]


def test_full_chord_is_received():
    assert ctrl_chord_received(chord(C), C)
    assert remote_verdict(chord(C), C) == "chord"


def test_chord_among_other_input():
    lines = ["button left down 5,5", "button left up 5,5", *chord(0x1E), *chord(C)]
    assert ctrl_chord_received(lines, C)


def test_key_after_ctrl_released_is_no_chord():
    lines = ["key 0x1d down", "key 0x1d up", "key 0x2e down", "key 0x2e up"]
    assert not ctrl_chord_received(lines, C)
    assert remote_verdict(lines, C) == "key only"


def test_ctrl_released_before_the_key_up_is_no_chord():
    lines = ["key 0x1d down", "key 0x2e down", "key 0x1d up", "key 0x2e up"]
    assert not ctrl_chord_received(lines, C)


def test_chord_needs_ctrl_released():
    assert not ctrl_chord_received(chord(C)[:3], C)


def test_ctrl_only_means_the_key_went_elsewhere():
    lines = ["key 0x1d down", "key 0x1d up"]
    assert remote_verdict(lines, C) == "ctrl only"


def test_nothing_received():
    assert remote_verdict([], C) == "nothing"
    assert remote_verdict(["button left down 1,1"], C) == "nothing"


def test_chord_of_another_key_does_not_count():
    assert not ctrl_chord_received(chord(0x2F), C)
    assert remote_verdict(chord(0x2F), C) == "ctrl only"


# ── page witness ─────────────────────────────────────────────────────────────
def keydown(**overrides):
    event = {
        "type": "keydown",
        "isTrusted": True,
        "code": "KeyC",
        "meta": True,
        "testId": CANVAS_TEST_ID,
    }
    event.update(overrides)
    return event


def test_page_saw_trusted_command_key_on_canvas():
    assert page_saw_command_key([keydown()], "KeyC")


@pytest.mark.parametrize(
    "override",
    [
        {"isTrusted": False},
        {"meta": False},
        {"testId": "terminal-renderer-1"},
        {"code": "KeyV"},
        {"type": "keyup"},
    ],
)
def test_page_witness_rejects_other_events(override):
    assert not page_saw_command_key([keydown(**override)], "KeyC")


def test_page_witness_ignores_events_without_test_id():
    event = keydown()
    del event["testId"]
    assert not page_saw_command_key([event], "KeyC")


# ── verdict + report ─────────────────────────────────────────────────────────
def test_verdicts():
    assert verdict(True, "chord") == FORWARDED
    assert verdict(False, "nothing") == MENU_TOOK_IT
    assert verdict(False, "ctrl only") == MENU_TOOK_IT
    assert verdict(True, "ctrl only") == NOT_FORWARDED
    assert verdict(True, "nothing") == NOT_FORWARDED


def test_key_result_ok_needs_forwarding_and_no_side_effects():
    key = MENU_KEYS["q"]
    assert KeyResult(key, FORWARDED, "chord").ok
    assert not KeyResult(key, FORWARDED, "chord", ("the quit dialog opened",)).ok
    assert not KeyResult(key, MENU_TOOK_IT, "ctrl only").ok


def test_report_lists_each_key():
    text = report(
        [
            KeyResult(MENU_KEYS["c"], FORWARDED, "chord"),
            KeyResult(MENU_KEYS["q"], MENU_TOOK_IT, "ctrl only", ("the app quit",)),
        ]
    )
    lines = text.splitlines()
    assert lines[0] == (
        "Cmd+C (Edit > Copy): forwarded; remote got chord; local side effects: none"
    )
    assert "Cmd+Q (termiHub > Quit termiHub): menu took it" in lines[1]
    assert lines[1].endswith("local side effects: the app quit")


# ── pasteboard ───────────────────────────────────────────────────────────────
class FakePasteboard:
    def __init__(self, count):
        self.count = count

    def changeCount(self):  # noqa: N802 — AppKit's spelling
        if isinstance(self.count, Exception):
            raise self.count
        return self.count


def test_pasteboard_change_count_reads_the_pasteboard_on_macos():
    assert pasteboard_change_count(system="Darwin", pasteboard=FakePasteboard(7)) == 7


def test_pasteboard_change_count_is_none_off_macos():
    assert pasteboard_change_count(system="Linux", pasteboard=FakePasteboard(7)) is None


def test_pasteboard_change_count_is_none_when_unreadable():
    broken = FakePasteboard(RuntimeError("no pasteboard"))
    assert pasteboard_change_count(system="Darwin", pasteboard=broken) is None


def test_pasteboard_changed():
    assert pasteboard_changed(3, 4)
    assert not pasteboard_changed(3, 3)
    assert not pasteboard_changed(None, 4)
    assert not pasteboard_changed(3, None)


# ── ⌘Q target guard ──────────────────────────────────────────────────────────
@pytest.fixture
def build(tmp_path):
    exe = tmp_path / "target" / "debug" / "termihub"
    exe.parent.mkdir(parents=True)
    exe.write_text("")
    return str(exe)


def guard(build, **overrides):
    kwargs = dict(
        pid=200,
        app_pid=200,
        exe=build,
        expected_exe=build,
        ancestors=[150, 100, 1],
        harness_pid=100,
        installed_dirs=("/Applications",),
    )
    kwargs.update(overrides)
    return quit_target_refusal(**kwargs)


def test_guard_allows_the_harness_launched_test_build(build):
    assert guard(build) is None


def test_guard_refuses_a_stopped_instance(build):
    assert "not running" in guard(build, app_pid=None)
    assert "not running" in guard(build, pid=None)


def test_guard_refuses_another_pid(build):
    assert "aims at pid 201" in guard(build, pid=201)


def test_guard_refuses_an_unknown_binary(build):
    assert "cannot tell" in guard(build, exe=None)
    assert "cannot tell" in guard(build, expected_exe=None)


def test_guard_refuses_an_installed_app(tmp_path):
    installed = tmp_path / "Applications" / "termiHub.app" / "Contents" / "MacOS" / "termiHub"
    installed.parent.mkdir(parents=True)
    installed.write_text("")
    refusal = guard(
        str(installed),
        installed_dirs=(str(tmp_path / "Applications"),),
    )
    assert refusal is not None and "installed app" in refusal


def test_guard_does_not_mistake_a_lookalike_folder(tmp_path, build):
    # "/Applications-dev" is not inside "/Applications".
    lookalike = tmp_path / "Applications-dev" / "termihub"
    lookalike.parent.mkdir()
    lookalike.write_text("")
    path = str(lookalike)
    assert guard(path, expected_exe=path, installed_dirs=(str(tmp_path / "Applications"),)) is None


def test_guard_refuses_a_different_binary(build, tmp_path):
    other = tmp_path / "other"
    other.write_text("")
    assert "not the test build" in guard(build, exe=str(other))


def test_guard_follows_symlinks(build, tmp_path):
    link = tmp_path / "link-to-build"
    os.symlink(build, link)
    assert guard(build, exe=str(link)) is None


def _case_insensitive(folder) -> bool:
    probe = folder / "CaseProbe"
    probe.write_text("")
    try:
        return (folder / "caseprobe").exists()
    finally:
        probe.unlink()


def test_guard_allows_the_same_file_by_a_different_case_path(tmp_path):
    # The nightly (#6953): psutil reports MacOS/termihub (the on-disk name),
    # the harness launched MacOS/termiHub. On a case-insensitive volume
    # (macOS' default) that is the same file, so it is the test build; on a
    # case-sensitive one "termiHub" is not that file, so the guard refuses.
    macos = tmp_path / "termiHub.app" / "Contents" / "MacOS"
    macos.mkdir(parents=True)
    (macos / "termihub").write_text("")
    refusal = guard(str(macos / "termihub"), expected_exe=str(macos / "termiHub"))
    if _case_insensitive(tmp_path):
        assert refusal is None
    else:
        assert refusal is not None and "not the test build" in refusal


def test_guard_refuses_a_different_case_name_that_is_another_file(tmp_path):
    # Two files whose names differ only in case can exist only on a
    # case-sensitive volume; there they must never be taken for each other.
    macos = tmp_path / "MacOS"
    macos.mkdir()
    (macos / "termihub").write_text("a")
    (macos / "termiHub").write_text("b")
    refusal = guard(str(macos / "termihub"), expected_exe=str(macos / "termiHub"))
    if len(list(macos.iterdir())) == 2:
        assert refusal is not None and "not the test build" in refusal
    else:  # case-insensitive: both names are the one file
        assert refusal is None


def test_guard_refuses_a_different_file_even_with_identical_content(build, tmp_path):
    copy = tmp_path / "copy" / "termihub"
    copy.parent.mkdir()
    copy.write_text("")
    assert "not the test build" in guard(build, exe=str(copy))


def test_guard_refuses_an_installed_app_spelled_in_another_case(tmp_path):
    installed = tmp_path / "Applications" / "termiHub.app" / "Contents" / "MacOS" / "termihub"
    installed.parent.mkdir(parents=True)
    installed.write_text("")
    # The guard is told "applications"; the binary resolves under "Applications".
    refusal = guard(str(installed), installed_dirs=(str(tmp_path / "applications"),))
    if _case_insensitive(tmp_path):
        assert refusal is not None and "installed app" in refusal
    else:  # a different folder on a case-sensitive volume
        assert refusal is None


def test_same_file_without_stat_ignores_case_only_on_case_insensitive_volumes(tmp_path):
    # Neither path exists, so identity cannot decide; case is ignored only
    # where the volume ignores it.
    a = str(tmp_path / "gone" / "termihub")
    b = str(tmp_path / "gone" / "termiHub")
    assert same_file(a, a)
    assert same_file(a, b) == _case_insensitive(tmp_path)
    assert not same_file(a, str(tmp_path / "gone" / "other"))


def test_guard_refuses_a_process_this_harness_did_not_launch(build):
    assert "not launched by this harness" in guard(build, ancestors=[1])
