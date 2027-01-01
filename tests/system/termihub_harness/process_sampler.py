"""Memory and responsiveness sampling of the app under test, by PID (#4931).

MT-LOCAL-32 used to ask the operator to watch the app in the OS task manager
during an output flood. This samples the same thing: the resident memory of
the test app **and its WebView processes**, found from the app's own PID only
(never by app name — the maintainer runs the harness inside an installed
termiHub, whose processes must never be read or touched):

* **Linux** (WebKitGTK) and **Windows** (WebView2): the web and GPU processes
  are descendants of the app, so ``children(recursive=True)`` finds them.
* **macOS** (WKWebView): the ``com.apple.WebKit.*`` XPC services are children
  of launchd, not of the app. Each one's *responsible* process is the client
  that asked for it, read with ``responsibility_get_pid_responsible_for_pid``
  from libSystem (no root needed). A service counts when the app itself is
  responsible for it — or, for an unbundled debug binary that inherits its
  parent's responsibility, when it shares the app's responsible process and was
  started after the app (so an installed app's older services are excluded).

The statistics helpers are pure and unit-tested in the normal lane
(``tests/test_process_sampler.py``).
"""

from __future__ import annotations

import ctypes
import math
import statistics
import sys
import time
from dataclasses import dataclass, field
from typing import Callable, Iterable, Optional, Sequence

import psutil

#: Name prefix of macOS WebKit XPC services (WebContent, GPU, Networking).
MACOS_WEBKIT_PREFIX = "com.apple.WebKit."

_GONE = (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess)


def responsible_pid(pid: int) -> Optional[int]:
    """macOS: the PID responsible for ``pid`` (``None`` elsewhere or on error)."""
    if sys.platform != "darwin":
        return None
    try:
        lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
        func = lib.responsibility_get_pid_responsible_for_pid
    except (OSError, AttributeError):
        return None
    func.argtypes = [ctypes.c_int]
    func.restype = ctypes.c_int
    result = func(pid)
    return result if result > 0 else None


def attribute_webkit_services(
    app_pid: int,
    app_started: float,
    candidates: Iterable[tuple[int, str, float]],
    responsible: Callable[[int], Optional[int]],
) -> list[int]:
    """PIDs of the macOS WebKit services that belong to the app at ``app_pid``.

    ``candidates`` are ``(pid, name, create_time)`` triples; ``responsible``
    maps a PID to its responsible PID. Pure, so the rule is unit-tested.
    """
    app_responsible = responsible(app_pid)
    owned: list[int] = []
    for pid, name, created in candidates:
        if not name.startswith(MACOS_WEBKIT_PREFIX):
            continue
        owner = responsible(pid)
        if owner == app_pid:
            owned.append(pid)
        elif (
            owner is not None
            and app_responsible not in (None, app_pid)
            and owner == app_responsible
            and created >= app_started
        ):
            owned.append(pid)
    return owned


@dataclass(frozen=True)
class MemorySample:
    """One reading of the app's process tree."""

    at: float
    """``time.monotonic()`` of the reading."""
    rss: int
    """Summed resident set size in bytes."""
    processes: dict[int, str] = field(default_factory=dict)
    """PID → name of every process that was summed."""
    rss_by_pid: dict[int, int] = field(default_factory=dict)
    """PID → resident set size in bytes of every process that was summed."""


class ProcessTreeSampler:
    """Sum the RSS of the app at ``pid`` and its WebView processes."""

    def __init__(self, pid: int) -> None:
        self.app = psutil.Process(pid)
        self._started = self.app.create_time()

    def processes(self) -> list[psutil.Process]:
        """The app plus its WebView processes, rediscovered on every call."""
        found = [self.app]
        try:
            found.extend(self.app.children(recursive=True))
        except _GONE:
            pass
        if sys.platform == "darwin":
            known = {p.pid for p in found}
            candidates = []
            for proc in psutil.process_iter(["pid", "name", "create_time"]):
                info = proc.info
                if info["pid"] not in known and info["name"]:
                    candidates.append((info["pid"], info["name"], info["create_time"] or 0.0))
            for pid in attribute_webkit_services(
                self.app.pid, self._started, candidates, responsible_pid
            ):
                try:
                    found.append(psutil.Process(pid))
                except _GONE:
                    continue
        return found

    def sample(self) -> MemorySample:
        """Read every process's RSS now; vanished processes are skipped."""
        names: dict[int, str] = {}
        sizes: dict[int, int] = {}
        for proc in self.processes():
            try:
                rss = proc.memory_info().rss
                names[proc.pid] = proc.name()
            except _GONE:
                continue
            sizes[proc.pid] = rss
        return MemorySample(
            at=time.monotonic(), rss=sum(sizes.values()), processes=names, rss_by_pid=sizes
        )

    def webview_process_count(self) -> int:
        """How many processes besides the app itself are being summed."""
        return len(self.processes()) - 1


# ── Statistics (pure) ─────────────────────────────────────────────────────────


def describe_process_tree(pid: int, interval: float = 1.0) -> str:
    """One line per process of ``pid``'s tree, with its CPU use over ``interval``
    seconds, and the host's: whether a start hangs, spins or only starves (#6074).
    Never raises: it describes a failure that must not be masked."""
    try:
        root = psutil.Process(pid)
        procs = [root, *root.children(recursive=True)]
        psutil.cpu_percent()
        for proc in procs:
            try:
                proc.cpu_percent()
            except psutil.Error:
                pass
        time.sleep(interval)
        lines = [f"  host: {psutil.cpu_percent():.0f}% of {psutil.cpu_count()} CPUs"]
        for proc in procs:
            try:
                with proc.oneshot():
                    lines.append(
                        f"  {proc.pid} (parent {proc.ppid()}) {proc.name()}: {proc.status()}, "
                        f"{time.time() - proc.create_time():.0f}s old, "
                        f"{proc.num_threads()} threads, CPU {proc.cpu_percent():.0f}% now, "
                        f"{sum(proc.cpu_times()[:2]):.1f}s in all"
                    )
            except psutil.Error as exc:
                lines.append(f"  {proc.pid}: {exc}")
        return "\n".join(lines)
    except Exception as exc:  # noqa: BLE001 - diagnostics must never raise
        return f"  (not readable: {exc})"


def percentile(values: Sequence[float], pct: float) -> float:
    """The ``pct`` percentile (0–100) by nearest rank; ``0.0`` for no values."""
    if not values:
        return 0.0
    ordered = sorted(values)
    rank = max(1, min(len(ordered), math.ceil(pct / 100 * len(ordered))))
    return ordered[rank - 1]


def windowed_growth(
    samples: Sequence[MemorySample], *, window: float
) -> tuple[int, int, int]:
    """``(start_median, end_median, growth)`` in bytes over a sample series.

    Compares the median RSS of the first ``window`` seconds with that of the
    last ``window`` seconds, so a single GC spike or a transient allocation does
    not decide the grade. Needs samples spanning more than ``2 * window``.
    """
    if not samples:
        raise ValueError("no samples")
    first_at = samples[0].at
    last_at = samples[-1].at
    if last_at - first_at <= 2 * window:
        raise ValueError(
            f"samples span {last_at - first_at:.1f}s, need more than {2 * window:.1f}s"
        )
    head = [s.rss for s in samples if s.at - first_at <= window]
    tail = [s.rss for s in samples if last_at - s.at <= window]
    start = int(statistics.median(head))
    end = int(statistics.median(tail))
    return start, end, end - start


def graded_flood_growth(
    *, warmup_start: int, warmup_end: int, graded_start: int, graded_end: int
) -> tuple[int, int]:
    """``(baseline, growth)`` in bytes for a warm-up + graded flood pair (#10028).

    All four inputs are windowed medians from :func:`windowed_growth`. The
    baseline is the highest level the app already held before the graded
    flood: the warm-up's start, the warm-up's end or the graded flood's start.
    Growth is the graded flood's end minus that baseline.

    Why not ``graded_end - graded_start``: the warm-up is there to fill the
    WebView's high-water mark, but RSS can *fall* during it (GC or compaction
    released pages the app had held). The graded flood then starts low and
    refills memory the app had already reached, which reads as growth. One
    macOS nightly went 741 -> 563 MiB in the warm-up and 531 -> 1213 MiB in
    the graded flood: 682 MiB "growth", but only 472 MiB above anything the
    app had held before. Refilling a level that was already resident is not a
    leak, so the baseline must not sink below it.

    Why not the warm-up peak: it is a single sample, so one transient spike
    would raise the baseline and hide real growth. The windowed medians are
    robust against that.

    The bound still catches a real leak: a leak grows on every flood, so the
    warm-up does not shrink and its end is the baseline; the graded flood then
    adds the full per-flood leak on top of it.
    """
    baseline = max(warmup_start, warmup_end, graded_start)
    return baseline, graded_end - baseline


def rss_by_name(sample: MemorySample) -> dict[str, float]:
    """MiB per process name in ``sample`` (same-named processes summed), largest
    first: which process holds the memory (the app, a WebContent, the GPU)."""
    totals: dict[str, int] = {}
    for pid, rss in sample.rss_by_pid.items():
        name = sample.processes.get(pid, str(pid))
        totals[name] = totals.get(name, 0) + rss
    return {
        name: round(mib(rss), 1)
        for name, rss in sorted(totals.items(), key=lambda item: (-item[1], item[0]))
    }


def mib(value: float) -> float:
    """Bytes → MiB."""
    return value / (1024 * 1024)
