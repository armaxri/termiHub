"""Live helpers must save a setting, not patch the live region (#7274).

A ``settings.patch`` (or ``settings.replace``/``settings.reset``) intent only
edits the in-memory settings region; it never reaches ``settings.json``
(#4017). The next layout write (a sidebar switch, ``persistLayout``) builds on
the saved document (#7143) and silently puts the saved value back, so a suite
that set a setting that way ran against the old value (#7069, #7274).

A live helper sets a setting the way a user does instead: through the Settings
editor (``SettingsUi.select_setting`` / ``set_setting_toggle`` and the helpers
built on them), which waits until ``settings.json`` holds the value, or by
writing ``settings.json`` while the app is down (``write_settings_file`` in a
``restart_app`` ``between`` hook).

This app-free guard parses every harness module and suite and fails on any
settings-region intent dispatched from Python. A deliberately live-only patch
goes in :data:`ALLOWED` with the reason it may stay unsaved.
"""

from __future__ import annotations

import ast
from pathlib import Path

SYSTEM_DIR = Path(__file__).resolve().parents[1]
SCANNED_DIRS = (SYSTEM_DIR / "termihub_harness", SYSTEM_DIR / "tests")
#: Harness calls that dispatch a projection intent; the first argument is its kind.
DISPATCHERS = frozenset({"projection_dispatch_intent", "projection_dispatch"})
#: Intent kinds that write the settings region (``SettingsIntentKind``).
SETTINGS_INTENT_PREFIX = "settings."

#: ``"<path relative to tests/system>:<intent kind>"`` -> why it may stay live-only.
ALLOWED: dict[str, str] = {}


def region_only_setting_patches(source: str) -> list[tuple[int, str]]:
    """``(line, kind)`` of each settings-region intent dispatched in ``source``."""
    found = []
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        name = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", None)
        if name not in DISPATCHERS:
            continue
        kinds = [node.args[0]] if node.args else []
        kinds += [kw.value for kw in node.keywords if kw.arg == "kind"]
        for kind in kinds:
            if (
                isinstance(kind, ast.Constant)
                and isinstance(kind.value, str)
                and kind.value.startswith(SETTINGS_INTENT_PREFIX)
            ):
                found.append((node.lineno, kind.value))
    return found


def _scanned_files() -> list[Path]:
    return sorted(
        path
        for root in SCANNED_DIRS
        for path in root.rglob("*.py")
        if "__pycache__" not in path.parts
    )


def _findings() -> dict[str, list[int]]:
    """``"<file>:<kind>"`` -> the lines that dispatch it, across the harness."""
    found: dict[str, list[int]] = {}
    for path in _scanned_files():
        rel = path.relative_to(SYSTEM_DIR).as_posix()
        for line, kind in region_only_setting_patches(path.read_text(encoding="utf-8")):
            found.setdefault(f"{rel}:{kind}", []).append(line)
    return found


def test_the_scan_covers_the_live_suites_and_helpers():
    files = {path.relative_to(SYSTEM_DIR).as_posix() for path in _scanned_files()}
    assert "termihub_harness/ui/settings.py" in files
    assert "tests/test_multi_window.py" in files
    assert "tests/test_session_restore_ui.py" in files
    assert "tests/test_workspace_restore_ui.py" in files


def test_the_scan_flags_a_region_only_setting_patch():
    source = (
        "def helper(self):\n"
        "    self.projection_dispatch_intent(\n"
        '        "settings.patch", {"patch": {"restoreLastSessionMode": "always"}}\n'
        "    )\n"
        '    test.driver.projection_dispatch(kind="settings.replace", payload={})\n'
        '    self.projection_dispatch_intent("transfer.setMinimized", {})\n'
        '    log("settings.patch")\n'
    )
    assert region_only_setting_patches(source) == [
        (2, "settings.patch"),
        (5, "settings.replace"),
    ]


def test_no_live_helper_sets_a_setting_through_the_region_only():
    unexpected = {key: lines for key, lines in _findings().items() if key not in ALLOWED}
    assert unexpected == {}, (
        "settings-region intents never reach settings.json (#4017) and the next "
        "layout write puts the saved value back (#7274). Set the setting through "
        "SettingsUi.select_setting / set_setting_toggle (saved and awaited), or "
        "write settings.json while the app is down; or add the file:kind to "
        f"ALLOWED with its reason. Found: {unexpected}"
    )


def test_every_allowlisted_patch_still_exists_and_has_a_reason():
    found = _findings()
    assert {key: reason for key, reason in ALLOWED.items() if key not in found} == {}
    assert [key for key, reason in ALLOWED.items() if not reason.strip()] == []
