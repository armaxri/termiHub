"""PATH shims that record what the app hands to external apps (#4932).

termiHub hands work to programs it does not own: ``code`` for "Open in VS
Code" (a file, a folder workspace, or a remote file with ``--wait`` and a
re-upload when the editor closes), and on Linux ``xdg-open`` for "Open in File
Manager". A guided-manual check used to ask an operator whether VS Code or the
file manager opened. The interesting half of that question is machine-checkable:
*what did the app ask the external program to do?*

:class:`HandoffShims` answers it without touching the machine:

* It writes one small launcher per tool into a fresh temp directory — a POSIX
  ``sh`` script, or a ``.cmd`` batch file on Windows (the app runs ``cmd /c
  code`` there, which resolves ``code.cmd`` through ``PATHEXT``).
* Each launcher execs the harness's own Python with ``-I`` on a recorder that
  appends the tool name and its argv to a JSON-lines log, and exits 0. For
  ``code --version`` it prints a fake version, so the app's ``vscodeAvailable``
  probe sees an installed VS Code. For ``code --wait <file>`` it appends the
  configured :attr:`HandoffShims.wait_edit` text to the file first — the
  "edit" a real editor would make before closing — so a test can see the app
  re-upload it.
* :meth:`HandoffShims.app_env` puts that directory first on the **app's**
  ``PATH`` only. Nothing is installed, no OS default handler changes, and the
  developer's own ``code`` / ``xdg-open`` are never run or touched. The
  directory is removed by :meth:`close`.

Windows and macOS open folders without a ``PATH`` lookup, so for "Open in File
Manager" there :func:`file_manager_folders` asks the file manager itself which
folders it shows (Explorer always; Finder only on opt-in).

The shims are executed by the app in the integration lane, and directly (on
the host's own platform) by ``tests/test_external_shims.py`` in the normal lane.
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Optional, Sequence

#: Version string the ``code`` shim prints for ``code --version``.
FAKE_CODE_VERSION = "1.99.0-termihub-shim"

_LOG_NAME = "invocations.jsonl"
_WAIT_EDIT_NAME = "wait-edit.txt"
_RECORDER_NAME = "_record_handoff.py"

#: The recorder each launcher runs (``python -I <recorder> <log> <tool> args…``).
_RECORDER_SOURCE = f'''\
"""Record one external-app hand-off (written by termihub_harness.external_shims)."""
import json
import os
import sys
import time

log_path, tool, *args = sys.argv[1:]
with open(log_path, "a", encoding="utf-8") as log:
    log.write(json.dumps({{"tool": tool, "argv": args, "cwd": os.getcwd(),
                          "time": time.time()}}) + "\\n")
if tool == "code" and "--version" in args:
    print("{FAKE_CODE_VERSION}")
elif tool == "code" and "--wait" in args and args[-1] != "--wait":
    edit = os.path.join(os.path.dirname(log_path), "{_WAIT_EDIT_NAME}")
    if os.path.exists(edit):
        with open(edit, encoding="utf-8") as src, open(args[-1], "a", encoding="utf-8") as dst:
            dst.write(src.read())
sys.exit(0)
'''


@dataclass(frozen=True)
class Invocation:
    """One recorded launch of a shimmed tool."""

    tool: str
    argv: tuple[str, ...]
    cwd: str

    @property
    def is_probe(self) -> bool:
        """Whether this is an availability probe (``--version``), not a hand-off."""
        return "--version" in self.argv

    @property
    def target(self) -> Optional[str]:
        """The path or URL handed over (the last argument), if any."""
        return self.argv[-1] if self.argv else None


class HandoffShims:
    """Recording launchers for ``tools``, placed first on the app's ``PATH``."""

    def __init__(self, tools: Sequence[str], *, platform: str = sys.platform) -> None:
        if not tools:
            raise ValueError("HandoffShims needs at least one tool name")
        self.tools = tuple(tools)
        self.dir = Path(tempfile.mkdtemp(prefix="termihub-handoff-shims-"))
        self.log_path = self.dir / _LOG_NAME
        self._wait_edit_path = self.dir / _WAIT_EDIT_NAME
        recorder = self.dir / _RECORDER_NAME
        recorder.write_text(_RECORDER_SOURCE, encoding="utf-8")
        for tool in self.tools:
            write_launcher(self.dir, tool, recorder, self.log_path, platform=platform)

    # -- configuration -----------------------------------------------------------
    @property
    def wait_edit(self) -> Optional[str]:
        """Text ``code --wait <file>`` appends to ``<file>`` before it exits."""
        try:
            return self._wait_edit_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None

    @wait_edit.setter
    def wait_edit(self, text: Optional[str]) -> None:
        if text is None:
            self._wait_edit_path.unlink(missing_ok=True)
        else:
            self._wait_edit_path.write_text(text, encoding="utf-8")

    def app_env(self, base_path: Optional[str] = None) -> dict[str, str]:
        """The ``PATH`` override that makes the app find these shims first."""
        rest = os.environ.get("PATH", "") if base_path is None else base_path
        return {"PATH": os.pathsep.join(p for p in (str(self.dir), rest) if p)}

    # -- reading -----------------------------------------------------------------
    def invocations(self, tool: Optional[str] = None) -> list[Invocation]:
        """Every recorded launch, oldest first; only ``tool``'s when given."""
        try:
            lines = self.log_path.read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            return []
        found = []
        for line in lines:
            try:
                rec = json.loads(line)
            except ValueError:
                continue  # a launch still mid-write; the next read sees it whole
            if tool is None or rec.get("tool") == tool:
                found.append(Invocation(rec["tool"], tuple(rec["argv"]), rec.get("cwd", "")))
        return found

    def handoffs(self, tool: str) -> list[Invocation]:
        """``tool``'s launches minus availability probes (``--version``)."""
        return [inv for inv in self.invocations(tool) if not inv.is_probe]

    def wait_for_handoff(
        self,
        tool: str,
        matches: Callable[[Invocation], bool],
        *,
        after: int = 0,
        timeout: float = 15.0,
        poll: float = 0.2,
    ) -> Invocation:
        """Poll until a hand-off of ``tool`` (index ``>= after``) satisfies ``matches``.

        Raises :class:`AssertionError` listing what *was* recorded on timeout, so a
        wrong argument reads as "handed X instead of Y", not just "timed out".
        """
        deadline = time.monotonic() + timeout
        while True:
            for inv in self.handoffs(tool)[after:]:
                if matches(inv):
                    return inv
            if time.monotonic() >= deadline:
                seen = [list(inv.argv) for inv in self.handoffs(tool)]
                raise AssertionError(
                    f"no matching {tool!r} hand-off within {timeout:.0f}s; recorded: {seen}"
                )
            time.sleep(poll)

    def close(self) -> None:
        """Remove the shim directory and its log."""
        shutil.rmtree(self.dir, ignore_errors=True)


def write_launcher(
    directory: Path, tool: str, recorder: Path, log_path: Path, *, platform: str = sys.platform
) -> Path:
    """Write ``tool``'s launcher into ``directory`` and return its path.

    Windows gets only ``<tool>.cmd`` (an extensionless file there would never be
    run); everything else gets an executable ``sh`` script named ``tool``.
    """
    python = sys.executable
    if platform == "win32":
        path = directory / f"{tool}.cmd"
        path.write_text(
            "@echo off\r\n"
            f'"{python}" -I "{recorder}" "{log_path}" {tool} %*\r\n'
            "exit /b %ERRORLEVEL%\r\n",
            encoding="utf-8",
        )
        return path
    path = directory / tool
    q = shlex.quote
    path.write_text(
        "#!/bin/sh\n"
        f'exec {q(python)} -I {q(str(recorder))} {q(str(log_path))} {q(tool)} "$@"\n',
        encoding="utf-8",
    )
    path.chmod(0o755)
    return path


def long_path(path: str, platform: str = sys.platform) -> str:
    """``path`` with Windows 8.3 short components expanded (``RUNNER~1`` → ``runneradmin``).

    Uses ``GetLongPathNameW`` on Windows, so it needs the path to exist; any
    failure (or another platform) returns ``path`` unchanged.
    """
    if platform != "win32" or not path:
        return path
    try:
        import ctypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
        size = kernel32.GetLongPathNameW(path, None, 0)
        if size <= 0:
            return path
        buffer = ctypes.create_unicode_buffer(size)
        if kernel32.GetLongPathNameW(path, buffer, size) <= 0:
            return path
        return buffer.value
    except (AttributeError, OSError):
        return path


def same_path(a: str, b: str) -> bool:
    """Whether two local paths name the same file or folder.

    Compares by identity where both exist (macOS ``/var`` vs ``/private/var``,
    Windows 8.3 short names), and by normalised long spelling otherwise.
    """
    try:
        return os.path.samefile(a, b)
    except OSError:
        a, b = long_path(a), long_path(b)
        return os.path.normcase(os.path.normpath(a)) == os.path.normcase(os.path.normpath(b))


def path_from_location_url(url: str) -> Optional[str]:
    """The local path a ``file:`` URL names (Explorer's ``LocationURL``), else ``None``.

    ``file:///C:/Users/a%20b`` → ``C:\\Users\\a b``; ``file://server/share`` →
    ``\\\\server\\share``. Virtual locations (``::{CLSID}``) have no file URL.
    """
    from urllib.parse import unquote

    if not url.lower().startswith("file:"):
        return None
    rest = url[len("file:") :]
    if rest.startswith("///"):
        local = unquote(rest[3:])
    elif rest.startswith("//"):
        local = "//" + unquote(rest[2:])
    else:
        return None
    return local.replace("/", "\\") if local else None


def title_names_folder(title: str, folder: str) -> bool:
    """Whether an Explorer window or tab ``title`` names ``folder``.

    Explorer titles a folder by its display name: ``thub_x`` on Windows 10,
    ``thub_x - File Explorer`` on Windows 11 / Server 2025, or the full path when
    "Display the full path in the title bar" is on. 8.3 short spellings of
    ``folder`` are expanded first, because Explorer always shows long names.
    """
    title = title.strip()
    if not title:
        return False
    full = long_path(str(folder)).rstrip("\\/")
    name = os.path.basename(full.replace("\\", "/"))
    if not name:
        return False
    lowered, lname = title.lower(), name.lower()
    if lowered == lname or lowered.startswith(lname + " - "):
        return True
    head = title.split(" - ")[0]
    return os.path.normcase(os.path.normpath(head)) == os.path.normcase(os.path.normpath(full))


# -- OS file-manager queries ---------------------------------------------------
#
# Linux's "Open in File Manager" goes through ``xdg-open`` on ``PATH``, so the
# shim above records it. Windows (``ShellExecuteW``) and macOS (``/usr/bin/open``)
# use no ``PATH`` lookup, so there the harness asks the file manager which
# folders it shows instead.
#
# Windows has two views of that, and the grade reads both (#5290):
#
# * The ``Shell.Application`` COM object's ``Windows()`` list, which names each
#   window's folder by path. On the Windows 11 / Server 2025 tabbed Explorer a
#   folder opened as a *tab* of an existing window is not reliably listed.
# * The Explorer windows themselves: every tab is a ``ShellTabWindowClass``
#   child of a ``CabinetWClass`` frame, titled with the folder's display name
#   (and the frame takes the active tab's title). :func:`explorer_folder_titles`
#   reads those with ``EnumWindows``, limited to ``explorer.exe`` processes.
#
# Snapshotting both before the click is what showed #5290 was an app bug: with no
# Explorer window before the click, the app's hand-off produced one new window on
# ``C:\Users\runneradmin`` (the home folder), never the folder it was asked for.

#: Opt-in for a local macOS run to query Finder over Apple Events. It triggers
#: the Automation permission prompt for the terminal app, so it is off unless
#: asked for; hosted macOS runners refuse it anyway (error -1743).
FINDER_QUERY_OPT_IN_ENV = "TERMIHUB_ALLOW_FINDER_QUERY"

# One line per Explorer window: folder path, LocationURL, LocationName.
_SHELL_WINDOWS_PS = (
    "(New-Object -ComObject Shell.Application).Windows() | ForEach-Object { "
    "$p = ''; try { $p = $_.Document.Folder.Self.Path } catch {}; "
    "$u = ''; try { $u = $_.LocationURL } catch {}; "
    "$n = ''; try { $n = $_.LocationName } catch {}; "
    '"$p`t$u`t$n" }'
)
_SHELL_WINDOWS_CLOSE_PS = (
    "(New-Object -ComObject Shell.Application).Windows() | ForEach-Object "
    "{ try { if ($_.Document.Folder.Self.Path -ieq $env:TERMIHUB_CLOSE_FOLDER) "
    "{ $_.Quit() } } catch {} }"
)
_FINDER_WINDOWS_OSA = """\
set out to ""
tell application "Finder"
  repeat with w in Finder windows
    try
      set out to out & POSIX path of (target of w as alias) & linefeed
    end try
  end repeat
end tell
return out
"""

#: Explorer's top-level folder window and its per-tab child window classes.
_EXPLORER_FRAME_CLASS = "CabinetWClass"
_EXPLORER_TAB_CLASS = "ShellTabWindowClass"
_WM_CLOSE = 0x0010


def _query_lines(argv: list[str], env: Optional[dict[str, str]] = None) -> Optional[list[str]]:
    try:
        done = subprocess.run(
            argv, capture_output=True, text=True, timeout=30, env=env, check=False
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if done.returncode != 0:
        return None
    return [line.strip() for line in done.stdout.splitlines() if line.strip()]


def parse_shell_windows(lines: Sequence[str]) -> list[str]:
    """Folder paths from :data:`_SHELL_WINDOWS_PS` output, in order, de-duplicated.

    Each line is ``path<TAB>LocationURL<TAB>LocationName``; both the path and the
    path a ``file:`` URL names count (a window can report one but not the other).
    """
    folders: list[str] = []
    for line in lines:
        fields = line.split("\t")
        candidates = [fields[0]]
        if len(fields) > 1:
            candidates.append(path_from_location_url(fields[1].strip()) or "")
        for candidate in candidates:
            candidate = candidate.strip()
            if candidate and candidate not in folders:
                folders.append(candidate)
    return folders


def file_manager_folders(platform: str = sys.platform) -> Optional[list[str]]:
    """Folders the OS file manager currently shows, or ``None`` if it cannot say.

    Windows asks Explorer through the ``Shell.Application`` COM object (no
    permission needed); see :func:`explorer_folder_titles` for the tabs that
    list can miss. macOS asks Finder only with :data:`FINDER_QUERY_OPT_IN_ENV`
    set. Linux returns ``None``: use the ``xdg-open`` shim there.
    """
    if platform == "win32":
        lines = _query_lines(["powershell", "-NoProfile", "-Command", _SHELL_WINDOWS_PS])
        return None if lines is None else parse_shell_windows(lines)
    if platform == "darwin" and os.environ.get(FINDER_QUERY_OPT_IN_ENV, "").lower() in (
        "1",
        "true",
        "yes",
    ):
        return _query_lines(["osascript", "-e", _FINDER_WINDOWS_OSA])
    return None


@dataclass(frozen=True)
class ExplorerTitle:
    """One Explorer folder window (``frame``) or tab (``tab``) and its title."""

    hwnd: int
    frame: int
    kind: str
    title: str


def explorer_folder_titles(platform: str = sys.platform) -> list[ExplorerTitle]:
    """Titles of every ``explorer.exe`` folder window and tab (Windows; ``[]`` elsewhere).

    A tab's ``hwnd`` is its own ``ShellTabWindowClass`` child, so a tab that
    opens in an existing window still shows up as a new entry.
    """
    if platform != "win32":
        return []
    try:
        import ctypes
        from ctypes import wintypes

        import psutil
    except ImportError:
        return []

    user32 = ctypes.WinDLL("user32", use_last_error=True)  # type: ignore[attr-defined]
    enum_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)  # type: ignore[attr-defined]

    def text_of(hwnd: int) -> str:
        buffer = ctypes.create_unicode_buffer(1024)
        user32.GetWindowTextW(hwnd, buffer, 1024)
        return buffer.value

    def class_of(hwnd: int) -> str:
        buffer = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, buffer, 256)
        return buffer.value

    explorer_pids: dict[int, bool] = {}

    def is_explorer(hwnd: int) -> bool:
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value not in explorer_pids:
            try:
                name = psutil.Process(pid.value).name().lower()
            except (psutil.Error, OSError):
                name = ""
            explorer_pids[pid.value] = name == "explorer.exe"
        return explorer_pids[pid.value]

    found: list[ExplorerTitle] = []

    def visit_frame(hwnd: int, _lparam: int) -> bool:
        if class_of(hwnd) != _EXPLORER_FRAME_CLASS or not is_explorer(hwnd):
            return True
        frame = int(hwnd)
        found.append(ExplorerTitle(frame, frame, "frame", text_of(hwnd)))

        def visit_child(child: int, _lp: int) -> bool:
            if class_of(child) == _EXPLORER_TAB_CLASS:
                found.append(ExplorerTitle(int(child), frame, "tab", text_of(child)))
            return True

        user32.EnumChildWindows(hwnd, enum_proc(visit_child), 0)
        return True

    try:
        user32.EnumWindows(enum_proc(visit_frame), 0)
    except OSError:
        return found
    return found


def new_titles_naming(
    before: Sequence[ExplorerTitle], after: Sequence[ExplorerTitle], folder: str
) -> list[ExplorerTitle]:
    """Explorer windows/tabs in ``after`` (not already in ``before``) titled ``folder``.

    Only *new* entries count, so a tab left open by an earlier attempt can never
    stand in for the folder this click was meant to open.
    """
    seen = {(t.hwnd, t.title) for t in before}
    return [
        t for t in after if (t.hwnd, t.title) not in seen and title_names_folder(t.title, folder)
    ]


def close_file_manager_folder(
    folder: str,
    platform: str = sys.platform,
    *,
    opened: Sequence[ExplorerTitle] = (),
    before: Sequence[ExplorerTitle] = (),
) -> None:
    """Close the Explorer windows showing ``folder`` (Windows; no-op elsewhere).

    Best effort: the test opened them, so it tidies them up; a failure here
    never fails the test. A whole frame from ``opened`` is closed only when it
    did not exist ``before`` the click, so a window the test did not open (a
    developer's own Explorer window) is never closed.
    """
    if platform != "win32":
        return
    env = {**os.environ, "TERMIHUB_CLOSE_FOLDER": long_path(os.path.realpath(folder))}
    _query_lines(["powershell", "-NoProfile", "-Command", _SHELL_WINDOWS_CLOSE_PS], env=env)
    old_frames = {t.frame for t in before}
    frames = {t.frame for t in opened if t.frame not in old_frames}
    if not frames:
        return
    try:
        import ctypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)  # type: ignore[attr-defined]
        for frame in frames:
            user32.PostMessageW(frame, _WM_CLOSE, 0, 0)
    except (AttributeError, OSError):
        pass
# ── macOS: close the windows a hand-off opened ───────────────────────────────
#
# macOS hands folders and URLs to ``/usr/bin/open`` (an absolute path, so no
# ``PATH`` shim can stand in), and hosted runners refuse Finder automation, so
# :func:`close_file_manager_folder` cannot ask Finder to close what it opened.
# Left open, those windows outlive the test: when the class removes its
# workspace, Finder moves them to the temp folder (titled ``T``), and in the
# OS-input step that ran later the native drag grade found Finder frontmost
# mid-drag, one of them its front window. The input guard rightly refused to
# inject (nightly 48643369627). The same nightly also still showed the Safari
# window "Open in Browser" (embedded services) had opened half an hour before,
# on a server long since stopped ("Failed to open page", #7288).
#
# So a test closes what it opened, through the Accessibility API (the windows'
# close buttons): no Apple Event, no app addressed by name. A window is closed
# only when all of these hold:
#
# * its number was not in the snapshot taken before the clicks (which lists
#   every window, minimised and other-Space ones included), it is an ordinary
#   app window, and its process is neither the test app nor the harness;
# * its Accessibility frame is the frame of such a new window and of no window
#   that process already had, so a tab opened in an existing browser window
#   never closes that window;
# * it shows what the test opened: a folder it opened, or the exact origin
#   (loopback host and port) of the server it opened in the browser.
#
# A developer running the suite on their own Mac keeps every window they had.


def window_numbers(platform: str = sys.platform) -> Optional[frozenset[int]]:
    """Every window's number (macOS), or ``None`` when it cannot say.

    Off-screen windows (minimised, on another Space) are included, so that none
    of them can later pass for a window a hand-off opened.
    """
    infos = _mac_window_infos(platform)
    if infos is None:
        return None
    return frozenset(int(i.get("kCGWindowNumber", 0)) for i in infos)


def _is_app_window(info: dict) -> bool:
    """An ordinary app window: layer 0 and larger than a pixel."""
    if int(info.get("kCGWindowLayer", -1)) != 0:
        return False
    bounds = info.get("kCGWindowBounds") or {}
    return int(bounds.get("Width", 0)) > 1 and int(bounds.get("Height", 0)) > 1


def new_window_owner_pids(
    before: frozenset[int], infos: Sequence[dict], exclude: Sequence[int] = ()
) -> list[int]:
    """Owner PIDs of the app windows in ``infos`` that are not in ``before``.

    Only ordinary app windows (layer 0, larger than a pixel) count, and never
    one owned by a PID in ``exclude`` (the test app, the harness itself).
    """
    pids: list[int] = []
    for info in infos:
        if int(info.get("kCGWindowNumber", 0)) in before or not _is_app_window(info):
            continue
        pid = int(info.get("kCGWindowOwnerPID", -1))
        if pid > 0 and pid not in exclude and pid not in pids:
            pids.append(pid)
    return pids


Frame = tuple[int, int, int, int]


def _cg_frame(info: dict) -> Frame:
    bounds = info.get("kCGWindowBounds") or {}
    return (
        int(round(float(bounds.get("X", 0)))),
        int(round(float(bounds.get("Y", 0)))),
        int(round(float(bounds.get("Width", 0)))),
        int(round(float(bounds.get("Height", 0)))),
    )


def window_frames(
    before: frozenset[int], infos: Sequence[dict], pid: int
) -> tuple[list[Frame], list[Frame]]:
    """``(new, old)`` frames of ``pid``'s windows: not in ``before``, and in it.

    ``old`` holds every window ``pid`` already had, whatever its layer, so an
    Accessibility window sharing a frame with one of them is never taken as new.
    """
    new: list[Frame] = []
    old: list[Frame] = []
    for info in infos:
        if int(info.get("kCGWindowOwnerPID", -1)) != pid:
            continue
        if int(info.get("kCGWindowNumber", 0)) in before:
            old.append(_cg_frame(info))
        elif _is_app_window(info):
            new.append(_cg_frame(info))
    return new, old


def is_new_window_frame(
    frame: Optional[Frame], new: Sequence[Frame], old: Sequence[Frame], slack: int = 1
) -> bool:
    """Whether an Accessibility window with ``frame`` is one of the ``new`` windows.

    It must match a new window's frame (within ``slack`` points) and no old
    one's: a window the process already had is never closed, even when a new
    window happens to sit exactly on top of it.
    """
    if frame is None:
        return False

    def same(a: Frame, b: Frame) -> bool:
        return all(abs(x - y) <= slack for x, y in zip(a, b))

    return any(same(frame, f) for f in new) and not any(same(frame, f) for f in old)


_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


def _origin(url: str) -> Optional[tuple[str, int]]:
    """``(host, port)`` of an http(s) URL, a bare ``host:port`` read as http."""
    from urllib.parse import urlsplit

    text = url.strip()
    if not text:
        return None
    if "://" not in text:
        text = "http://" + text
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError:
        return None
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        return None
    if port is None:
        port = 443 if parts.scheme.lower() == "https" else 80
    return parts.hostname.lower(), port


def window_shows_url(texts: Sequence[str], url: str) -> bool:
    """Whether a browser window described by ``texts`` shows ``url``'s origin.

    ``texts`` are what Accessibility says about the window: its title, its
    document URL (Safari), its address field (Chrome, Firefox). One of them
    must name the same port and host as ``url``, loopback spellings
    (``localhost``, ``127.0.0.1``, ``::1``) counting as one host. The port
    is the test's own free port, so the user's own pages never match; a title
    alone (``Index of /``, ``Failed to open page``) never does either.
    """
    want = _origin(url)
    if want is None:
        return False
    host, port = want

    def same_host(other: str) -> bool:
        return other == host or (other in _LOOPBACK_HOSTS and host in _LOOPBACK_HOSTS)

    for text in texts:
        for token in str(text or "").split():
            got = _origin(token)
            if got is not None and got[1] == port and same_host(got[0]):
                return True
    return False


def _mac_window_infos(platform: str = sys.platform) -> Optional[list[dict]]:
    if platform != "darwin":
        return None
    try:
        import Quartz  # noqa: PLC0415 — macOS-only dependency
    except ImportError:
        return None
    options = Quartz.kCGWindowListOptionAll | Quartz.kCGWindowListExcludeDesktopElements
    return list(Quartz.CGWindowListCopyWindowInfo(options, Quartz.kCGNullWindowID) or [])


def _ax_trusted() -> bool:
    try:
        from ApplicationServices import AXIsProcessTrusted  # noqa: PLC0415
    except ImportError:
        return False
    return bool(AXIsProcessTrusted())


def _ax_attr(element: Any, name: str) -> Any:
    from ApplicationServices import AXUIElementCopyAttributeValue  # noqa: PLC0415

    err, value = AXUIElementCopyAttributeValue(element, name, None)
    return None if err else value


def _ax_frame(element: Any) -> Optional[Frame]:
    """``(x, y, width, height)`` of an AX window, top-left global points."""
    from ApplicationServices import (  # noqa: PLC0415
        AXValueGetValue,
        kAXPositionAttribute,
        kAXSizeAttribute,
        kAXValueCGPointType,
        kAXValueCGSizeType,
    )

    pos, size = _ax_attr(element, kAXPositionAttribute), _ax_attr(element, kAXSizeAttribute)
    if pos is None or size is None:
        return None
    ok, point = AXValueGetValue(pos, kAXValueCGPointType, None)
    ok2, extent = AXValueGetValue(size, kAXValueCGSizeType, None)
    if not (ok and ok2):
        return None
    return (
        int(round(point.x)),
        int(round(point.y)),
        int(round(extent.width)),
        int(round(extent.height)),
    )


#: Roles whose value can hold a browser's address, and how far to look for one.
_ADDRESS_ROLES = frozenset({"AXTextField", "AXComboBox"})
_ADDRESS_SEARCH_NODES = 400
_ADDRESS_SEARCH_DEPTH = 10


class AxWindowText:
    """What Accessibility says about one window, read lazily."""

    def __init__(self, element: Any) -> None:
        self._element = element

    @property
    def title(self) -> str:
        from ApplicationServices import kAXTitleAttribute  # noqa: PLC0415

        return str(_ax_attr(self._element, kAXTitleAttribute) or "")

    def browser_texts(self) -> list[str]:
        """Title, document URL and address-field values (a bounded walk)."""
        from ApplicationServices import (  # noqa: PLC0415
            kAXChildrenAttribute,
            kAXDocumentAttribute,
            kAXRoleAttribute,
            kAXValueAttribute,
        )

        texts = [self.title, str(_ax_attr(self._element, kAXDocumentAttribute) or "")]
        queue = [(self._element, 0)]
        seen = 0
        while queue and seen < _ADDRESS_SEARCH_NODES:
            element, depth = queue.pop(0)
            seen += 1
            if str(_ax_attr(element, kAXRoleAttribute) or "") in _ADDRESS_ROLES:
                value = _ax_attr(element, kAXValueAttribute)
                if isinstance(value, str):
                    texts.append(value)
            if depth < _ADDRESS_SEARCH_DEPTH:
                queue.extend((c, depth + 1) for c in (_ax_attr(element, kAXChildrenAttribute) or []))
        return texts


WindowMatch = Callable[[AxWindowText], bool]


@dataclass
class AxWindow:
    """One Accessibility window of an app: its frame, its text, its close button."""

    frame: Optional[Frame]
    text: AxWindowText
    close: Callable[[], bool]


def _ax_app_windows(pid: int) -> list[AxWindow]:
    """``pid``'s Accessibility windows, or none when they cannot be read."""
    try:
        from ApplicationServices import (  # noqa: PLC0415
            AXUIElementCreateApplication,
            AXUIElementPerformAction,
            kAXCloseButtonAttribute,
            kAXPressAction,
            kAXWindowsAttribute,
        )
    except ImportError:
        return []

    def closer(window: Any) -> Callable[[], bool]:
        def close() -> bool:
            button = _ax_attr(window, kAXCloseButtonAttribute)
            return button is not None and AXUIElementPerformAction(button, kAXPressAction) == 0

        return close

    windows = _ax_attr(AXUIElementCreateApplication(pid), kAXWindowsAttribute) or []
    return [AxWindow(_ax_frame(w), AxWindowText(w), closer(w)) for w in windows]


def close_matching_new_windows(
    before: frozenset[int],
    infos: Sequence[dict],
    matches: WindowMatch,
    *,
    exclude: Sequence[int] = (),
    app_windows: Callable[[int], Sequence[AxWindow]] = _ax_app_windows,
) -> int:
    """One pass: close every new window ``matches`` accepts; return how many.

    ``infos`` is the current window list. A process is looked at only when it
    owns a new app window and is not in ``exclude``; of its Accessibility
    windows only those whose frame is a new window's and no old window's are
    offered to ``matches`` (:func:`is_new_window_frame`).
    """
    closed = 0
    for pid in new_window_owner_pids(before, infos, exclude):
        new, old = window_frames(before, infos, pid)
        for window in app_windows(pid):
            if is_new_window_frame(window.frame, new, old) and matches(window.text):
                closed += 1 if window.close() else 0
    return closed


def close_new_windows(
    matches: WindowMatch,
    before: Optional[frozenset[int]],
    *,
    exclude: Sequence[int] = (),
    timeout: float = 5.0,
    platform: str = sys.platform,
) -> int:
    """Close the windows opened since ``before`` that ``matches`` accepts (macOS).

    ``before`` is :func:`window_numbers` taken ahead of the clicks. Only new
    app windows of processes outside ``exclude`` are offered to ``matches``
    (see the section comment above). Waits up to ``timeout`` for such a window
    (the hand-off is asynchronous), closes every one, then once more after a
    short settle for a late one. Best effort: it never fails the test, and it
    is a no-op off macOS, without a snapshot or without the Accessibility
    permission. Returns how many windows it closed.
    """
    if platform != "darwin" or before is None or not _ax_trusted():
        return 0
    closed = 0
    quiet_since: Optional[float] = None
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        infos = _mac_window_infos(platform) or []
        now = close_matching_new_windows(before, infos, matches, exclude=exclude)
        closed += now
        if now:
            quiet_since = None
        elif closed:
            quiet_since = quiet_since or time.monotonic()
            if time.monotonic() - quiet_since >= 1.0:
                break
        time.sleep(0.25)
    return closed


def close_new_folder_windows(
    folders: Sequence[str],
    before: Optional[frozenset[int]],
    *,
    exclude: Sequence[int] = (),
    timeout: float = 5.0,
    platform: str = sys.platform,
) -> int:
    """Close the file-manager windows on ``folders`` opened since ``before`` (macOS).

    See :func:`close_new_windows`; a window counts when its title names one
    of ``folders`` (Finder titles a folder window with the folder's name).
    """
    if not folders:
        return 0
    return close_new_windows(
        lambda w: any(title_names_folder(w.title, f) for f in folders),
        before,
        exclude=exclude,
        timeout=timeout,
        platform=platform,
    )


def close_new_browser_windows(
    url: str,
    before: Optional[frozenset[int]],
    *,
    exclude: Sequence[int] = (),
    timeout: float = 10.0,
    platform: str = sys.platform,
) -> int:
    """Close the browser windows on ``url``'s origin opened since ``before`` (macOS).

    See :func:`close_new_windows` and :func:`window_shows_url`. The default
    ``timeout`` allows for a browser that was not running to start.
    """
    if _origin(url) is None:
        return 0
    return close_new_windows(
        lambda w: window_shows_url(w.browser_texts(), url),
        before,
        exclude=exclude,
        timeout=timeout,
        platform=platform,
    )
