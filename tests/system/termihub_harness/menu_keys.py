"""macOS app-menu key equivalents against a captured remote-desktop canvas (#6953).

termiHub keeps Tauri's default macOS menu (``app/src-tauri/src/window/quit.rs``), so
⌘C, ⌘V, ⌘A, ⌘Z, ⌘X, ⌘H, ⌘M and the custom ⌘Q are menu key equivalents. A
focused remote-desktop canvas sends ⌘ to the remote as Ctrl (#6930) and calls
``preventDefault()`` on every key it forwards. WKWebView offers a ⌘ key to the
page first and hands it to the menu only when the page did not handle it, so
each of these keys should reach the remote as Ctrl+key, and the menu should do
nothing. If the menu won instead, ⌘C would copy in the local webview, ⌘V would
paste there, and ⌘Q would quit termiHub while the user types into the remote.

The live grade (``tests/test_os_input_macos_menu_keys.py``) presses each key as
real OS events and reads three witnesses:

* **the page**: the OS-input probe's trusted ``keydown`` records. A key the
  menu took never reaches the document, so no record for it lands on the
  canvas (:func:`page_saw_command_key`).
* **the remote**: the scripted RDP server's ``input`` lines (set-1 scan codes,
  see :mod:`.rdp_test_server`). A forwarded ⌘C reaches it as Ctrl down, C down,
  C up, Ctrl up (:func:`remote_verdict`).
* **the app**: still running, no quit dialog, its window still on screen, the
  general pasteboard untouched (no local copy).

This module holds the app-free parts: the key table, the readers of both
witnesses, the verdict and the ⌘Q target guard. They are unit-tested in the
normal lane (``tests/test_menu_keys.py``).
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping, Optional, Sequence

#: The set-1 scan code of the left Ctrl key (what ⌘ is sent as, #6930).
CTRL_SCANCODE = 0x1D
#: The canvas' test id: where a key the page received must have landed.
CANVAS_TEST_ID = "remote-desktop-canvas"

#: Directories an installed termiHub lives in. The ⌘Q grade never aims at a
#: binary under one of them, whatever the harness was told to launch.
INSTALLED_APP_DIRS = ("/Applications", str(Path("~/Applications").expanduser()))


@dataclass(frozen=True)
class MenuKey:
    """One macOS menu key equivalent the canvas must keep from the menu."""

    #: The key's name for :mod:`.os_input` (``"c"``).
    key: str
    #: Its DOM ``KeyboardEvent.code`` (``"KeyC"``).
    code: str
    #: The set-1 scan code the remote receives for it.
    scancode: int
    #: The menu item it would trigger if the menu won.
    menu_item: str


MENU_KEYS: Mapping[str, MenuKey] = {
    k.key: k
    for k in (
        MenuKey("a", "KeyA", 0x1E, "Edit > Select All"),
        MenuKey("c", "KeyC", 0x2E, "Edit > Copy"),
        MenuKey("x", "KeyX", 0x2D, "Edit > Cut"),
        MenuKey("v", "KeyV", 0x2F, "Edit > Paste"),
        MenuKey("z", "KeyZ", 0x2C, "Edit > Undo"),
        MenuKey("h", "KeyH", 0x23, "termiHub > Hide termiHub"),
        MenuKey("m", "KeyM", 0x32, "Window > Minimize"),
        MenuKey("q", "KeyQ", 0x10, "termiHub > Quit termiHub"),
    )
}
#: The Edit-menu keys. Select All goes first: if the menu took it, the page's
#: text would be selected, and a ⌘C the menu also took would then change the
#: pasteboard, which the grade watches.
EDIT_KEYS = ("a", "c", "x", "v", "z")
#: Keys whose menu action hides or shrinks the window.
WINDOW_KEYS = ("h", "m")
#: The quit key, graded last and behind :func:`quit_target_refusal`.
QUIT_KEY = "q"

# Verdicts.
FORWARDED = "forwarded"  # the page got ⌘key on the canvas, the remote got Ctrl+key
MENU_TOOK_IT = "menu took it"  # the page never saw the key
NOT_FORWARDED = "page got it, remote did not"  # canvas focus or forwarding bug


def key_events(inputs: Iterable[str]) -> list[tuple[int, bool]]:
    """The ``(scancode, down)`` key events among the server's input lines.

    ``"key 0x1d down"`` -> ``(0x1d, True)``; button events and anything
    malformed are skipped.
    """
    events: list[tuple[int, bool]] = []
    for line in inputs:
        parts = line.split()
        if len(parts) != 3 or parts[0] != "key" or parts[2] not in ("down", "up"):
            continue
        try:
            code = int(parts[1], 16)
        except ValueError:
            continue
        events.append((code, parts[2] == "down"))
    return events


def ctrl_chord_received(inputs: Iterable[str], scancode: int) -> bool:
    """Whether the remote got Ctrl+``scancode``: the key pressed and released
    while Ctrl was down, and Ctrl released after it."""
    ctrl_down = False
    pressed_under_ctrl = False
    released_under_ctrl = False
    for code, down in key_events(inputs):
        if code == CTRL_SCANCODE:
            if down:
                ctrl_down = True
            elif ctrl_down:
                if released_under_ctrl:
                    return True
                ctrl_down = False
                pressed_under_ctrl = released_under_ctrl = False
        elif code == scancode and ctrl_down:
            if down:
                pressed_under_ctrl = True
            elif pressed_under_ctrl:
                released_under_ctrl = True
    return False


def remote_verdict(inputs: Sequence[str], scancode: int) -> str:
    """What the remote received for a ⌘key: ``"chord"`` (Ctrl+key),
    ``"ctrl only"`` (the ⌘ press without the key: the key went elsewhere),
    ``"key only"`` (the key without Ctrl: ⌘ was not mapped) or ``"nothing"``."""
    if ctrl_chord_received(inputs, scancode):
        return "chord"
    codes = {code for code, _ in key_events(inputs)}
    if scancode in codes:
        return "key only"
    if CTRL_SCANCODE in codes:
        return "ctrl only"
    return "nothing"


def page_saw_command_key(events: Iterable[Mapping], code: str) -> bool:
    """Whether a trusted ⌘``code`` keydown reached the canvas.

    ``events`` are the OS-input probe's records (``Driver.os_input_probe``).
    Only OS-delivered (``isTrusted``) events count, with ⌘ held, on the canvas.
    """
    return any(
        e.get("type") == "keydown"
        and e.get("isTrusted")
        and e.get("code") == code
        and e.get("meta")
        and e.get("testId") == CANVAS_TEST_ID
        for e in events
    )


def verdict(page_saw: bool, remote: str) -> str:
    """Who handled the key, from the page and remote witnesses."""
    if not page_saw:
        return MENU_TOOK_IT
    if remote == "chord":
        return FORWARDED
    return NOT_FORWARDED


@dataclass(frozen=True)
class KeyResult:
    """One graded ⌘key."""

    key: MenuKey
    verdict: str
    remote: str
    #: App-side effects the press caused (quit dialog, hidden window, copy ...).
    side_effects: tuple[str, ...] = ()

    @property
    def ok(self) -> bool:
        return self.verdict == FORWARDED and not self.side_effects

    def line(self) -> str:
        effects = ", ".join(self.side_effects) or "none"
        return (
            f"Cmd+{self.key.key.upper()} ({self.key.menu_item}): {self.verdict}; "
            f"remote got {self.remote}; local side effects: {effects}"
        )


def report(results: Iterable[KeyResult]) -> str:
    """The per-key table the grade prints and fails with."""
    return "\n".join(r.line() for r in results)


def pasteboard_changed(before: Optional[int], after: Optional[int]) -> bool:
    """Whether the general pasteboard was written between two change counts.

    ``None`` (the count could not be read) never counts as a change.
    """
    return before is not None and after is not None and after != before


def _case_insensitive_dir(path: str) -> bool:
    """Whether the volume holding ``path`` ignores case in file names.

    Probed on the nearest existing ancestor whose name has a letter: the same
    entry under its swapped-case name resolves to the same file only on a
    case-insensitive volume. Anything unprobeable counts as case-sensitive.
    """
    current = os.path.abspath(path)
    while True:
        parent, name = os.path.split(current)
        if not name:
            return False
        if name.swapcase() != name and os.path.lexists(current):
            try:
                return os.path.samefile(current, os.path.join(parent, name.swapcase()))
            except OSError:
                return False
        current = parent


def same_file(a: str, b: str) -> bool:
    """Whether two paths name the same file.

    Both are resolved first (symlinks followed). When both exist, the answer is
    the file identity (``st_dev``/``st_ino``), so a path spelled in a different
    case on a case-insensitive volume (macOS' default) still matches: the
    kernel reports a bundle's executable by its on-disk name (``termihub``)
    while the harness may have launched it as ``termiHub``. When either cannot
    be stat'ed, the resolved paths must be equal, ignoring case only where the
    volume is case-insensitive.
    """
    real_a, real_b = os.path.realpath(a), os.path.realpath(b)
    try:
        return os.path.samefile(real_a, real_b)
    except OSError:
        pass
    if real_a == real_b:
        return True
    return real_a.casefold() == real_b.casefold() and _case_insensitive_dir(real_a)


def _is_inside(real: str, folder: str) -> bool:
    """Whether the resolved path ``real`` lies inside ``folder`` (or is it).

    Compared by path prefix and, for every ancestor, by file identity, so a
    different-case spelling of an install folder on a case-insensitive volume
    is still caught. ``/Applications-dev`` is not inside ``/Applications``.
    """
    root = os.path.realpath(folder)
    if real == root or real.startswith(root.rstrip(os.sep) + os.sep):
        return True
    current = real
    while True:
        if same_file(current, root):
            return True
        parent = os.path.dirname(current)
        if parent == current:
            return False
        current = parent


def quit_target_refusal(
    *,
    pid: Optional[int],
    app_pid: Optional[int],
    exe: Optional[str],
    expected_exe: Optional[str],
    ancestors: Sequence[int],
    harness_pid: int,
    installed_dirs: Sequence[str] = INSTALLED_APP_DIRS,
) -> Optional[str]:
    """Why the ⌘Q grade must not press ⌘Q at ``pid``, or ``None`` when it may.

    ⌘Q is posted to one process only (``CGEventPostToPid``), and that process
    must be the test instance this harness launched: the backend's PID is the
    app fixture's, the process runs the binary the harness built (the same file
    by identity, see :func:`same_file`), that binary is not an installed
    termiHub, and the process descends from this pytest process. Any doubt
    refuses.
    """
    if pid is None or app_pid is None:
        return "the test instance is not running"
    if pid != app_pid:
        return f"the input backend aims at pid {pid}, the test instance is pid {app_pid}"
    if not exe or not expected_exe:
        return f"cannot tell which binary pid {pid} runs"
    real = os.path.realpath(exe)
    expected = os.path.realpath(expected_exe)
    for folder in installed_dirs:
        if _is_inside(real, folder):
            return f"pid {pid} runs an installed app ({real}), not a test build"
    if not same_file(real, expected):
        return f"pid {pid} runs {real}, not the test build {expected}"
    if harness_pid not in ancestors:
        return f"pid {pid} was not launched by this harness (pid {harness_pid})"
    return None
