"""The product run's Raspberry Pi leg: agent, serial adapter, unplug by hub port (#470, #473).

``tests/test_product_run_raspberry_pi.py`` drives the app against the real Pi
named by ``raspberry_pi`` in ``product-run.local.json``. Everything it decides
from text (terminal rows, ``/proc/meminfo``, sysfs reads, the agent cache) lives
here as plain functions, unit-tested in the normal lane
(``tests/test_product_run_raspberry_pi_helpers.py``).

**Unplug without hands.** With ``raspberry_pi.serial_device`` set, the run
unplugs and replugs the USB-serial adapter on the Pi by disabling and enabling
the hub port it sits on (``…/<hub>-port<n>/disable``). The kernel logically
disconnects the device, and on enable re-enumerates it with a USB reset, like
a pulled cable: the tty node goes away and comes back under the same name.
(Unbinding the device from its driver is *not* the same: nothing resets the
device, so an FT232R keeps its bulk-out data toggle while the host resets its
own, and silently drops the first packet written after the "replug" whenever
an odd number went out before it, #7509.) That needs passwordless ``sudo`` on
the Pi. Before it touches anything, :class:`PiUsbReplug` resolves the device
behind the tty and its port's ``disable`` file (the device's ``port`` link
vanishes while the port is off), and refuses unless it is a single USB device
(not a hub) whose name is a plain ``<bus>-<port>`` path, whose port file is a
real hub-port ``disable`` file and whose vendor id matches what the app listed
for the port. A ``finally`` always enables the port again. ``raspberry_pi.serial_replug``
chooses: ``auto`` (default: sysfs when it is available, else ask the
operator), ``sysfs`` (fail the step when it is not) or ``manual`` (always ask).

The ssh calls are read-only towards this Mac: key auth with ``BatchMode``, the
known-hosts file only read (``StrictHostKeyChecking=yes``, no updates), never
an agent or a password.

**Serial first-bytes trace (#7440).** Before the agent is set up, the run
writes ``info,serial_trace=debug`` to the agent's ``log-filter`` on the Pi
(unless the Pi has one of its own) and removes it at the end, so the agent's
worker and session daemons log the first bytes of the serial session. On a
failed serial step the run copies the Pi's recent agent logs and the app's own
log into ``<run dir>/pi-logs/<step>/`` and records the trace lines as evidence.
"""

from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional, Sequence

#: The release asset the app downloads and deploys for a Linux aarch64 host.
PI_AGENT_ASSET = "termihub-agent-linux-arm64"

#: ``raspberry_pi.serial_replug`` values.
REPLUG_MODES = ("auto", "sysfs", "manual")

#: A USB device's sysfs name: ``<bus>-<port>[.<port>…]`` (no interface suffix).
_USB_DEVICE = re.compile(r"^\d+-\d+(?:\.\d+)*$")
#: A hub port's ``disable`` file: ``/sys/devices/…/<hub>-port<n>/disable``.
_PORT_DISABLE = re.compile(r"^/sys/devices(?:/[\w.:-]+)+/[\w.-]+-port\d+/disable$")
#: A tty device the run may resolve: ``/dev/ttyUSB0``, ``/dev/ttyACM1``.
_TTY_DEVICE = re.compile(r"^/dev/tty[A-Za-z]+[0-9]+$")
#: The hub device class (``bDeviceClass``); a hub is never unbound.
_HUB_CLASS = "09"

#: How long one ssh call to the Pi may take.
SSH_TIMEOUT = 25.0


def replug_mode(value: Any) -> str:
    """``raspberry_pi.serial_replug`` normalised; ``auto`` when unset."""
    mode = str(value or "auto").strip().lower()
    if mode not in REPLUG_MODES:
        raise ValueError(
            f"raspberry_pi.serial_replug is {value!r}; use one of {', '.join(REPLUG_MODES)}"
        )
    return mode


# ── text the steps grade ──────────────────────────────────────────────────────
def line_shown(text: str, marker: str) -> bool:
    """Whether ``marker`` is a whole line of ``text`` (output, not a typed command)."""
    return any(ln.strip() == marker for ln in (text or "").splitlines())


def occurrences(text: str, marker: str) -> int:
    """How often ``marker`` appears in ``text`` (soft-wrap joins ignored)."""
    return (text or "").count(marker) if marker else 0


#: The line a persistent agent tab writes when it reattached its own, still
#: running session (``drop.separator.resumed``, #7450) …
RESUMED_TEXT = "session resumed"
#: … and the lines that mean the reconnect started a new one instead
#: (``drop.separator.newSession`` / ``reconnectedSession`` / ``reconnectedShell``).
NEW_SESSION_TEXTS = ("new session", "new remote shell")


def resumed_marker_problems(text: str, marker: str) -> list[str]:
    """Whether a reconnected tab says its session was resumed (#7457).

    ``text`` is the tab's terminal text, ``marker`` an output line printed
    before the reconnect. The "session resumed" line must stand below that
    kept marker, and no "new session" / "new remote shell" line may show.
    """
    lines = (text or "").splitlines()
    kept = next((i for i, ln in enumerate(lines) if ln.strip() == marker), None)
    if kept is None:
        return [f"the marker line {marker!r} is gone"]
    problems: list[str] = []
    if not any(RESUMED_TEXT in ln for ln in lines[kept + 1 :]):
        problems.append(f"no {RESUMED_TEXT!r} line below the marker")
    problems += [
        f"the tab says {ln.strip()!r}"
        for ln in lines
        if any(t in ln for t in NEW_SESSION_TEXTS)
    ]
    return problems


def meminfo_total_kb(text: str) -> Optional[int]:
    """``MemTotal`` from ``/proc/meminfo`` text, in kB, or ``None``."""
    match = re.search(r"^MemTotal:\s+(\d+)\s*kB\s*$", text or "", re.MULTILINE)
    return int(match.group(1)) if match else None


def pi_memory_problems(
    stats: Mapping[str, object], pi_total_kb: Optional[int], local_total_kb: Optional[int]
) -> list[str]:
    """Whether the monitoring sample's memory total is the Pi's, not this Mac's.

    ``pi_total_kb`` is the Pi's ``MemTotal`` (read through the agent shell),
    ``local_total_kb`` this machine's. The sample must be within 2 % of the
    Pi's and, when both are known and differ by more than 10 %, clearly not
    the local machine's.
    """
    value = stats.get("memoryTotalKb")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        return [f"memoryTotalKb is {value!r}, not a real total"]
    problems: list[str] = []
    if pi_total_kb:
        if abs(value - pi_total_kb) > 0.02 * pi_total_kb:
            problems.append(
                f"memoryTotalKb {int(value)} is not the Pi's MemTotal {pi_total_kb} kB"
            )
    else:
        problems.append("the Pi's MemTotal could not be read")
    if (
        local_total_kb
        and pi_total_kb
        and abs(local_total_kb - pi_total_kb) > 0.10 * pi_total_kb
        and abs(value - local_total_kb) <= 0.02 * local_total_kb
    ):
        problems.append(f"memoryTotalKb {int(value)} is this machine's memory, not the Pi's")
    return problems


_TOP_HEADER = re.compile(r"^top - ")
_TOP_COLUMNS = re.compile(r"^\s*PID\s+USER\b")


def top_screen_problems(rows: Sequence[str], cols: int, height: int) -> list[str]:
    """What is wrong with a ``top`` screen read from the terminal's viewport.

    ``rows`` are the visible rows (right-trimmed text), ``cols`` x ``height``
    the terminal grid. A redrawn ``top`` has one ``top -`` summary line at the
    top, one ``Tasks:`` line, one ``PID USER`` column header within the first
    rows, no row wider than the grid, and process rows down to the bottom of
    the screen. A garbled redraw (old frame left behind, doubled or wrapped
    lines) breaks one of those.
    """
    problems: list[str] = []
    rows = [r.rstrip() for r in rows]
    if len(rows) != height:
        problems.append(f"{len(rows)} rows on screen, the grid has {height}")
    first = next((i for i, r in enumerate(rows) if r.strip()), None)
    if first is None:
        return problems + ["the screen is empty"]
    if not _TOP_HEADER.match(rows[first]):
        problems.append(f"the first row is {rows[first][:40]!r}, not top's summary line")
    for name, pattern in (("'top -' summary", _TOP_HEADER), ("PID USER header", _TOP_COLUMNS)):
        count = sum(1 for r in rows if pattern.match(r))
        if count != 1:
            problems.append(f"{count} {name} lines (a clean redraw has one)")
    tasks = sum(1 for r in rows if r.startswith(("Tasks:", "Threads:")))
    if tasks != 1:
        problems.append(f"{tasks} 'Tasks:' lines (a clean redraw has one)")
    wide = [i for i, r in enumerate(rows) if len(r) > cols]
    if wide:
        problems.append(f"rows {wide[:5]} are wider than the {cols}-column grid")
    header = next((i for i, r in enumerate(rows) if _TOP_COLUMNS.match(r)), None)
    if header is not None:
        if header > 10:
            problems.append(f"the PID USER header is on row {header}, below the summary area")
        below = [r for r in rows[header + 1 :] if r.strip()]
        want = max(0, height - header - 3)
        if len(below) < want:
            problems.append(
                f"{len(below)} process rows under the header; the screen has room for"
                f" {height - header - 1} (top did not fill the new size)"
            )
    return problems


def grid_changed(before: Mapping[str, Any], after: Mapping[str, Any]) -> bool:
    """Whether a ``measure_terminal`` grid (``{"cols", "rows"}``) changed size."""
    return (before.get("cols"), before.get("rows")) != (after.get("cols"), after.get("rows"))


def newest_cached_agent(home: Path, asset: str = PI_AGENT_ASSET) -> Optional[Path]:
    """The newest ``asset`` binary in the app's agent cache under ``home``.

    The app caches downloads under ``dirs::cache_dir()/termihub/agent-binaries``
    (``~/Library/Caches`` on macOS, ``~/.cache`` on Linux); the run's app has a
    scratch ``HOME``, so the cache is inside the run dir.
    """
    found = [p for p in home.rglob(asset) if p.is_file() and p.stat().st_size > 0]
    return max(found, key=lambda p: p.stat().st_mtime) if found else None


#: The name prefix of every connection the Pi walk saves on the agent
#: (``unique_name("pr-pi-…")``). Only rows with this prefix are ever deleted.
WALK_DEFINITION_PREFIX = "sys-pr-pi-"


def stale_walk_definitions(definitions: Iterable[Mapping[str, Any]]) -> list[tuple[str, str]]:
    """``(id, name)`` of the saved agent connections earlier Pi walks left (#7549).

    The walk deletes what it saved in its cleanup (#7524), but a run that died
    before it, or one from before that cleanup, leaves its rows on the agent.
    At its start the walk deletes these: only rows whose name starts with
    :data:`WALK_DEFINITION_PREFIX` and that carry an id; nothing else on the
    agent is touched.
    """
    stale: list[tuple[str, str]] = []
    for d in definitions:
        name, def_id = d.get("name"), d.get("id")
        if isinstance(name, str) and name.startswith(WALK_DEFINITION_PREFIX) and def_id:
            stale.append((str(def_id), name))
    return stale


def sha256_of_line(text: str) -> Optional[str]:
    """The hex digest of a ``sha256sum`` output line, or ``None``."""
    match = re.search(r"\b([0-9a-f]{64})\b", text or "")
    return match.group(1) if match else None


def serial_identity_problems(
    entries: Iterable[Mapping[str, Any]],
    device: str,
    *,
    vendor: str = "0403",
    product: str = "6001",
    serial: Optional[str] = None,
    require_serial: bool = True,
) -> list[str]:
    """Whether settings' ``serialDeviceMemory`` holds ``device``'s USB identity.

    The app remembers each listed port's USB ids (#6932); an entry for the
    agent host (``host`` set) must carry ``vendor`` / ``product``, a serial
    number (``require_serial``) and, when given, exactly ``serial``.
    """
    entry = next(
        (e for e in entries if isinstance(e, Mapping) and e.get("path") == device and e.get("host")),
        None,
    )
    if entry is None:
        return [f"no remembered USB identity for {device} on the agent host"]
    problems = []
    got = f"{entry.get('vendorId')}:{entry.get('productId')}"
    if got != f"{vendor}:{product}":
        problems.append(f"{device} is USB {got}, expected {vendor}:{product}")
    if require_serial and not str(entry.get("serialNumber") or "").strip():
        problems.append(f"{device} has no USB serial number")
    if serial and entry.get("serialNumber") != serial:
        problems.append(f"{device} serial is {entry.get('serialNumber')!r}, expected {serial!r}")
    return problems


# ── sysfs replug ──────────────────────────────────────────────────────────────
def ssh_argv(pi: Mapping[str, Any], command: str) -> list[str]:
    """The ssh call that runs ``command`` on the Pi (key auth, known hosts read only)."""
    key = str(pi.get("key_path") or "").strip()
    if not key:
        raise ValueError("raspberry_pi.key_path is needed to reach the Pi without a password")
    return [
        "ssh",
        "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=10",
        "-o", "StrictHostKeyChecking=yes",
        "-o", "UpdateHostKeys=no",
        "-o", "IdentitiesOnly=yes",
        "-o", "IdentityAgent=none",
        "-i", key,
        "-p", str(int(pi.get("port") or 22)),
        f"{pi['user']}@{pi['host']}",
        command,
    ]


def resolve_command(device: str) -> str:
    """The read-only shell line that names the USB device behind ``device``."""
    if not _TTY_DEVICE.match(device):
        raise ValueError(f"{device!r} is not a /dev/tty<name><n> device path")
    name = device.rsplit("/", 1)[-1]
    return (
        f"p=$(readlink -f /sys/class/tty/{name}/device) || exit 3; "
        'u=$(dirname "$(dirname "$p")"); '
        'echo "usb=$(basename "$u")"; '
        'echo "vid=$(cat "$u/idVendor" 2>/dev/null)"; '
        'echo "pid=$(cat "$u/idProduct" 2>/dev/null)"; '
        'echo "serial=$(cat "$u/serial" 2>/dev/null)"; '
        'echo "class=$(cat "$u/bDeviceClass" 2>/dev/null)"; '
        'echo "port=$(readlink -f "$u/port/disable" 2>/dev/null)"; '
        'if sudo -n true 2>/dev/null; then echo sudo=yes; else echo sudo=no; fi'
    )


def parse_resolve(output: str) -> dict[str, str]:
    """``key=value`` lines of :func:`resolve_command`'s output."""
    found: dict[str, str] = {}
    for line in (output or "").splitlines():
        key, sep, value = line.strip().partition("=")
        if sep and key in ("usb", "vid", "pid", "serial", "class", "port", "sudo"):
            found[key] = value.strip()
    return found


def replug_problem(info: Mapping[str, str], *, vendor: Optional[str] = None) -> Optional[str]:
    """Why the run must not cycle the resolved device's port, or ``None`` when it may."""
    usb = info.get("usb", "")
    if not _USB_DEVICE.match(usb):
        return f"the tty does not sit on a plain USB device (sysfs name {usb!r})"
    if info.get("class") == _HUB_CLASS:
        return f"USB device {usb} is a hub; it is never unbound"
    if not re.fullmatch(r"[0-9a-f]{4}", info.get("vid", "")):
        return f"USB device {usb} has no vendor id"
    if vendor and info.get("vid") != vendor.lower():
        return f"USB device {usb} is vendor {info.get('vid')}, not the listed {vendor}"
    if not _PORT_DISABLE.match(info.get("port", "")):
        return f"USB device {usb} has no hub port disable file ({info.get('port')!r})"
    if info.get("sudo") != "yes":
        return "passwordless sudo is not available on the Pi"
    return None


def port_command(action: str, port: str) -> str:
    """The shell line that disables or enables the hub port whose ``disable`` file is ``port``."""
    values = {"disable": "1", "enable": "0"}
    if action not in values:
        raise ValueError(f"unknown port action {action!r}")
    if not _PORT_DISABLE.match(port):
        raise ValueError(f"{port!r} is not a hub port disable file")
    return f"echo {values[action]} | sudo -n tee {port} >/dev/null"


#: Process names (``/proc/<pid>/comm``) of the agent's own session daemon.
_AGENT_COMM = re.compile(r"^termihub")


def holders_command(device: str) -> str:
    """The read-only shell line that lists the processes holding ``device`` open.

    Walks ``/proc/*/fd`` as root (``sudo -n``: the daemon of another user is
    invisible otherwise) and prints ``holder=<pid> <comm>`` per process, then
    ``mm=<state>`` for ModemManager, which probes every new USB tty with AT
    commands and reads what comes back while it does.
    """
    if not _TTY_DEVICE.match(device):
        raise ValueError(f"{device!r} is not a /dev/tty<name><n> device path")
    return (
        "sudo -n sh -c 'for f in $(find /proc/[0-9]*/fd -maxdepth 1 "
        f"-lname {device} 2>/dev/null); do p=${{f#/proc/}}; p=${{p%%/*}}; "
        "echo \"holder=$p $(cat /proc/$p/comm 2>/dev/null)\"; done'; "
        'echo "mm=$(systemctl is-active ModemManager 2>/dev/null)"'
    )


def parse_holders(output: str) -> tuple[list[tuple[str, str]], str]:
    """``(holders, modemmanager_state)`` from :func:`holders_command`'s output.

    Each holder is ``(pid, comm)``, one per process (a process with the port
    open twice is listed once).
    """
    holders: list[tuple[str, str]] = []
    mm = ""
    for line in (output or "").splitlines():
        key, sep, value = line.strip().partition("=")
        if not sep:
            continue
        if key == "holder":
            pid, _, comm = value.strip().partition(" ")
            if pid.isdigit() and (pid, comm.strip()) not in holders:
                holders.append((pid, comm.strip()))
        elif key == "mm":
            mm = value.strip()
    return holders, mm


def foreign_holders(holders: Iterable[tuple[str, str]]) -> list[str]:
    """The holders that are not the agent's session daemon, as ``comm(pid)``."""
    return [f"{comm or '?'}({pid})" for pid, comm in holders if not _AGENT_COMM.match(comm)]


@dataclass
class PiUsbReplug:
    """Unplug / replug the adapter behind ``device`` on the Pi by its hub port."""

    pi: Mapping[str, Any]
    device: str
    usb: Optional[str] = None
    info: Optional[dict[str, str]] = None
    unplugged: bool = False

    def _ssh(self, command: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ssh_argv(self.pi, command),
            capture_output=True,
            text=True,
            timeout=SSH_TIMEOUT,
            check=False,
        )

    def probe(self, *, vendor: Optional[str] = None) -> Optional[str]:
        """Resolve the device; ``None`` when unplug/replug can be automated, else why not."""
        try:
            done = self._ssh(resolve_command(self.device))
        except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
            return f"cannot reach the Pi by ssh: {exc}"
        if done.returncode != 0:
            return f"cannot resolve {self.device} on the Pi: {(done.stderr or done.stdout).strip()[:200]}"
        self.info = parse_resolve(done.stdout)
        problem = replug_problem(self.info, vendor=vendor)
        if problem is None:
            self.usb = self.info["usb"]
        return problem

    def _run(self, action: str) -> None:
        assert self.usb and self.info, "probe() first"
        done = self._ssh(port_command(action, self.info["port"]))
        if done.returncode != 0:
            raise AssertionError(
                f"port {action} of USB {self.usb} failed: {(done.stderr or done.stdout).strip()[:200]}"
            )

    def unplug(self) -> None:
        self.unplugged = True
        self._run("disable")

    def replug(self) -> None:
        self._run("enable")
        self.unplugged = False

    def holders(self) -> tuple[list[tuple[str, str]], str]:
        """Who holds the tty open now, and ModemManager's state (see :func:`holders_command`)."""
        done = self._ssh(holders_command(self.device))
        if done.returncode != 0:
            raise AssertionError(
                f"cannot list who holds {self.device}: {(done.stderr or done.stdout).strip()[:200]}"
            )
        return parse_holders(done.stdout)

    def restore(self) -> None:
        """Enable the port again if this object disabled it (best effort, for ``finally``)."""
        if self.unplugged and self.usb:
            try:
                self.replug()
            except (AssertionError, OSError, subprocess.TimeoutExpired):
                pass


# ── serial first-bytes trace + the Pi's agent logs (#7440) ───────────────────
#: The agent log filter that turns the serial first-bytes trace on. The agent
#: reads it from ``log-filter`` in its config directory at every process start
#: (the desktop starts it over ssh exec with no environment); the app gets the
#: same directive as ``TERMIHUB_FILE_LOG``.
SERIAL_TRACE_FILTER = "info,serial_trace=debug"
#: First line of a ``log-filter`` this run wrote; only such a file is removed.
TRACE_FILTER_MARK = "# written by the termiHub product run (#7440)"
#: The agent's config directory on the Pi, as a shell word.
_AGENT_CONFIG = '"${XDG_CONFIG_HOME:-$HOME/.config}/termihub-agent"'
#: How far back the collected agent logs reach.
AGENT_LOG_MINUTES = 180
#: Most trace lines a failure records as evidence.
TRACE_EVIDENCE_LINES = 40


def trace_filter_command() -> str:
    """The shell line that writes the agent's ``log-filter`` unless one exists.

    Prints ``written`` or ``kept`` (a filter of the Pi's own stays as it is).
    """
    return (
        f'd={_AGENT_CONFIG}; f="$d/log-filter"; '
        'if [ -e "$f" ]; then echo kept; else mkdir -p "$d" && '
        f"printf '%s\\n%s\\n' '{TRACE_FILTER_MARK}' '{SERIAL_TRACE_FILTER}' > \"$f\" "
        "&& echo written; fi"
    )


def trace_filter_removal_command() -> str:
    """The shell line that removes ``log-filter`` only if this run wrote it.

    Prints ``removed`` or ``left``.
    """
    return (
        f'f={_AGENT_CONFIG}/log-filter; '
        f'if [ "$(head -n 1 "$f" 2>/dev/null)" = \'{TRACE_FILTER_MARK}\' ]; '
        'then rm -f "$f" && echo removed; else echo left; fi'
    )


def agent_logs_command(minutes: int = AGENT_LOG_MINUTES) -> str:
    """The shell line that writes a tar.gz of the agent's recent log files to stdout.

    The worker (``termihub-agent-stdio-<pid>.log``), each session daemon
    (``termihub-agent-daemon-<pid>.log``) and their stderr captures, written in
    the last ``minutes``; the agent caps the directory at 20 MiB.
    """
    return (
        f"cd {_AGENT_CONFIG}/logs 2>/dev/null || exit 3; "
        f"find . -maxdepth 1 -name 'termihub-agent-*.log' -mmin -{int(minutes)} "
        "| tar czf - -T -"
    )


def save_agent_logs(archive: bytes, dest: Path) -> list[Path]:
    """Unpack :func:`agent_logs_command`'s archive into ``dest``; the files saved.

    Only plain ``termihub-agent-*.log`` members are written, under their base
    name, so a member path can never leave ``dest``.
    """
    import io
    import tarfile

    dest.mkdir(parents=True, exist_ok=True)
    saved: list[Path] = []
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        for member in tar.getmembers():
            name = Path(member.name).name
            if not (member.isfile() and name.startswith("termihub-agent-") and name.endswith(".log")):
                continue
            data = tar.extractfile(member)
            if data is None:
                continue
            target = dest / name
            target.write_bytes(data.read())
            saved.append(target)
    return saved


def serial_trace_lines(text: str) -> list[str]:
    """The serial first-bytes trace records in a log's text."""
    return [line.strip() for line in text.splitlines() if "serial_trace" in line and "point=" in line]


def pi_ssh(pi: Mapping[str, Any], command: str, *, binary: bool = False) -> subprocess.CompletedProcess:
    """Run ``command`` on the Pi (see :func:`ssh_argv`); stdout as bytes when ``binary``."""
    return subprocess.run(
        ssh_argv(pi, command),
        capture_output=True,
        text=not binary,
        timeout=SSH_TIMEOUT,
        check=False,
    )
