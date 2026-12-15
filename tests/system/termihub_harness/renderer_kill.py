"""Find and kill the web content process of the app under test (#6374).

The renderer-kill grade crashes the app's page on purpose to prove the app
notices (its ``renderer-process-gone`` log line, #6373), the crash guard counts
it, and the window recovers. The renderer is found from the app's own PID only,
never by name across the system: the maintainer runs the harness inside an
installed termiHub, whose processes must never be touched.

* **Windows** (WebView2): ``msedgewebview2.exe`` processes with
  ``--type=renderer`` (not an extension renderer) that descend from the app.
* **Linux** (WebKitGTK): ``WebKitWebProcess`` processes that descend from the
  app (also when a bubblewrap sandbox sits between them).
* **macOS** (WKWebView): ``com.apple.WebKit.WebContent`` XPC services are
  launchd's children, so they are attributed to the app by their responsible
  process, with the rule :func:`process_sampler.attribute_webkit_services`
  already uses for memory sampling. That rule's fallback (a debug app that
  inherits its launcher's responsibility owns the services started after it
  under the same responsible process) cannot tell two such apps apart: on the
  nightly's two xdist workers it named the *other* worker's renderer too, and
  killing it crashed an unrelated test's app (a serial test, 2026-12-10). So a
  kill takes a fallback-attributed service only when no rival app shares that
  responsible process (:func:`_rival_apps`); otherwise only services the app
  itself is responsible for. The grade runs in the CI step that has the
  desktop to itself (``-n 1``), where no rival exists.

:func:`find_renderer_pids` is pure (it takes a process snapshot), so the
selection is unit-tested with fake process trees in the normal lane
(``tests/test_renderer_kill.py``).
"""

from __future__ import annotations

import os
import signal
import sys
from dataclasses import dataclass, field
from typing import Callable, Iterable, Optional, Sequence

from .process_sampler import attribute_webkit_services, responsible_pid

#: The renderer-gone ``kind`` the app logs when its renderer is killed, per
#: platform (``app/src-tauri/src/window/web_content.rs``). A SIGKILLed WebKitGTK web
#: process is reported as crashed; a terminated WebView2 renderer as exited.
EXPECTED_KIND = {
    "darwin": "wkwebview-web-content-terminated",
    "linux": "webkitgtk-web-process-crashed",
    "win32": "webview2-render-process-exited",
}

MACOS_WEBCONTENT = "com.apple.WebKit.WebContent"
WEBVIEW2_EXE = "msedgewebview2.exe"
#: ``/proc/<pid>/comm`` keeps 15 characters, so the name can read
#: ``WebKitWebProces``.
_WEBKITGTK_NAMES = ("WebKitWebProcess", "WebKitWebProces")


@dataclass(frozen=True)
class Proc:
    """One process of a snapshot."""

    pid: int
    ppid: int
    name: str
    cmdline: Sequence[str] = field(default_factory=tuple)
    created: float = 0.0


def descendants(root: int, procs: Iterable[Proc]) -> list[Proc]:
    """Every process below ``root`` in the snapshot's parent links. Pure."""
    by_parent: dict[int, list[Proc]] = {}
    for proc in procs:
        if proc.pid != proc.ppid:
            by_parent.setdefault(proc.ppid, []).append(proc)
    found: list[Proc] = []
    seen = {root}
    todo = [root]
    while todo:
        for child in by_parent.get(todo.pop(), ()):
            if child.pid in seen:
                continue
            seen.add(child.pid)
            found.append(child)
            todo.append(child.pid)
    return sorted(found, key=lambda p: p.pid)


def _is_webview2_renderer(proc: Proc) -> bool:
    if proc.name.lower() != WEBVIEW2_EXE:
        return False
    args = list(proc.cmdline)
    return "--type=renderer" in args and "--extension-process" not in args


def _is_webkitgtk_web_process(proc: Proc) -> bool:
    exe = os.path.basename(proc.cmdline[0]) if proc.cmdline else ""
    return proc.name in _WEBKITGTK_NAMES or exe == "WebKitWebProcess"


def find_renderer_pids(
    platform: str,
    app_pid: int,
    app_started: float,
    procs: Sequence[Proc],
    responsible: Callable[[int], Optional[int]] = lambda pid: None,
) -> list[int]:
    """PIDs of the app's web content processes in the snapshot ``procs``. Pure.

    ``platform`` is a ``sys.platform`` value; ``responsible`` maps a PID to its
    responsible PID (macOS only). Never returns ``app_pid`` itself.
    """
    if platform == "win32":
        return [p.pid for p in descendants(app_pid, procs) if _is_webview2_renderer(p)]
    if platform.startswith("linux"):
        return [p.pid for p in descendants(app_pid, procs) if _is_webkitgtk_web_process(p)]
    if platform == "darwin":
        candidates = [
            (p.pid, p.name, p.created)
            for p in procs
            if p.name == MACOS_WEBCONTENT and p.pid != app_pid
        ]
        owned = attribute_webkit_services(app_pid, app_started, candidates, responsible)
        app_responsible = responsible(app_pid)
        if app_responsible not in (None, app_pid) and _rival_apps(
            app_pid, app_responsible, procs, responsible
        ):
            # Shared responsibility is ambiguous: keep only what the app
            # itself asked for, never a sibling's renderer.
            owned = [pid for pid in owned if responsible(pid) == app_pid]
        return sorted(owned)
    raise ValueError(f"no renderer rule for platform {platform!r}")


def _rival_apps(
    app_pid: int,
    app_responsible: int,
    procs: Sequence[Proc],
    responsible: Callable[[int], Optional[int]],
) -> list[int]:
    """macOS: other copies of the app that share its responsible process. Pure.

    A rival is a process with the app's own name that is the app's responsible
    process (e.g. an installed termiHub the harness runs inside) or is under
    the same responsible process (e.g. the other xdist worker's test app). An
    app missing from the snapshot counts as having a rival: nothing can be told
    apart then.
    """
    app = next((p for p in procs if p.pid == app_pid), None)
    if app is None:
        return [-1]
    name = app.name.lower()
    return [
        p.pid
        for p in procs
        if p.pid != app_pid
        and p.name.lower() == name
        and (p.pid == app_responsible or responsible(p.pid) == app_responsible)
    ]


def snapshot() -> list[Proc]:
    """The live process table (processes that vanish mid-read are skipped)."""
    import psutil

    procs: list[Proc] = []
    for proc in psutil.process_iter(["pid", "ppid", "name", "cmdline", "create_time"]):
        info = proc.info
        procs.append(
            Proc(
                pid=info["pid"],
                ppid=info["ppid"] or 0,
                name=info["name"] or "",
                cmdline=tuple(info["cmdline"] or ()),
                created=info["create_time"] or 0.0,
            )
        )
    return procs


def live_renderer_pids(app_pid: int) -> list[int]:
    """The app's web content processes right now."""
    import psutil

    started = psutil.Process(app_pid).create_time()
    return find_renderer_pids(sys.platform, app_pid, started, snapshot(), responsible_pid)


def kill(pids: Iterable[int]) -> list[int]:
    """Kill each PID hard (SIGKILL / TerminateProcess); the ones that were killed.

    SIGKILL, not SIGSEGV: macOS writes no crash report for it, so the only
    evidence is the app's own ``renderer-process-gone`` line.
    """
    import psutil

    killed: list[int] = []
    for pid in pids:
        try:
            if sys.platform == "win32":
                psutil.Process(pid).kill()
            else:
                os.kill(pid, signal.SIGKILL)
        except (ProcessLookupError, psutil.NoSuchProcess):
            continue
        killed.append(pid)
    return killed
