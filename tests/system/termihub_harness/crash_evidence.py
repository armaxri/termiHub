"""Crash evidence of the app under test: exit codes, OS reports, panics (#6370).

The pure classifiers behind :mod:`termihub_harness.crash_guard`: which exit
status is a crash on each platform, which PIDs a macOS crash report names, and
which app-log lines record a panic or a dead web content process.
"""

from __future__ import annotations

import platform
import re
import signal
from pathlib import Path
from typing import Optional

#: Where macOS writes per-user crash reports.
MACOS_REPORT_DIRS: tuple[Path, ...] = (Path.home() / "Library" / "Logs" / "DiagnosticReports",)

#: Lower-cased OS crash-report name prefixes: the app and its WebKit helpers.
OS_REPORT_PREFIXES: tuple[str, ...] = (
    "termihub",
    "com.apple.webkit.webcontent",
    "com.apple.webkit.gpu",
    "com.apple.webkit.networking",
)

#: The app's own panic-hook report: ``crash-YYYYMMDDTHHMMSSZ-<pid>.txt``.
_APP_REPORT = re.compile(r"^crash-\d{8}T\d{6}Z-(\d+)\.txt$")

#: Slack around file times and attempt windows: mtimes and ``time.time()`` can
#: disagree a little.
SLACK = 2.0

#: How much of an OS crash report is read to find its PIDs.
_REPORT_HEAD = 256 * 1024

#: PID fields of a macOS ``.ips`` report body (JSON).
_IPS_PIDS = re.compile(r'"(?:pid|parentPid|responsiblePid)"\s*:\s*(\d+)')

#: PID lines of a legacy ``.crash`` report.
_CRASH_PIDS = re.compile(
    r"^(?:Process|Parent Process|Responsible):\s+.*\[(\d+)\]\s*$", re.MULTILINE
)

#: A panic in the captured app log: the std hook's line, or the app's own.
_PANIC = re.compile(r"panicked at|termihub_lib::panic")

#: The app's own line for a dead web content process (WebView2 renderer,
#: WebKitGTK web process, WKWebView WebContent; #6373). Written by
#: ``app/src-tauri/src/window/web_content.rs`` as
#: ``renderer-process-gone kind=<kind> window=<label>[ key=value…]``.
RENDERER_GONE_MARKER = "renderer-process-gone"
_RENDERER_GONE = re.compile(re.escape(RENDERER_GONE_MARKER) + r" kind=\S+")

#: Panic (and renderer-gone) lines recorded per log scan (the rest are counted).
MAX_PANIC_LINES = 5

#: A recorded detail longer than this is cut.
DETAIL_LIMIT = 300

#: POSIX signals that mean the process crashed (not that someone stopped it).
CRASH_SIGNALS: frozenset[int] = frozenset(
    getattr(signal, name)
    for name in ("SIGSEGV", "SIGBUS", "SIGABRT", "SIGILL", "SIGFPE", "SIGTRAP", "SIGSYS")
    if hasattr(signal, name)
)

#: Exit status of a Rust panic that unwinds out of ``main``.
RUST_PANIC_EXIT = 101

#: Windows: C ``abort()``; and NTSTATUS warnings that are crashes.
_WINDOWS_ABORT = 3
_WINDOWS_CRASH_WARNINGS = {
    0x80000003: "STATUS_BREAKPOINT",
    0x80000002: "STATUS_DATATYPE_MISALIGNMENT",
}

#: Names of the common Windows crash NTSTATUS codes (any ``0xC…`` code counts).
_NTSTATUS_NAMES = {
    0xC0000005: "STATUS_ACCESS_VIOLATION",
    0xC000001D: "STATUS_ILLEGAL_INSTRUCTION",
    0xC0000094: "STATUS_INTEGER_DIVIDE_BY_ZERO",
    0xC00000FD: "STATUS_STACK_OVERFLOW",
    0xC0000374: "STATUS_HEAP_CORRUPTION",
    0xC0000409: "STATUS_STACK_BUFFER_OVERRUN (fail-fast / abort)",
    0xC0000420: "STATUS_ASSERTION_FAILURE",
}

#: Owner of evidence found outside every test attempt.
SESSION = "<session>"


def classify_exit(code: Optional[int], system: Optional[str] = None) -> Optional[str]:
    """Why exit status ``code`` is a crash, or ``None`` when it is not.

    ``code`` is :attr:`subprocess.Popen.returncode`: negative for a POSIX
    signal, the unsigned process exit code on Windows.
    """
    if code is None or isinstance(code, bool):
        return None
    system = system or platform.system()
    if code == RUST_PANIC_EXIT:
        return f"exit code {code} (Rust panic)"
    if system == "Windows":
        unsigned = code & 0xFFFFFFFF
        if unsigned == _WINDOWS_ABORT:
            return "exit code 3 (abort)"
        if unsigned in _WINDOWS_CRASH_WARNINGS:
            return f"exit code 0x{unsigned:08X} ({_WINDOWS_CRASH_WARNINGS[unsigned]})"
        if unsigned >= 0xC0000000:
            name = _NTSTATUS_NAMES.get(unsigned, "NTSTATUS error")
            return f"exit code 0x{unsigned:08X} ({name})"
        return None
    if code < 0 and -code in CRASH_SIGNALS:
        try:
            name = signal.Signals(-code).name
        except ValueError:
            name = f"signal {-code}"
        return f"killed by {name}"
    if code >= 128 and code - 128 in CRASH_SIGNALS:
        # A wrapper (a shell, a launcher) reported the child's signal as 128+n.
        try:
            name = signal.Signals(code - 128).name
        except ValueError:
            name = f"signal {code - 128}"
        return f"exit code {code} ({name})"
    return None


def report_pids(path: Path) -> set[int]:
    """The PIDs an OS crash report names (process, parent, responsible).

    Reads only the head of the file. Empty when it cannot be read or names
    none (e.g. while ReportCrash is still writing it).
    """
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            text = fh.read(_REPORT_HEAD)
    except OSError:
        return set()
    pids = {int(m) for m in _IPS_PIDS.findall(text)}
    pids.update(int(m) for m in _CRASH_PIDS.findall(text))
    return pids


def panic_lines(text: str) -> list[str]:
    """The lines of ``text`` that record a panic."""
    return [line.strip() for line in text.splitlines() if _PANIC.search(line)]


def renderer_gone_lines(text: str) -> list[str]:
    """The lines of ``text`` in which the app logged a dead web content process.

    Only from the marker on: the log prefix (time, level, target) is dropped.
    """
    found = []
    for line in text.splitlines():
        match = _RENDERER_GONE.search(line)
        if match:
            found.append(line[match.start() :].strip())
    return found


def _cut(text: str) -> str:
    text = " ".join(text.split())
    if len(text) > DETAIL_LIMIT:
        text = text[: DETAIL_LIMIT - 1] + "…"
    return text
