"""Read the OS clipboard from the harness (issue #957).

The guided-manual clipboard test drives the app's "Copy all", then had
the operator paste into an external editor to judge the result — but whether the
copy actually reached the OS clipboard is machine-checkable. :func:`read_os_clipboard`
reads it per-OS so the test can auto-assert the copy landed and reserve the
operator only for the genuinely-external paste round-trip.
"""

from __future__ import annotations

import platform
import subprocess
from typing import Optional


def _run_capture(cmd: list[str]) -> Optional[str]:
    """Stdout of ``cmd``, or ``None`` if it cannot run or returns non-zero."""
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout if result.returncode == 0 else None


def read_os_clipboard(*, system: Optional[str] = None) -> Optional[str]:
    """The current OS clipboard text, or ``None`` if it cannot be read.

    - **macOS**: ``pbpaste``.
    - **Linux**: ``xclip`` then ``xsel`` (whichever is installed).
    - **Windows**: PowerShell ``Get-Clipboard``.

    ``system`` is injectable for tests; it defaults to :func:`platform.system`.
    """
    system = system or platform.system()
    if system == "Darwin":
        return _run_capture(["pbpaste"])
    if system == "Linux":
        for cmd in (["xclip", "-selection", "clipboard", "-o"], ["xsel", "-b"]):
            out = _run_capture(cmd)
            if out is not None:
                return out
        return None
    if system == "Windows":
        return _run_capture(["powershell", "-NoProfile", "-Command", "Get-Clipboard"])
    return None


def pasteboard_change_count(*, system: Optional[str] = None, pasteboard=None) -> Optional[int]:
    """The macOS general pasteboard's ``changeCount``, or ``None`` elsewhere (#6953).

    The count goes up on every write to the pasteboard, so comparing it before
    and after a key press tells whether anything copied, without reading or
    replacing what the user has on the clipboard. ``pasteboard`` (anything with
    a ``changeCount()``) and ``system`` are injectable for tests.
    """
    system = system or platform.system()
    if system != "Darwin":
        return None
    if pasteboard is None:
        try:
            from AppKit import NSPasteboard  # noqa: PLC0415 — macOS-only dependency
        except ImportError:
            return None
        pasteboard = NSPasteboard.generalPasteboard()
    try:
        return int(pasteboard.changeCount())
    except Exception:  # noqa: BLE001 — a pasteboard we cannot read is "unknown"
        return None
