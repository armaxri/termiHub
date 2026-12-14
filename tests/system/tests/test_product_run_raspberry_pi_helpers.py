"""Unit tests for the Raspberry Pi and second-display product-run helpers.

``test_product_run_raspberry_pi.py`` and ``test_product_run_second_display.py``
only run by hand against real hardware, so what they decide from text and
geometry is tested here, on every PR (no app, no Pi).
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from termihub_harness.product_run import parse_inputs
from termihub_harness.product_run.raspberry_pi import (
    SERIAL_TRACE_FILTER,
    TRACE_FILTER_MARK,
    PiUsbReplug,
    agent_logs_command,
    foreign_holders,
    grid_changed,
    holders_command,
    line_shown,
    meminfo_total_kb,
    newest_cached_agent,
    occurrences,
    parse_holders,
    parse_resolve,
    stale_walk_definitions,
    pi_memory_problems,
    replug_mode,
    replug_problem,
    resolve_command,
    resumed_marker_problems,
    save_agent_logs,
    serial_identity_problems,
    serial_trace_lines,
    sha256_of_line,
    ssh_argv,
    port_command,
    top_screen_problems,
    trace_filter_command,
    trace_filter_removal_command,
)
from termihub_harness.product_run.second_display import (
    monitors_by_scale,
    on_monitor_problems,
    placement_on,
)
from termihub_harness.window_layout import Monitor, Rect, WindowGeometry

PI = {"host": "pi.local", "user": "pi", "port": 22, "key_path": "/k/id_ed25519"}


# ── config ────────────────────────────────────────────────────────────────────
def test_raspberry_pi_accepts_the_serial_keys():
    inputs = parse_inputs(
        {"raspberry_pi": {**PI, "serial_device": "/dev/ttyUSB0", "serial_replug": "sysfs"}}
    )
    assert inputs.get("raspberry_pi")["serial_device"] == "/dev/ttyUSB0"


@pytest.mark.parametrize("value,mode", [(None, "auto"), ("", "auto"), ("SysFS", "sysfs"),
                                         ("manual", "manual")])
def test_replug_mode(value, mode):
    assert replug_mode(value) == mode


def test_replug_mode_rejects_unknown():
    with pytest.raises(ValueError, match="serial_replug"):
        replug_mode("usbip")


# ── text grades ───────────────────────────────────────────────────────────────
def test_occurrences_counts_a_doubled_echo():
    assert occurrences("$ \nhello123\n", "hello123") == 1
    assert occurrences("hello123hello123\n", "hello123") == 2
    assert occurrences("anything", "") == 0


def test_meminfo_total():
    assert meminfo_total_kb("MemTotal:        8245232 kB\nMemFree: 1 kB\n") == 8245232
    assert meminfo_total_kb("nothing") is None


def test_pi_memory_is_the_pis_not_the_macs():
    pi, mac = 8_245_232, 33_554_432
    assert pi_memory_problems({"memoryTotalKb": 8_245_000}, pi, mac) == []
    problems = pi_memory_problems({"memoryTotalKb": mac}, pi, mac)
    assert any("not the Pi's" in p for p in problems)
    assert any("this machine's" in p for p in problems)
    assert pi_memory_problems({"memoryTotalKb": 0}, pi, mac)
    assert pi_memory_problems({"memoryTotalKb": pi}, None, mac) == [
        "the Pi's MemTotal could not be read"
    ]


def _top(height: int, cols: int = 80, *, header_rows: int = 7) -> list[str]:
    rows = [
        "top - 12:00:01 up 3 days,  1 user,  load average: 0.10, 0.20, 0.30",
        "Tasks: 180 total,   1 running, 179 sleeping,   0 stopped,   0 zombie",
        "%Cpu(s):  1.0 us,  0.5 sy,  0.0 ni, 98.5 id",
        "MiB Mem :   7943.1 total,   6000.0 free",
        "MiB Swap:    200.0 total,    200.0 free",
        "",
        "    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND",
    ][:header_rows]
    rows += [f"{1000 + i:7d} arne      20   0   10000   4000   3000 S   0.0   0.1   0:00.01 bash"
             for i in range(height - len(rows))]
    return [r[:cols] for r in rows]


def test_top_clean_screen_has_no_problems():
    assert top_screen_problems(_top(30), 80, 30) == []


def test_top_flags_a_doubled_header_and_short_fill():
    rows = _top(30)
    rows[20] = rows[0]  # an old frame's summary line left behind
    problems = top_screen_problems(rows, 80, 30)
    assert any("'top -' summary" in p for p in problems)
    short = _top(30)[:12] + [""] * 18
    assert any("process rows" in p for p in top_screen_problems(short, 80, 30))


def test_top_flags_rows_wider_than_the_grid_and_wrong_height():
    rows = _top(24)
    rows[10] = rows[10] + " --some-long-argument" * 4  # a row the old, wider grid left
    problems = top_screen_problems(rows, 80, 24)
    assert any("wider than" in p for p in problems)
    assert any("rows on screen" in p for p in top_screen_problems(_top(20), 80, 24))
    assert top_screen_problems([""] * 5, 80, 5) == ["the screen is empty"]


def test_grid_changed():
    assert grid_changed({"cols": 80, "rows": 24}, {"cols": 60, "rows": 24})
    assert not grid_changed({"cols": 80, "rows": 24}, {"cols": 80, "rows": 24})


def test_sha256_of_line():
    digest = "a" * 64
    assert sha256_of_line(f"{digest}  /home/pi/.local/bin/termihub-agent") == digest
    assert sha256_of_line("sha256sum: no such file") is None


def test_newest_cached_agent(tmp_path: Path):
    assert newest_cached_agent(tmp_path) is None
    old = tmp_path / "Library/Caches/termihub/agent-binaries/v1/termihub-agent-linux-arm64"
    new = tmp_path / "Library/Caches/termihub/agent-binaries/branch-develop/termihub-agent-linux-arm64"
    for path, stamp in ((old, 1000), (new, 2000)):
        path.parent.mkdir(parents=True)
        path.write_bytes(b"elf")
        os.utime(path, (stamp, stamp))
    assert newest_cached_agent(tmp_path) == new


def test_serial_identity():
    entries = [{"path": "/dev/ttyUSB0", "host": "pi", "vendorId": "0403", "productId": "6001",
                "serialNumber": "AB5Y7R0A"}]
    assert serial_identity_problems(entries, "/dev/ttyUSB0", serial="AB5Y7R0A") == []
    assert serial_identity_problems(entries, "/dev/ttyUSB1")
    local = [{**entries[0], "host": None}]
    assert serial_identity_problems(local, "/dev/ttyUSB0")  # not the agent host's
    no_serial = [{**entries[0], "serialNumber": ""}]
    assert serial_identity_problems(no_serial, "/dev/ttyUSB0") == ["/dev/ttyUSB0 has no USB serial number"]
    assert serial_identity_problems(no_serial, "/dev/ttyUSB0", require_serial=False) == []
    other = [{**entries[0], "vendorId": "10c4", "productId": "ea60"}]
    assert serial_identity_problems(other, "/dev/ttyUSB0")


# ── sysfs replug ──────────────────────────────────────────────────────────────
def test_ssh_argv_is_batch_key_only_and_read_only_on_known_hosts():
    argv = ssh_argv(PI, "true")
    joined = " ".join(argv)
    for option in ("BatchMode=yes", "StrictHostKeyChecking=yes", "UpdateHostKeys=no",
                   "IdentitiesOnly=yes", "IdentityAgent=none"):
        assert option in joined
    assert argv[-2:] == ["pi@pi.local", "true"]
    with pytest.raises(ValueError):
        ssh_argv({**PI, "key_path": ""}, "true")


@pytest.mark.parametrize("bad", ["/dev/ttyUSB0; reboot", "ttyUSB0", "/dev/../etc/passwd", "/dev/sda"])
def test_resolve_command_refuses_odd_devices(bad):
    with pytest.raises(ValueError):
        resolve_command(bad)


def test_resolve_command_reads_sysfs_only():
    command = resolve_command("/dev/ttyUSB0")
    assert "/sys/class/tty/ttyUSB0/device" in command
    assert "unbind" not in command and " bind" not in command and "tee" not in command


def test_resolve_command_names_the_hub_port():
    # The device's own sysfs entry (and its `port` link) goes away once the
    # port is disabled, so the port's `disable` file is resolved up front.
    assert 'readlink -f "$u/port/disable"' in resolve_command("/dev/ttyUSB0")


PORT = "/sys/devices/platform/axi/1000120000.pcie/1f00300000.usb/xhci-hcd.1/usb3/3-0:1.0/usb3-port1/disable"
RESOLVED = f"usb=3-1\nvid=0403\npid=6001\nserial=AB5Y7R0A\nclass=00\nport={PORT}\nsudo=yes\n"


def test_parse_resolve_and_allow():
    info = parse_resolve(RESOLVED)
    assert info == {"usb": "3-1", "vid": "0403", "pid": "6001", "serial": "AB5Y7R0A",
                    "class": "00", "port": PORT, "sudo": "yes"}
    assert replug_problem(info) is None
    assert replug_problem(info, vendor="0403") is None


@pytest.mark.parametrize(
    "change,needle",
    [({"usb": "3-1:1.0"}, "plain USB device"), ({"usb": "usb3"}, "plain USB device"),
     ({"class": "09"}, "hub"), ({"vid": ""}, "vendor id"), ({"sudo": "no"}, "sudo"),
     ({"port": ""}, "hub port"), ({"port": "/sys/bus/usb/drivers/usb/unbind"}, "hub port"),
     ({"port": PORT + "; reboot"}, "hub port")],
)
def test_replug_refusals(change, needle):
    info = {**parse_resolve(RESOLVED), **change}
    assert needle in (replug_problem(info) or "")


def test_replug_refuses_another_vendor():
    assert "not the listed" in replug_problem(parse_resolve(RESOLVED), vendor="10c4")


def test_port_command_disables_and_enables_the_hub_port():
    # #7509: a hub-port disable/enable re-enumerates the adapter with a USB
    # reset, like a pulled cable. A driver unbind/bind does not reset it, and
    # the FT232R then drops the first packet written after the "replug".
    assert port_command("disable", PORT) == f"echo 1 | sudo -n tee {PORT} >/dev/null"
    assert port_command("enable", PORT) == f"echo 0 | sudo -n tee {PORT} >/dev/null"
    with pytest.raises(ValueError):
        port_command("unbind", PORT)
    with pytest.raises(ValueError):
        port_command("disable", "/sys/bus/usb/drivers/usb/unbind")
    with pytest.raises(ValueError):
        port_command("enable", PORT + "; reboot")


def _fake_run(outputs: list[str], calls: list[list[str]]):
    def run(argv, **_kwargs):
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0, stdout=outputs.pop(0) if outputs else "", stderr="")

    return run


def test_pi_usb_replug_disables_enables_the_port_and_restores(monkeypatch):
    calls: list[list[str]] = []
    monkeypatch.setattr(subprocess, "run", _fake_run([RESOLVED], calls))
    replug = PiUsbReplug(PI, "/dev/ttyUSB0")
    assert replug.probe(vendor="0403") is None and replug.usb == "3-1"
    replug.unplug()
    assert calls[-1][-1] == f"echo 1 | sudo -n tee {PORT} >/dev/null"
    replug.restore()  # a step failed while unplugged: enable the port again
    assert calls[-1][-1] == f"echo 0 | sudo -n tee {PORT} >/dev/null"
    count = len(calls)
    replug.restore()  # nothing to undo
    assert len(calls) == count


def test_pi_usb_replug_probe_reports_why_not(monkeypatch):
    calls: list[list[str]] = []
    monkeypatch.setattr(subprocess, "run", _fake_run([RESOLVED.replace("sudo=yes", "sudo=no")], calls))
    replug = PiUsbReplug(PI, "/dev/ttyUSB0")
    assert "sudo" in (replug.probe() or "")
    assert replug.usb is None
    with pytest.raises(AssertionError):
        replug.unplug()


# ── second display ────────────────────────────────────────────────────────────
RETINA = Monitor(Rect(0, 38, 3024, 1890), 2.0)
LG = Monitor(Rect(3024, 0, 2560, 1440), 1.0)


def _geometry(outer: Rect, scale: float) -> WindowGeometry:
    return WindowGeometry("main", scale, outer, outer, (RETINA, LG))


def test_monitors_by_scale_orders_low_first_and_needs_two():
    assert monitors_by_scale([RETINA, LG]) == [LG, RETINA]
    assert monitors_by_scale([RETINA]) == [RETINA]
    twin = Monitor(Rect(-1920, 0, 1920, 1080), 1.0)
    assert monitors_by_scale([twin, LG, RETINA]) == [LG, RETINA]  # the wider 1x one


def test_placement_and_arrival():
    window = Rect(100, 100, 1600, 1000)
    x, y = placement_on(LG, window)
    assert (x, y) == (3024 + 80, 80)
    placed = Rect(x, y, window.width, window.height)
    assert on_monitor_problems(_geometry(placed, 1.0), LG, 1.0) == []
    problems = on_monitor_problems(_geometry(window, 2.0), LG, 2.0)
    assert len(problems) == 3
    big = Rect(0, 0, 3000, 1500)
    assert placement_on(LG, big) == (3024, 0)  # no room for the margin


# ── shell readiness, port holders ─────────────────────────────────────────────
def test_resumed_marker_problems_wants_the_resumed_line_below_the_marker():
    marker = "PR_PI_PERSIST_1"
    kept = f"$ echo {marker}; echo $$\n{marker}\n4242\n— disconnected by you 10:00:00 —\n"
    resumed = kept + "— reconnected 10:00:05 — session resumed —\n$ "
    assert resumed_marker_problems(resumed, marker) == []
    assert resumed_marker_problems(kept, marker) == ["no 'session resumed' line below the marker"]
    early = f"— reconnected 09:59:00 — session resumed —\n{marker}\n"
    assert resumed_marker_problems(early, marker) == [
        "no 'session resumed' line below the marker"
    ]
    assert resumed_marker_problems("— session resumed —\n", marker) == [
        f"the marker line {marker!r} is gone"
    ]


def test_resumed_marker_problems_fails_on_a_new_session_line():
    marker = "PR_PI_PERSIST_1"
    for line in (
        "— new session 10:00:05 —",
        "— reconnected 10:00:05 — new session; running programs were lost",
        "— reconnected 10:00:05 — new remote shell; running programs were lost",
    ):
        text = f"{marker}\n— reconnected 10:00:04 — session resumed —\n{line}\n"
        assert resumed_marker_problems(text, marker) == [f"the tab says {line!r}"]


def test_line_shown_matches_output_lines_only():
    text = "$ echo PR_PI_RE''ADY_3\nPR_PI_READY_3\n$ "
    assert line_shown(text, "PR_PI_READY_3")
    # The typed command (split by '') and a swallowed first key never count.
    assert not line_shown("$ echo PR_PI_RE''ADY_3\nzsh: command not found: cho", "PR_PI_READY_3")
    assert not line_shown("", "PR_PI_READY_3")


def test_holders_command_reads_proc_only_and_refuses_odd_devices():
    cmd = holders_command("/dev/ttyUSB0")
    assert "-lname /dev/ttyUSB0" in cmd and "systemctl is-active ModemManager" in cmd
    assert "unbind" not in cmd and "tee" not in cmd
    with pytest.raises(ValueError):
        holders_command("/dev/ttyUSB0; reboot")


def test_parse_holders_and_foreign():
    out = (
        "holder=6877 termihub-agent\nholder=6877 termihub-agent\n"
        "holder=911 ModemManager\nnoise\nmm=active\n"
    )
    holders, mm = parse_holders(out)
    assert holders == [("6877", "termihub-agent"), ("911", "ModemManager")]
    assert mm == "active"
    assert foreign_holders(holders) == ["ModemManager(911)"]
    assert foreign_holders([("6877", "termihub-agent")]) == []
    assert parse_holders("mm=inactive") == ([], "inactive")


def test_pi_usb_replug_lists_holders(monkeypatch):
    calls: list[list[str]] = []
    monkeypatch.setattr(subprocess, "run", _fake_run(["holder=7 termihub-agent\nmm=inactive\n"], calls))
    replug = PiUsbReplug(PI, "/dev/ttyUSB0")
    assert replug.holders() == ([("7", "termihub-agent")], "inactive")
    assert calls[-1][-1] == holders_command("/dev/ttyUSB0")


# ── serial first-bytes trace + the Pi's agent logs (#7440) ───────────────────
def _sh(command: str, home: Path) -> subprocess.CompletedProcess:
    """Run a Pi shell line here, non-interactively, against a scratch HOME."""
    env = {"HOME": str(home), "XDG_CONFIG_HOME": str(home / "cfg"), "PATH": os.environ["PATH"]}
    return subprocess.run(["sh", "-c", command], capture_output=True, env=env, timeout=30, check=False)


@pytest.mark.skipif(os.name == "nt", reason="the Pi's shell lines run under a POSIX sh")
def test_trace_filter_is_written_once_and_removed_only_when_ours(tmp_path):
    filt = tmp_path / "cfg" / "termihub-agent" / "log-filter"
    assert _sh(trace_filter_command(), tmp_path).stdout.decode().strip() == "written"
    assert filt.read_text().splitlines() == [TRACE_FILTER_MARK, SERIAL_TRACE_FILTER]
    # A second run keeps the file it finds.
    assert _sh(trace_filter_command(), tmp_path).stdout.decode().strip() == "kept"
    assert _sh(trace_filter_removal_command(), tmp_path).stdout.decode().strip() == "removed"
    assert not filt.exists()
    # The Pi's own filter is neither replaced nor removed.
    filt.write_text("debug\n")
    assert _sh(trace_filter_command(), tmp_path).stdout.decode().strip() == "kept"
    assert _sh(trace_filter_removal_command(), tmp_path).stdout.decode().strip() == "left"
    assert filt.read_text() == "debug\n"


@pytest.mark.skipif(os.name == "nt", reason="the Pi's shell lines run under a POSIX sh")
def test_agent_logs_are_archived_and_saved_by_base_name(tmp_path):
    logs = tmp_path / "cfg" / "termihub-agent" / "logs"
    logs.mkdir(parents=True)
    (logs / "termihub-agent-daemon-42.log").write_text(
        'x DEBUG serial_trace: serial first bytes point="daemon.input" bytes=hi\\r\nother\n'
    )
    (logs / "termihub-agent-stdio-41.log").write_text("worker\n")
    (logs / "unrelated.txt").write_text("no\n")
    done = _sh(agent_logs_command(), tmp_path)
    assert done.returncode == 0, done.stderr
    saved = save_agent_logs(done.stdout, tmp_path / "out")
    assert sorted(p.name for p in saved) == [
        "termihub-agent-daemon-42.log",
        "termihub-agent-stdio-41.log",
    ]
    text = (tmp_path / "out" / "termihub-agent-daemon-42.log").read_text()
    assert serial_trace_lines(text) == [
        'x DEBUG serial_trace: serial first bytes point="daemon.input" bytes=hi\\r'
    ]


@pytest.mark.skipif(os.name == "nt", reason="the Pi's shell lines run under a POSIX sh")
def test_agent_logs_command_fails_without_a_log_dir(tmp_path):
    assert _sh(agent_logs_command(), tmp_path).returncode == 3


def test_saved_agent_logs_never_leave_the_destination(tmp_path):
    import io
    import tarfile

    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name in ("../../termihub-agent-evil.log", "./notes.txt", "termihub-agent-ok.log"):
            data = b"line\n"
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    saved = save_agent_logs(buf.getvalue(), tmp_path / "out")
    assert sorted(p.name for p in saved) == ["termihub-agent-evil.log", "termihub-agent-ok.log"]
    assert all(p.parent == tmp_path / "out" for p in saved)
    assert not (tmp_path / "termihub-agent-evil.log").exists()


def test_stale_walk_definitions_selects_only_the_walk_prefix():
    definitions = [
        {"id": "a", "name": "sys-pr-pi-persist-1a2b3c4d"},
        {"id": "b", "name": "sys-pr-pi-serial-5e6f7a8b"},
        {"id": "c", "name": "My Pi shell"},
        {"id": "d", "name": "sys-pr-local-1234"},
        {"id": "e", "name": "prefix sys-pr-pi-later"},
        {"id": "f", "name": "SYS-PR-PI-upper"},
        {"id": "g", "name": "sys-pr-pi"},
        {"name": "sys-pr-pi-no-id"},
        {"id": "h"},
        {"id": "i", "name": None},
    ]
    assert stale_walk_definitions(definitions) == [
        ("a", "sys-pr-pi-persist-1a2b3c4d"),
        ("b", "sys-pr-pi-serial-5e6f7a8b"),
    ]


def test_stale_walk_definitions_empty():
    assert stale_walk_definitions([]) == []
    assert stale_walk_definitions([{"id": "x", "name": "work"}]) == []
