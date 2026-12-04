"""Crash guard: any crash of the app under test fails the run (#6370).

A crash of the app under test is never noise. Nightly 47240681658 showed why:
the app segfaulted in WebKit during one attempt of a multi-window grade, the
rerun passed, and the lane only said "3 attempts, passed". The crash surfaced
only through three unrelated failures its leftover crash dialog caused later.

So the harness now records every crash of an app it launched, per test and per
attempt, including attempts a later rerun turned green. Evidence comes from
four places, each tied to the PIDs of the apps this pytest process launched
(never to another app's, such as the developer's own termiHub):

* **abnormal exit**: the app ended on its own with a crash status. On macOS
  and Linux that is a crash signal (SIGSEGV, SIGBUS, SIGABRT, SIGILL, SIGFPE,
  SIGTRAP, SIGSYS). On Windows it is an NTSTATUS error code such as
  ``0xC0000005`` (access violation) or ``0xC0000409`` (fail-fast / Rust abort),
  or ``3`` (C ``abort()``). Everywhere it is ``101``, the exit status of a
  Rust panic on the main thread. An exit the harness caused (``stop()``,
  ``kill_hard()``) is not recorded, and neither is a clean exit (``0``) or a
  plain error exit (``1``).
* **OS crash report (macOS)**: a new ``.ips`` / ``.crash`` report in
  ``~/Library/Logs/DiagnosticReports`` for the app or one of its WebKit helper
  processes (WebContent, GPU, Networking), matched to the app by the
  report's ``pid`` / ``parentPid`` / ``responsiblePid``. A copy goes to
  ``artifacts/crashes/<test>/attempt-<n>/``.
* **app crash report**: the app's own panic hook writes
  ``<log dir>/crash-reports/crash-<time>-<pid>.txt`` (OBS-010). Only a report
  whose ``<pid>`` is one of the launched apps counts, so the reports suites
  seed for the crash-notice grades do not. It is copied the same way.
* **panic in the app log**: a ``panicked at`` line, or the app panic hook's
  ``termihub_lib::panic`` line, in the app's captured stdout/stderr.
* **dead web content process in the app log** (#6373): the app writes
  ``renderer-process-gone kind=<kind> window=<label>`` at error level when a
  window's web content process dies while the app keeps running: a WebView2
  renderer (``ProcessFailed``) on Windows, a WebKitGTK web process
  (``web-process-terminated``) on Linux, a WKWebView WebContent process on
  macOS. The app then reloads the page, but the attempt still counts the crash.

Gaps, because the harness cannot see them:

* **Windows**: Windows Error Reporting keeps no report the harness can tie to
  a PID (``LocalDumps`` is not configured on the runners), so only exit codes
  and panics count. A crashed WebView2 renderer does not end the app; the app's
  own ``renderer-process-gone`` line covers it, but no dump is kept.
* **Linux**: core dumps go to ``systemd-coredump`` or ``core_pattern``, which
  the harness does not read; the exit signal covers the app itself. A crashed
  WebKitGTK web process does not end the app; the app's own
  ``renderer-process-gone`` line covers it, but no core dump is kept.
* **Everywhere**: the exit code of an app that restarted itself (an adopted
  relaunch) belongs to a process the harness did not start, so it is not
  known; its panics and (macOS) crash reports still count. A worker that the
  hang guard ends hands back nothing.

There is no allowlist: a crash fails the run. Crashes also go into the rerun
record (``artifacts/reruns/<lane>.json``).

The decision and the scans are pure enough to unit-test with fake report
directories, exit codes and logs (``tests/test_crash_guard.py``);
:class:`~termihub_harness.orchestrator.AppInstance` feeds :func:`watch` and
``conftest.py`` only marks attempts and reports.
"""

from __future__ import annotations

import os
import platform
import shutil
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Optional, Sequence

from .artifacts import (
    ARTIFACT_ROOT,
    CRASH_REPORT_SETTLE,
    CRASH_REPORT_SUFFIXES,
    sanitize_nodeid,
)
from .crash_evidence import (
    _APP_REPORT,
    MACOS_REPORT_DIRS,
    MAX_PANIC_LINES,
    OS_REPORT_PREFIXES,
    SESSION,
    SLACK,
    _cut,
    classify_exit,
    panic_lines,
    renderer_gone_lines,
    report_pids,
)

# ── Records ──────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Crash:
    """One piece of crash evidence, owned by one test attempt."""

    nodeid: str
    attempt: int
    #: ``exit`` / ``os-report`` / ``app-report`` / ``panic`` / ``renderer-gone``.
    kind: str
    detail: str
    pid: Optional[int] = None
    #: Where the report was found, and the copy in the artifacts dir.
    report: Optional[str] = None
    copy: Optional[str] = None

    def to_json(self) -> dict[str, Any]:
        return {
            "nodeid": self.nodeid,
            "attempt": self.attempt,
            "kind": self.kind,
            "detail": self.detail,
            "pid": self.pid,
            "report": self.report,
            "copy": self.copy,
        }

    @classmethod
    def from_json(cls, raw: Mapping[str, Any]) -> "Crash":
        return cls(
            nodeid=str(raw["nodeid"]),
            attempt=int(raw["attempt"]),
            kind=str(raw["kind"]),
            detail=str(raw.get("detail", "")),
            pid=raw.get("pid"),
            report=raw.get("report"),
            copy=raw.get("copy"),
        )

    def describe(self) -> str:
        where = ""
        if self.copy or self.report:
            where = f" — report: {self.copy or self.report}"
            if self.copy and self.report and self.copy != self.report:
                where += f" (from {self.report})"
        pid = f" pid {self.pid}" if self.pid is not None else ""
        return f"{self.kind}{pid}: {self.detail}{where}"


@dataclass
class Launch:
    """One app process the harness started (or adopted after a self-restart)."""

    pid: int
    started: float
    log_path: Optional[Path] = None
    crash_dir: Optional[Path] = None
    #: ``Popen.poll``; ``None`` for an adopted relaunch (its code is unknown).
    poll: Optional[Callable[[], Optional[int]]] = None
    exited: bool = False
    crashed: bool = False


@dataclass
class Window:
    nodeid: str
    attempt: int
    start: float
    end: Optional[float] = None
    #: How many records existed when the attempt began.
    first: int = 0


@dataclass
class Watch:
    """Watches the apps one pytest process launched; collects :class:`Crash` es.

    One per process (see :func:`watch`). ``conftest.py`` marks each test
    attempt with :meth:`begin` / :meth:`end`, the app instance reports its
    launches and stops, and :meth:`finish` does a last scan at session end.
    """

    system: str = field(default_factory=platform.system)
    #: OS crash-report directories (``None`` = the platform's default).
    report_dirs: Optional[Sequence[Path]] = None
    settle: float = CRASH_REPORT_SETTLE
    artifact_root: Path = ARTIFACT_ROOT
    clock: Callable[[], float] = time.time
    sleep: Callable[[float], None] = time.sleep
    monotonic: Callable[[], float] = time.monotonic
    records: list[Crash] = field(default_factory=list)
    launches: dict[int, Launch] = field(default_factory=dict)
    windows: list[Window] = field(default_factory=list)
    current: Optional[Window] = None
    _offsets: dict[str, int] = field(default_factory=dict)
    _seen: set[str] = field(default_factory=set)

    def __post_init__(self) -> None:
        if self.report_dirs is None:
            self.report_dirs = MACOS_REPORT_DIRS if self.system == "Darwin" else ()

    # ── Feeds ──

    def launched(
        self,
        pid: int,
        *,
        started: float,
        log_path: Optional[Path] = None,
        crash_dir: Optional[Path] = None,
        poll: Optional[Callable[[], Optional[int]]] = None,
    ) -> None:
        """An app process started (or a self-restart was adopted)."""
        self.launches[pid] = Launch(pid, started, log_path, crash_dir, poll)

    def stopping(self, pid: Optional[int], code: Optional[int], *, intentional: bool) -> None:
        """The harness is about to stop app ``pid``.

        ``code`` is its exit status if it already ended *on its own* (read
        before the harness kills it), else ``None``. ``intentional`` marks an
        end the test caused on purpose (``kill_hard``).
        """
        launch = self.launches.get(pid) if pid is not None else None
        if launch is None:
            return
        self._scan_log(launch)
        self._scan_app_reports(launch)
        if not launch.exited and code is not None and not intentional:
            self._record_exit(launch, code)
        launch.exited = True

    def begin(self, nodeid: str, attempt: int, start: Optional[float] = None) -> None:
        if self.current is not None and self.current.nodeid == nodeid:
            if self.current.attempt == attempt:
                return
        when = start if start is not None else self.clock()
        self.current = Window(nodeid, attempt, when, first=len(self.records))
        self.windows.append(self.current)

    def end(self, nodeid: str, attempt: int, end: Optional[float] = None) -> list[Crash]:
        """Close the attempt and scan; returns the crashes found during it."""
        window = self.current
        if window is None or (window.nodeid, window.attempt) != (nodeid, attempt):
            self.begin(nodeid, attempt, end)
            window = self.current
        before = window.first
        self.scan()
        window.end = end if end is not None else self.clock()
        self.current = None
        return self.records[before:]

    def finish(self) -> list[Crash]:
        """The last scan at session end; returns everything recorded."""
        self.current = None
        self.scan()
        return list(self.records)

    # ── Scans ──

    def scan(self) -> None:
        for launch in list(self.launches.values()):
            if not launch.exited and launch.poll is not None:
                try:
                    code = launch.poll()
                except Exception:  # noqa: BLE001 — a scan never raises
                    code = None
                if code is not None:
                    self._record_exit(launch, code)
                    launch.exited = True
            self._scan_log(launch)
            self._scan_app_reports(launch)
        self._scan_os_reports(wait=True)

    def _owner(self, when: Optional[float] = None) -> tuple[str, int]:
        if when is not None:
            for window in reversed(self.windows):
                end = window.end if window.end is not None else self.clock()
                if window.start - SLACK <= when <= end + SLACK:
                    return window.nodeid, window.attempt
        if self.current is not None:
            return self.current.nodeid, self.current.attempt
        if self.windows:
            return self.windows[-1].nodeid, self.windows[-1].attempt
        return SESSION, 0

    def _add(self, crash: Crash) -> None:
        self.records.append(crash)

    def _record_exit(self, launch: Launch, code: int) -> None:
        reason = classify_exit(code, self.system)
        if reason is None:
            return
        launch.crashed = True
        nodeid, attempt = self._owner()
        self._add(Crash(nodeid, attempt, "exit", f"app exited abnormally: {reason}", launch.pid))

    def _scan_log(self, launch: Launch) -> None:
        path = launch.log_path
        if path is None:
            return
        key = str(path)
        try:
            with open(path, "rb") as fh:
                size = os.fstat(fh.fileno()).st_size
                offset = self._offsets.get(key, 0)
                if size < offset:
                    offset = 0  # rotated or rewritten
                fh.seek(offset)
                data = fh.read()
        except OSError:
            return
        # Keep a partial last line for the next scan.
        cut = data.rfind(b"\n") + 1
        self._offsets[key] = offset + cut
        text = data[:cut].decode("utf-8", errors="replace")
        self._add_log_lines(launch, key, "panic", panic_lines(text), "panic")
        self._add_log_lines(
            launch, key, "renderer-gone", renderer_gone_lines(text), "renderer-gone"
        )

    def _add_log_lines(
        self, launch: Launch, key: str, kind: str, lines: list[str], noun: str
    ) -> None:
        if not lines:
            return
        nodeid, attempt = self._owner()
        for line in lines[:MAX_PANIC_LINES]:
            self._add(Crash(nodeid, attempt, kind, _cut(line), launch.pid, key))
        if len(lines) > MAX_PANIC_LINES:
            more = len(lines) - MAX_PANIC_LINES
            self._add(Crash(nodeid, attempt, kind, f"{more} more {noun} line(s)", launch.pid, key))

    def _scan_app_reports(self, launch: Launch) -> None:
        directory = launch.crash_dir
        if directory is None:
            return
        try:
            entries = sorted(Path(directory).iterdir())
        except OSError:
            return
        for entry in entries:
            match = _APP_REPORT.match(entry.name)
            if match is None or int(match.group(1)) != launch.pid:
                continue
            key = str(entry)
            if key in self._seen:
                continue
            try:
                mtime = entry.stat().st_mtime
            except OSError:
                continue
            if mtime < launch.started - SLACK:
                continue
            self._seen.add(key)
            nodeid, attempt = self._owner(mtime)
            copy = self._copy(entry, nodeid, attempt)
            self._add(
                Crash(
                    nodeid,
                    attempt,
                    "app-report",
                    "app panic-hook crash report",
                    launch.pid,
                    key,
                    copy,
                )
            )

    def _scan_os_reports(self, *, wait: bool) -> None:
        if not self.report_dirs or not self.launches:
            return
        found = self._find_os_reports()
        if wait and self.settle > 0:
            # ReportCrash writes the report a few seconds after the crash: wait
            # for the one a crashed app is owed.
            owed = {p for p, launch in self.launches.items() if launch.crashed}
            owed -= {c.pid for c in self.records if c.kind == "os-report"}
            owed -= found
            if owed:
                deadline = self.monotonic() + self.settle
                while owed and self.monotonic() < deadline:
                    self.sleep(0.5)
                    owed -= self._find_os_reports()

    def _find_os_reports(self) -> set[int]:
        """Record new OS crash reports of the launched apps; their app PIDs."""
        ours = set(self.launches)
        since = min(launch.started for launch in self.launches.values()) - SLACK
        hits: set[int] = set()
        candidates: list[tuple[float, Path]] = []
        for directory in self.report_dirs or ():
            try:
                entries = list(Path(directory).iterdir())
            except OSError:
                continue
            for entry in entries:
                name = entry.name.lower()
                if str(entry) in self._seen:
                    continue
                if not name.startswith(OS_REPORT_PREFIXES):
                    continue
                if not name.endswith(tuple(CRASH_REPORT_SUFFIXES)):
                    continue
                try:
                    if not entry.is_file():
                        continue
                    mtime = entry.stat().st_mtime
                except OSError:
                    continue
                if mtime >= since:
                    candidates.append((mtime, entry))
        for mtime, entry in sorted(candidates):
            pids = report_pids(entry)
            if not pids:
                continue  # still being written: look again next scan
            self._seen.add(str(entry))
            mine = sorted(pids & ours)
            if not mine:
                continue  # another process's report (never copied)
            pid = mine[0]
            hits.update(mine)
            nodeid, attempt = self._owner(mtime)
            copy = self._copy(entry, nodeid, attempt)
            self._add(
                Crash(
                    nodeid,
                    attempt,
                    "os-report",
                    f"crash report {entry.name}",
                    pid,
                    str(entry),
                    copy,
                )
            )
        return hits

    def _copy(self, source: Path, nodeid: str, attempt: int) -> Optional[str]:
        target = self.artifact_root / "crashes" / sanitize_nodeid(nodeid) / f"attempt-{attempt}"
        try:
            target.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target / source.name)
        except OSError:
            return None
        return str(target / source.name)


_WATCH: Optional[Watch] = None


def watch() -> Watch:
    """This process's :class:`Watch` (created on first use)."""
    global _WATCH
    if _WATCH is None:
        _WATCH = Watch()
    return _WATCH


# ── Verdict and reporting ────────────────────────────────────────────────────


@dataclass
class Verdict:
    lane: str
    crashes: list[Crash]

    @property
    def ok(self) -> bool:
        return not self.crashes

    @property
    def attempts(self) -> list[tuple[str, int]]:
        return sorted({(c.nodeid, c.attempt) for c in self.crashes})


def evaluate(lane: Optional[str], crashes: Iterable[Crash]) -> Verdict:
    """Any crash fails. Pure; there is no allowlist."""
    ordered = sorted(crashes, key=lambda c: (c.nodeid, c.attempt))
    return Verdict(lane=lane or "local", crashes=ordered)


def format_summary(verdict: Verdict) -> list[str]:
    """Terminal-summary lines: the verdict and every crash by test attempt."""
    if verdict.ok:
        return [f"crash guard ({verdict.lane}): OK — no crash of the app under test"]
    lines = [
        f"crash guard ({verdict.lane}): FAILED — {len(verdict.crashes)} crash record(s) in "
        f"{len(verdict.attempts)} test attempt(s)"
    ]
    for nodeid, attempt in verdict.attempts:
        lines.append(f"- {nodeid}  [attempt {attempt}]")
        for crash in verdict.crashes:
            if (crash.nodeid, crash.attempt) == (nodeid, attempt):
                lines.append(f"    {crash.describe()}")
    lines.append(
        "  A crash of the app under test fails the run even when a rerun passed; "
        "there is no allowlist (#6370). Fix the crash."
    )
    return lines


def _cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ")


def markdown_summary(verdict: Verdict) -> str:
    out = [f"## Crash guard ({verdict.lane})", ""]
    if verdict.ok:
        out.append("No crash of the app under test.")
        return "\n".join(out) + "\n\n"
    out.append(f"**{len(verdict.crashes)} crash record(s)** — the run fails (#6370).")
    out.append("")
    out.append("| Test | Attempt | Evidence | Report |")
    out.append("| --- | ---: | --- | --- |")
    for crash in verdict.crashes:
        pid = f" (pid {crash.pid})" if crash.pid is not None else ""
        out.append(
            f"| `{_cell(crash.nodeid)}` | {crash.attempt} | {crash.kind}{pid}: "
            f"{_cell(crash.detail)} | {_cell(crash.copy or crash.report or '')} |"
        )
    return "\n".join(out) + "\n\n"


class Gate:
    """The controller's crash records and verdict; conftest owns one."""

    def __init__(self, lane: Optional[str]) -> None:
        self.lane = lane
        self.crashes: list[Crash] = []
        self.verdict: Optional[Verdict] = None

    def extend(self, raw: Iterable[Any]) -> None:
        for item in raw or ():
            self.crashes.append(item if isinstance(item, Crash) else Crash.from_json(item))

    def finish(self) -> Verdict:
        self.verdict = evaluate(self.lane, self.crashes)
        return self.verdict

    def report(self, write_line, env: Mapping[str, str] = os.environ) -> bool:
        """Print the summary (and the step summary in a lane); False if quiet.

        In a lane the verdict always prints; outside a lane only on a crash.
        """
        verdict = self.verdict or self.finish()
        if self.lane is None and verdict.ok:
            return False
        for line in format_summary(verdict):
            write_line(line)
        summary = env.get("GITHUB_STEP_SUMMARY")
        if summary and self.lane is not None:
            try:
                with open(summary, "a", encoding="utf-8") as fh:
                    fh.write(markdown_summary(verdict))
            except OSError:
                pass
        return True
