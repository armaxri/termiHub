"""Product run: the remote agent and its serial adapter on a real Raspberry Pi (#470, #473).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Replaces the hands-on wizard of 2026-12-11: every check is
a recorded step with a window capture and an ``expect`` line for the UI review.
The walk reuses ``test_real_hardware.py``'s real-host and agent-serial logic,
but asserts through the test bridge instead of asking the operator.

Gated on ``raspberry_pi`` in ``product-run.local.json`` (host, user,
``key_path``: the deploy runs with key auth, no password to type); the serial
steps also on ``raspberry_pi.serial_device`` (a USB-serial adapter on the Pi
with TX and RX bridged). Missing input: the steps are *not tested*.

Steps: forced fresh **agent setup** (host key trusted, Linux aarch64 detected,
installed, connected); a **shell** (``uname -m``); the deployed binary is the
app's cached download (SHA-256), an aarch64 ELF, static, runs; the **file
browser** lists the Pi's home; **monitoring** shows the Pi's figures; **top**
redraws cleanly after two window resizes; a **background session** survives an
agent disconnect + reconnect (marker and shell PID kept); the **serial port
list** names the FT232R with its USB identity; the **loopback** echoes once;
**unplug** shows the waiting strip, **replug** reconnects in place and keeps
the scrollback (#7394), **Stop reconnecting** stays stopped after a replug.

Unplug and replug run without hands when the Pi allows it: the adapter's USB
device is unbound and bound in sysfs over ssh (passwordless ``sudo`` on the Pi,
:mod:`termihub_harness.product_run.raspberry_pi`); otherwise the operator is
asked (attended steps; *not tested* under ``--unattended``).

Leaves the freshly deployed agent installed on the Pi (that is the point of
#470); the background shell it starts is exited again.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import (
    AgentUi,
    ConnectionsUi,
    FilesUi,
    MonitoringUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.bridge import BridgeError
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.raspberry_pi import (
    SERIAL_TRACE_FILTER,
    TRACE_EVIDENCE_LINES,
    PiUsbReplug,
    agent_logs_command,
    grid_changed,
    meminfo_total_kb,
    newest_cached_agent,
    foreign_holders,
    occurrences,
    pi_memory_problems,
    pi_ssh,
    replug_mode,
    resumed_marker_problems,
    save_agent_logs,
    serial_identity_problems,
    serial_trace_lines,
    sha256_of_line,
    stale_walk_definitions,
    top_screen_problems,
    trace_filter_command,
    trace_filter_removal_command,
)
from termihub_harness.product_run.raspberry_pi_ui import STOP_RECONNECTING, PORT_FIELD, PiPhaseUi
from termihub_harness.real_host import (
    POSIX_DEFAULT_AGENT_PATH,
    elf_arch_problem,
    monitoring_chip_problems,
    monitoring_stats_problems,
    parse_agent_version,
    static_link_problem,
)
from termihub_harness.ui.agent import SETUP_DEADLINE, setup_tab_end

pytestmark = [
    pytest.mark.product_run,
    pytest.mark.hands_on("pi"),  # #7639
    pytest.mark.integration,
    pytest.mark.skipif(sys.platform.startswith("win"), reason="the Pi leg runs from macOS/Linux"),
]

#: Detection and every connect cross the LAN; the first one may also wait for
#: the macOS "find devices on your local network" permission click.
LAN_TIMEOUT = 180.0
#: How long a replugged adapter may take to be reopened, and how long a
#: stopped tab is watched for a reconnect it must not make.
REPLUG_TIMEOUT = 30.0
STOPPED_WATCH = 8.0
#: The ended tab's Reconnect button (view-mode banner after a user disconnect).
RECONNECT_BUTTON = "terminal-view-mode-reconnect-btn"
#: The agent row's Refresh (re-lists its sessions).
AGENT_REFRESH = "context-agent-refresh"
#: How long a replugged adapter may be held by another program (ModemManager
#: probes a new USB tty for a few seconds), and how long it must then stay ours.
PORT_QUIET_TIMEOUT = 20.0
PORT_QUIET_FOR = 1.0


def _local_memory_kb() -> Optional[int]:
    try:
        return int(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") // 1024)
    except (ValueError, OSError, AttributeError):
        return None


class TestProductRunRaspberryPi(
    ProductRunUi,
    PiPhaseUi,
    AgentUi,
    MonitoringUi,
    FilesUi,
    SettingsUi,
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    SystemTest,
):
    phase = "Raspberry Pi"
    request_timeout = 90.0

    name = unique_name("pr-pi-agent")
    state: dict[str, Any] = {}

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        # The app's half of the serial first-bytes trace (#7440): its
        # `termihub.log` gets the desktop hop's records.
        return {**super().extra_app_env(request), "TERMIHUB_FILE_LOG": SERIAL_TRACE_FILTER}

    # ── inputs ───────────────────────────────────────────────────────────────
    def _pi(self) -> dict[str, Any]:
        """The Pi input, or skip the step (not tested) saying what is missing."""
        pi = self.inputs.get("raspberry_pi")
        if pi is None:
            raise pytest.skip.Exception(self.inputs.missing("raspberry_pi") or "no input")
        if not str(pi.get("key_path") or "").strip():
            raise pytest.skip.Exception(
                "raspberry_pi.key_path not given (the unattended deploy runs with key auth)"
            )
        return dict(pi)

    def _device(self) -> str:
        device = str(self._pi().get("serial_device") or "").strip()
        if not device:
            raise pytest.skip.Exception("no raspberry_pi.serial_device in the run's input")
        return device

    def _shell_tab(self) -> str:
        return str(self.state["shell_tab"])

    # ── 1. forced fresh setup ────────────────────────────────────────────────
    def test_00_deploy(self):
        with self.step(
            "pi.agent.setup",
            "Set up agent on the Pi: host key trusted, Linux aarch64 detected, agent installed",
            expect="the agent's setup tab with the 'Agent installed' strip",
        ):
            pi = self._pi()
            self._enable_serial_trace(pi)
            self.create_remote_agent(
                self.name, host=str(pi["host"]), port=int(pi.get("port") or 22),
                username=str(pi["user"]), auth_method="key", key_path=str(pi["key_path"]),
                description="Raspberry Pi (product run)",
            )
            self.open_agent_setup(self.name)
            trusted: list[str] = []

            def ready() -> bool:
                shown = self.accept_pi_hostkey()
                if shown:
                    trusted.append(shown)
                    return False
                return self.setup_ready()

            self.wait(ready, timeout=LAN_TIMEOUT, what="the setup form after arch detection")
            self.evidence(f"host key trusted: {trusted or 'already known'}")
            build = self.driver.get_attribute(self.SETUP_ARCH, "data-value")
            source = next(
                (s for s in ("branch", "github", "local")
                 if self.driver.get_attribute(f"agent-setup-source-{s}", "data-state") == "checked"),
                "?",
            )
            self.evidence(f"detected build {build!r}; binary source {source!r}")
            self.open_setup_details()
            self.shot(label="wizard", expect=self.SETUP_ARCH)
            assert build == "linux-arm64", f"the wizard picked {build!r}, not linux-arm64"
            self.submit_agent_setup()

            def ended() -> Optional[str]:
                self.accept_pi_hostkey()
                if self.driver.exists("agent-setup-error"):
                    raise AssertionError(f"setup error: {self.driver.get_text('agent-setup-error')}")
                if not self.driver.exists("agent-setup-tab-strip"):
                    return None
                return setup_tab_end(
                    self.driver.get_attribute("terminal-disconnect-overlay", "data-variant")
                )

            variant = self.wait(ended, timeout=SETUP_DEADLINE, interval=2.0, what="the setup to end")
            self.evidence(f"setup ended {variant!r}")
            assert variant == "agent-setup-installed", f"the setup ended {variant!r}"
        with self.step(
            "pi.agent.connect",
            "The freshly installed agent connects without a password and reports its shells",
            expect="the Pi agent row connected (green dot), listing its shells",
        ):
            self.require("pi.agent.setup")
            self.driver.click("agent-setup-tab-close-btn")
            if self.agent_connection_state(self.name) not in ("connected", "connecting"):
                self.connect_agent(self.name)
            agent = self.wait_agent_connected(self.name, timeout=LAN_TIMEOUT)
            caps = agent.get("capabilities") or {}
            # Sessions that were on the Pi before the walk; the cleanup leaves them alone.
            self.state["sessions_before"] = {
                s.get("sessionId") for s in self.agent_sessions(agent["id"])
            }
            self.state["reported_version"] = caps.get("agentVersion")
            self._delete_stale_definitions(agent["id"])
            self.evidence(f"agentVersion {caps.get('agentVersion')}; "
                          f"shells {self.agent_available_shells(self.name)}")
            assert self.agent_available_shells(self.name), "the agent reported no shells"

    # ── 2. shell + the deployed binary ───────────────────────────────────────
    def test_10_shell_and_binary(self):
        with self.step(
            "pi.agent.shell",
            "A shell on the Pi agent: uname -m prints aarch64",
            expect="an agent shell tab on the Pi showing 'aarch64'",
        ):
            self.require("pi.agent.connect")
            before = set(self.tab_ids())
            self.new_shell_session(self.name)
            tab = self.wait(lambda: next(iter(set(self.tab_ids()) - before), None),
                            what="the agent shell tab")
            self.state["shell_tab"] = tab
            arch = self.shell_output(tab, "uname -m").strip()
            self.evidence(f"uname -m: {arch!r}")
            assert arch == "aarch64", f"uname -m printed {arch!r}"
        with self.step(
            "pi.agent.binary",
            "The Pi runs the agent the app downloaded: same SHA-256 as the app's cache, "
            "aarch64 ELF, statically linked, --version matches what it reported",
            expect="the agent shell tab with the checksum and version lines",
        ):
            self.require("pi.agent.shell")
            tab = self._shell_tab()
            cached = newest_cached_agent(self.profile_home)
            assert cached is not None, f"no cached linux-arm64 agent under {self.profile_home}"
            want = hashlib.sha256(cached.read_bytes()).hexdigest()
            agent = self.find_agent(self.name) or {}
            path = (agent.get("config") or {}).get("agentPath") or POSIX_DEFAULT_AGENT_PATH
            path = f'"$HOME/{path[2:]}"' if path.startswith("~/") else f'"{path}"'
            got = sha256_of_line(self.shell_output(tab, f"sha256sum {path}"))
            self.evidence(f"cache {cached.name} {want}; Pi {path} {got}")
            assert got == want, "the Pi's agent is not the binary the app cached (not redeployed?)"
            problem = elf_arch_problem("aarch64", self.shell_output(tab, f"od -An -tx1 -N20 {path}"))
            assert problem is None, problem
            problem = static_link_problem(
                self.shell_output(tab, f"ldd {path} 2>&1"),
                self.shell_output(tab, f"file -bL {path} 2>&1"),
            )
            assert problem is None, problem
            version = parse_agent_version(self.shell_output(tab, f"{path} --version 2>&1"))
            self.evidence(f"--version {version}; reported {self.state.get('reported_version')}")
            assert version, "the deployed agent prints no version"
            reported = self.state.get("reported_version")
            assert not reported or version == reported, f"{version} != reported {reported}"

    # ── 3. file browser ──────────────────────────────────────────────────────
    def test_20_files(self):
        with self.step(
            "pi.agent.files",
            "The file browser lists the Pi's home through the agent (not this Mac's)",
            expect="the Files sidebar beside the Pi shell, listing /home/<user>",
        ):
            self.require("pi.agent.shell")
            tab = self._shell_tab()
            home = self.shell_output(tab, "cd ~ && pwd").strip()
            entry = self.shell_output(tab, "ls -1 ~ | head -1").strip()
            self.switch_to_tab(tab)
            self.switch_to_files_sidebar()
            try:
                path = self.wait_for_path_contains(home.rstrip("/").rsplit("/", 1)[-1], timeout=60.0)
                self.evidence(f"Pi home {home!r}; browser path {path!r}; first entry {entry!r}")
                local = os.path.expanduser("~")
                assert not path.startswith(local), f"the browser shows this machine's {path!r}"
                if entry:
                    self.wait_for_file_row(entry, timeout=30.0)
                    self.clear_entry_filter()
                self.shot()
            finally:
                # The later steps open the agent row's menu, which lives in Connections.
                self.switch_to_connections_sidebar()

    # ── 4. monitoring ────────────────────────────────────────────────────────
    def test_30_monitoring(self):
        with self.step(
            "pi.agent.monitoring",
            "The status bar shows the Pi's CPU, memory and disk: plausible and not this Mac's",
            expect="the Pi shell tab with CPU, Mem and Disk chips in the status bar",
        ):
            self.require("pi.agent.shell")
            tab = self._shell_tab()
            pi_mem = meminfo_total_kb(self.shell_output(tab, "grep MemTotal /proc/meminfo"))
            self.switch_to_tab(tab)
            chips = self.wait_for_monitoring_stats(timeout=60.0)
            stats = self.wait(lambda: self.monitor_sample(tab), timeout=60.0,
                              what="a monitoring sample")
            self.evidence(f"chips {chips}; Pi MemTotal {pi_mem} kB; sample memoryTotalKb "
                          f"{stats.get('memoryTotalKb')}, diskTotalKb {stats.get('diskTotalKb')}")
            problems = monitoring_chip_problems(chips) + monitoring_stats_problems(stats)
            problems += pi_memory_problems(stats, pi_mem, _local_memory_kb())
            assert not problems, problems

    # ── 5. top after a resize ────────────────────────────────────────────────
    def _wait_top(self, tab: str, before: Optional[dict[str, int]], what: str) -> dict[str, int]:
        last: list[str] = []

        def clean() -> Optional[dict[str, int]]:
            nonlocal last
            grid = self.grid(tab)
            if before is not None and not grid_changed(before, grid):
                last = [f"grid still {grid}"]
                return None
            last = top_screen_problems(self.visible_rows(tab), grid["cols"], grid["rows"])
            return grid if not last else None

        try:
            return self.wait(clean, timeout=20.0, interval=0.5, what=what)
        except AssertionError as exc:
            raise AssertionError(f"{exc}: {'; '.join(last)}") from None

    def test_40_top_resize(self):
        with self.step(
            "pi.agent.top-resize",
            "top redraws to the new size after the window shrinks and grows again",
            expect="the Pi shell running top, filling the terminal with intact header lines",
        ):
            self.require("pi.agent.shell")
            tab = self._shell_tab()
            geometry = self.driver.window_geometry()
            scale = float(geometry.get("scaleFactor") or 1.0)
            width = geometry["inner"]["width"] / scale
            height = geometry["inner"]["height"] / scale
            self.switch_to_tab(tab)
            self.driver.terminal_input("top -d 1", tab_id=tab)
            try:
                grid = self._wait_top(tab, None, "top to draw")
                self.shot(label="before")
                for label, size in (("smaller", (max(700, width * 0.6), max(460, height * 0.6))),
                                    ("larger", (width, height))):
                    self.driver.resize_window(*size)
                    after = self._wait_top(tab, grid, f"top to redraw {label}")
                    self.evidence(f"{label} {size[0]:.0f}x{size[1]:.0f}: grid {grid} -> {after}")
                    self.shot(label=label)
                    grid = after
            finally:
                self.driver.terminal_input("q", tab_id=tab)
                self.driver.resize_window(width, height)

    # ── 6. background session across a reconnect ─────────────────────────────
    def test_50_persistent(self):
        marker = f"PR_PI_PERSIST_{int(time.time())}"
        with self.step(
            "pi.agent.persist",
            "A background session on the agent runs a shell that prints a marker",
            expect="the background session's tab on the Pi showing the marker line",
        ):
            self.require("pi.agent.connect")
            self.switch_to_connections_sidebar()
            agent_id = self.require_agent(self.name)["id"]
            name = unique_name("pr-pi-persist")
            definition = self.create_agent_definition(self.name, name, persistent=True)
            self.state["persist"] = (definition["id"], name)
            self.open_persistent_definition(definition["id"])
            self.wait_persistent_running(agent_id, definition["id"], timeout=60.0)
            tab = self.tab_id_of(name)
            self.state["persist_tab"] = tab
            self.state["persist_pid"] = self.shell_output(tab, f"echo {marker}; echo $$").split()[-1]
            self.evidence(f"{name}: shell PID {self.state['persist_pid']}")
        with self.step(
            "pi.agent.persist-reconnect",
            "Disconnect and reconnect the agent: the background session is the same shell, "
            "its marker line still on screen",
            expect="the background session's tab after the reconnect, the earlier marker line shown",
        ):
            self.require("pi.agent.persist")
            def_id, name = self.state["persist"]
            agent_id = self.require_agent(self.name)["id"]
            self.disconnect_agent(self.name)
            self.wait(lambda: self.agent_connection_state(self.name) == "disconnected",
                      timeout=60.0, what="the agent to disconnect")
            self.connect_agent(self.name)
            self.wait_agent_connected(self.name, timeout=LAN_TIMEOUT)
            self.wait(lambda: any(s.get("definitionId") == def_id
                                  for s in self.agent_sessions(agent_id)),
                      timeout=60.0, what="the background session on the agent")
            tab = self._attached_tab(def_id)
            self.wait_for_output(marker, tab_id=tab, timeout=30.0)
            # #7457: the tab says "session resumed" under the kept scrollback, never
            # "new session" / "new remote shell".
            resumed = resumed_marker_problems(
                self.wait_for_output("session resumed", tab_id=tab, timeout=30.0), marker
            )
            pid = self.shell_output(tab, "echo $$").split()[-1]
            self.evidence(f"marker kept; shell PID {pid} (before {self.state['persist_pid']}); "
                          f"resumed marker problems {resumed}")
            try:
                # The host's chips come back on the re-attached tab (#7452).
                self.switch_to_tab(tab)
                chips = self.wait_for_monitoring_stats(timeout=60.0)
                self.evidence(f"chips after the reconnect {chips}")
                self.shot()
            finally:
                self.driver.terminal_input("exit", tab_id=tab)  # leave no background shell behind
            assert pid == self.state["persist_pid"], "the reconnect started a fresh shell"
            assert not resumed, resumed
            problems = monitoring_chip_problems(chips)
            assert not problems, problems

    def _attached_tab(self, def_id: str) -> str:
        """The background session's tab, attached again after the reconnect.

        A user Disconnect leaves the tab ended with a Reconnect banner: it is
        not expected to reattach by itself, but its Reconnect must attach it to
        the same, still running shell. Only when the tab offers no Reconnect is
        the saved connection opened again, which attaches a *second* tab with
        the same title; that one is found by its new id, never by title.
        """
        old = str(self.state["persist_tab"])

        def connected(tab: str) -> bool:
            return self.terminal_session_status(tab) == "connected"

        try:
            self.wait(lambda: connected(old), timeout=5.0, what="the background tab to reattach")
            self.evidence("the background tab reattached by itself")
            return old
        except AssertionError:
            pass
        self.switch_to_tab(old)
        if self.driver.exists(RECONNECT_BUTTON):
            # Every ended tab keeps its own (hidden) banner with the same testid,
            # so a click may hit another tab's. Enter in this tab's terminal is
            # scoped to it: a user Disconnect leaves the tab in view mode, where
            # Enter reconnects this tab directly.
            self.evidence(f"tab status {self.terminal_session_status(old)!r}; "
                          "pressed Enter in it to reconnect")
            self.driver.terminal_key("Enter", tab_id=old)
            self.wait(lambda: connected(old), timeout=60.0, what="the background tab to reconnect")
            return old
        self.evidence(f"tab status {self.terminal_session_status(old)!r} and no Reconnect; "
                      "opened the saved connection again")
        before = set(self.tab_ids())
        self.open_persistent_definition(def_id)
        tab = self.wait(lambda: next(iter(set(self.tab_ids()) - before), None),
                        what="the background session's new tab")
        self.wait(lambda: connected(tab), timeout=60.0, what="the new tab to attach")
        return tab

    # ── 7./8. serial adapter on the Pi ───────────────────────────────────────
    def test_60_serial_port_and_echo(self):
        with self.step(
            "pi.serial.list",
            "The agent's serial port list names the FT232R on the Pi's port, with its USB identity",
            expect="the new serial connection editor with the port field showing "
            "'FT232R USB UART' under it",
            expect_testid=PORT_FIELD,
        ):
            self.require("pi.agent.connect")
            device = self._device()
            self.switch_to_connections_sidebar()
            name = unique_name("pr-pi-serial")
            self.open_serial_definition_editor(self.name, name)
            self.driver.type(PORT_FIELD, device)
            shown = self.wait(lambda: self.port_device_name(), timeout=30.0,
                              what=f"the device behind {device}")
            last: list[str] = []

            def identity() -> Optional[dict[str, Any]]:
                nonlocal last
                entries = self.remembered_serial_devices()
                last = serial_identity_problems(entries, device)
                return None if last else next(e for e in entries if e.get("path") == device)

            try:
                remembered = self.wait(identity, timeout=20.0, what="the remembered USB identity")
            except AssertionError as exc:
                raise AssertionError(f"{exc}: {'; '.join(last)}") from None
            self.evidence(f"{device}: {shown!r}; USB {remembered.get('vendorId')}:"
                          f"{remembered.get('productId')} serial {remembered.get('serialNumber')}")
            self.state["usb_vendor"] = remembered.get("vendorId")
            assert "FT232R" in shown, f"the port shows {shown!r}, not the FT232R"
            self.shot()
            self.driver.click(self.DEF_EDITOR_SAVE)
            agent_id = self.require_agent(self.name)["id"]
            definition = self.wait(
                lambda: next((d for d in self.agent_definitions(agent_id) if d.get("name") == name),
                             None),
                what="the saved serial connection",
            )
            self.state["serial"] = (definition["id"], name)
        with self.step(
            "pi.serial.echo",
            "The loopback echoes what is typed exactly once (no local echo)",
            expect="the Pi serial tab showing the typed marker once",
        ):
            self.require("pi.serial.list")
            def_id, name = self.state["serial"]
            self.open_persistent_definition(def_id)
            tab = self.tab_id_of(name)
            self.wait(lambda: self.terminal_session_status(tab) == "connected", timeout=60.0,
                      what="the serial session to open")
            self.state["serial_tab"] = tab
            self.state["serial_session"] = self.terminal_session_lifecycle(tab).get("sessionId")
            self.state["serial_hello"] = self._echo_once(tab, "hello")
        if self._failed_steps and not self.state.get("pi_logs_collected"):
            self._collect_pi_logs("serial-steps")

    def _echo_once(self, tab: str, word: str) -> str:
        """Type a marker into the loopback; it must show exactly once. Returns it."""
        marker = f"{word}{int(time.time()) % 100000}"
        self.driver.terminal_input(marker, tab_id=tab)
        try:
            self.wait_for_output(marker, tab_id=tab, timeout=15.0)
        except AssertionError:
            self._echo_diagnostics(tab, word)
            raise
        time.sleep(1.5)  # a doubled echo would land by now
        count = occurrences(self.driver.read_terminal(tab), marker)
        self.evidence(f"typed {marker!r}: shown {count}x")
        assert count == 1, f"{marker!r} shows {count} times, expected exactly once"
        return marker

    def _echo_diagnostics(self, tab: str, word: str) -> None:
        """Record what tells a lost echo's causes apart (evidence only).

        Who holds the port on the Pi (another program reading it takes the
        loopback's bytes), the tab's lifecycle and grid, and whether a second
        marker typed now shows (lost first bytes vs. no output path at all).
        """
        life = self.terminal_session_lifecycle(tab)
        self.evidence(f"echo lost: lifecycle status {life.get('status')!r}, "
                      f"session {life.get('sessionId')!r}")
        try:
            self.evidence(f"echo lost: terminal grid {self.grid(tab)}")
        except BridgeError as exc:
            self.evidence(f"echo lost: terminal not measurable ({exc})")
        try:
            holders, mm = PiUsbReplug(self._pi(), self._device()).holders()
            self.evidence(f"echo lost: port holders {holders}, ModemManager {mm!r}")
        except (AssertionError, OSError, ValueError, subprocess.TimeoutExpired) as exc:
            self.evidence(f"echo lost: port holders unknown ({exc})")
        again = f"{word}again{int(time.time()) % 100000}"
        try:
            self.driver.terminal_input(again, tab_id=tab)
            self.wait_for_output(again, tab_id=tab, timeout=5.0)
            self.evidence(f"echo lost: a second marker {again!r} did show")
        except (AssertionError, BridgeError):
            self.evidence(f"echo lost: a second marker {again!r} did not show either")
        self._collect_pi_logs(f"echo-{word}")

    # ── serial first-bytes trace (#7440) ─────────────────────────────────────
    def _disable_serial_trace(self) -> None:
        """Remove the agent ``log-filter`` if this run wrote it (best effort)."""
        pi = self.inputs.get("raspberry_pi")
        if not pi or not str(pi.get("key_path") or "").strip():
            return
        try:
            done = pi_ssh(dict(pi), trace_filter_removal_command())
            print(f"[pi cleanup] agent log-filter: {(done.stdout or done.stderr).strip()[:200]}")
        except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
            print(f"[pi cleanup] agent log-filter not removed ({exc})")

    def _enable_serial_trace(self, pi: dict[str, Any]) -> None:
        """Have the agent trace the serial session's first bytes (evidence only).

        Written before the setup starts the agent: each agent process reads
        its ``log-filter`` once, when it starts.
        """
        try:
            done = pi_ssh(pi, trace_filter_command())
            said = (done.stdout or done.stderr).strip()[:200]
            self.evidence(f"agent log-filter {SERIAL_TRACE_FILTER!r}: {said}")
        except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
            self.evidence(f"agent log-filter not written ({exc}); no Pi-side serial trace")

    def _collect_pi_logs(self, label: str) -> None:
        """Copy the Pi's agent logs and the app's log into the run (evidence only).

        Into ``<run dir>/pi-logs/<label>/``: the agent worker's and session
        daemons' log files from the Pi, and the app's ``termihub*.log`` under
        ``desktop/``; the serial first-bytes trace lines of all of them go to
        ``serial-trace.txt`` and, the first few, to the evidence.
        """
        collected = self.state.setdefault("pi_logs_collected", set())
        if label in collected:
            return
        collected.add(label)
        dest = self.recorder.run_dir / "pi-logs" / label
        files: list[Path] = []
        try:
            done = pi_ssh(self._pi(), agent_logs_command(), binary=True)
            if done.returncode == 0:
                files += save_agent_logs(done.stdout, dest)
            else:
                self.evidence(f"Pi agent logs not collected: exit {done.returncode} "
                              f"{done.stderr.decode(errors='replace').strip()[:200]}")
        except (OSError, ValueError, subprocess.TimeoutExpired, tarfile.TarError) as exc:
            self.evidence(f"Pi agent logs not collected ({exc})")
        desktop = dest / "desktop"
        for log in sorted(Path(self.app.log_dir).glob("termihub*.log")):
            desktop.mkdir(parents=True, exist_ok=True)
            files.append(Path(shutil.copy2(log, desktop / log.name)))
        trace = [f"{f.relative_to(dest)}: {line}" for f in files
                 for line in serial_trace_lines(f.read_text(errors="replace"))]
        if files:
            dest.mkdir(parents=True, exist_ok=True)
            (dest / "serial-trace.txt").write_text("\n".join(trace) + "\n")
        self.evidence(f"logs saved to {dest} ({len(files)} files, {len(trace)} serial trace lines)")
        for line in trace[:TRACE_EVIDENCE_LINES]:
            self.evidence(f"trace: {line[:400]}")

    def _close_quietly(self, tab: Optional[str]) -> None:
        """Close ``tab`` so its agent session ends (best effort, for ``finally``).

        An agent session outlives the app, so a tab left open leaves its
        session daemon on the Pi, and a serial one keeps the port: the next run
        could not open it.
        """
        if not tab or tab not in self.tab_ids():
            return
        try:
            self.close_tab(tab)
        except (AssertionError, BridgeError) as exc:
            self.evidence(f"could not close tab {tab}: {exc}")

    # ── 9. unplug / replug / stop ────────────────────────────────────────────
    def _replugger(self) -> Optional[PiUsbReplug]:
        """The sysfs replug for the adapter, or ``None`` when the operator does it."""
        pi = self._pi()
        mode = replug_mode(pi.get("serial_replug"))
        if mode == "manual":
            self.evidence("serial_replug=manual: the operator pulls the adapter")
            return None
        replug = PiUsbReplug(pi, self._device())
        reason = replug.probe(vendor=self.state.get("usb_vendor"))
        if reason is None:
            self.evidence(f"unplug by sysfs: USB device {replug.usb} ({replug.info})")
            return replug
        if mode == "sysfs":
            raise AssertionError(f"serial_replug=sysfs but {reason}")
        self.evidence(f"no sysfs unplug ({reason}); the operator pulls the adapter")
        return None

    def _pull(self, replug: Optional[PiUsbReplug], device: str) -> None:
        if replug is not None:
            replug.unplug()
        else:
            self.human_step(f"Pull the USB-serial adapter ({device}) out of the Raspberry Pi "
                            "and keep it out.", "the Pi serial tab shows a waiting strip")

    def _plug(self, replug: Optional[PiUsbReplug], device: str) -> None:
        if replug is not None:
            replug.replug()
        else:
            self.human_step(f"Plug the same adapter back into the Pi (it returns as {device}).",
                            "the strip goes away by itself")

    def _wait_port_ours(self, replug: Optional[PiUsbReplug], device: str) -> None:
        """Wait until only the agent holds the replugged tty open.

        ModemManager (active on Raspberry Pi OS) opens every new USB tty and
        probes it with AT commands for a few seconds; while it reads, it takes
        the loopback's echo, so a marker typed then never reaches the tab. That
        is the Pi's setup, not the app: wait it out and record it.
        """
        if replug is None:
            return
        seen: list[str] = []
        quiet_since: list[float] = []

        def ours() -> bool:
            holders, mm = replug.holders()
            others = foreign_holders(holders)
            if not seen or seen[-1] != f"{others} mm={mm}":
                seen.append(f"{others} mm={mm}")
            if others or not holders:
                quiet_since.clear()
                return False
            if not quiet_since:
                quiet_since.append(time.monotonic())
            return time.monotonic() - quiet_since[0] >= PORT_QUIET_FOR

        try:
            self.wait(ours, timeout=PORT_QUIET_TIMEOUT, interval=0.5,
                      what=f"only the agent to hold {device}")
        finally:
            self.evidence(f"{device} holders besides the agent, in order: {seen}")

    def _wait_waiting(self, tab: str, device: str) -> None:
        self.wait(
            lambda: self.terminal_session_lifecycle(tab).get("waitingForDevice") == device,
            timeout=REPLUG_TIMEOUT, what=f"the tab to wait for {device}",
        )

    def test_70_serial_unplug(self):
        replug: Optional[PiUsbReplug] = None
        try:
            with self.step(
                "pi.serial.unplug",
                "Unplugging the adapter: the tab waits for the device, with Stop reconnecting",
                expect="the Pi serial tab with the strip saying it waits for ttyUSB0 and a "
                "'Stop reconnecting' button",
                expect_testid=STOP_RECONNECTING,
            ):
                self.require("pi.serial.echo")
                device = self._device()
                tab = self.state["serial_tab"]
                replug = self._replugger()
                self.switch_to_tab(tab)
                self._pull(replug, device)
                self._wait_waiting(tab, device)
                life = self.terminal_session_lifecycle(tab)
                self.evidence(f"lifecycle {life.get('status')!r}, reason {life.get('reconnectError')!r}")
                assert life.get("status") == "reconnecting", life
                self.wait(lambda: self.driver.exists(STOP_RECONNECTING), what="Stop reconnecting")
            with self.step(
                "pi.serial.replug",
                "Replugging: the same tab reconnects by itself and echoes once again",
                expect="the Pi serial tab live again, the strip gone, the new marker shown once",
            ):
                self.require("pi.serial.unplug")
                device, tab = self._device(), self.state["serial_tab"]
                self._plug(replug, device)
                self.wait(lambda: self.terminal_session_status(tab) == "connected",
                          timeout=REPLUG_TIMEOUT, what="the port to be reopened")
                same = self.terminal_session_lifecycle(tab).get("sessionId") == self.state["serial_session"]
                self.evidence(f"reopened in the same agent session: {same}")
                assert same, "the agent reopened the port in a new session"
                self._wait_port_ours(replug, device)
                # The serial tab's line ending is CR and the loopback echoes a bare
                # CR, so each echo lands on the same row: the next marker overwrites
                # the earlier one. Count the earlier marker before typing a new one.
                self.state["serial_hello_after_replug"] = occurrences(
                    self.driver.read_terminal(tab), self.state.get("serial_hello") or ""
                )
                self._echo_once(tab, "back")
            with self.step(
                "pi.serial.replug-scrollback",
                "After the replug the tab still shows what it showed before the unplug "
                "(the strip promised 'Scrollback is kept')",
                expect="the Pi serial tab with the earlier 'hello' marker above the new output",
            ):
                self.require("pi.serial.unplug")
                tab, hello = self.state["serial_tab"], self.state.get("serial_hello")
                assert hello, "no marker from pi.serial.echo to look for"
                shown = self.state.get("serial_hello_after_replug", 0)
                self.evidence(f"earlier marker {hello!r} shown {shown}x after the replug, "
                              "before the next echo (a bare-CR echo overwrites its row)")
                assert shown == 1, f"the tab lost its scrollback across the replug ({hello!r} gone, #7394)"
            with self.step(
                "pi.serial.stop",
                "Stop reconnecting ends the wait; replugging afterwards does not reopen the tab",
                expect="the Pi serial tab ended, no reconnect strip, after the adapter came back",
            ):
                self.require("pi.serial.replug")
                device, tab = self._device(), self.state["serial_tab"]
                self._pull(replug, device)
                self._wait_waiting(tab, device)
                self.driver.click(STOP_RECONNECTING)
                self.wait(lambda: self.terminal_session_exited(tab), timeout=15.0,
                          what="Stop reconnecting to end the session")
                self._plug(replug, device)
                time.sleep(STOPPED_WATCH)
                status = self.terminal_session_status(tab)
                self.evidence(f"{STOPPED_WATCH:.0f}s after the replug: status {status!r}")
                assert self.terminal_session_exited(tab) and status != "connected", (
                    f"the stopped tab came back ({status!r})"
                )
        finally:
            if replug is not None:
                replug.restore()
            if self._failed_steps:
                self._collect_pi_logs("serial-unplug")
            self._close_quietly(self.state.get("serial_tab"))
        self.not_tested(
            "pi.serial.other-adapter",
            "A different adapter on the same port is not opened",
            "needs a second, different USB-serial adapter (only one exists)",
        )

    # ── leave the Pi as it was ───────────────────────────────────────────────
    def test_99_cleanup(self):
        """End every session the walk started on the Pi (not a step).

        An agent session outlives its tab and the app: after the agent's
        Disconnect the shell tab's session runs on unattached, and a background
        session only detaches when its tab closes. So each session the agent
        lists that was not there before the walk is stopped through its
        "Active sessions" row (Stop session…, confirmed), the user's way to end
        one; the agent adopts an unattached session to end it. Runs whatever
        failed before: a disconnected agent is connected again first.

        A background session whose tab never re-attached after an agent
        reconnect survives its first Stop (#7407): the stop is repeated each
        round until the agent no longer lists the session.

        Also removes the agent ``log-filter`` the walk wrote (#7440), and the
        connections the walk saved on the agent (``sys-pr-pi-persist-*``,
        ``sys-pr-pi-serial-*``), which otherwise pile up in its tree (#7524).
        """
        self._disable_serial_trace()
        if "sessions_before" not in self.state:
            pytest.skip("the walk never connected the agent")
        agent = self.find_agent(self.name)
        if not agent:
            pytest.skip("the walk's agent is gone")
        if self.agent_connection_state(self.name) != "connected":
            self.switch_to_connections_sidebar()
            self.connect_agent(self.name)
            self.wait_agent_connected(self.name, timeout=LAN_TIMEOUT)
        agent_id = agent["id"]
        before = self.state["sessions_before"]
        stops: dict[str, int] = {}

        def ours() -> list[str]:
            return [str(s.get("sessionId")) for s in self.agent_sessions(agent_id)
                    if s.get("sessionId") and s.get("sessionId") not in before]

        def stop(sid: str) -> None:
            row = f"agent-session-{sid}"
            stops[sid] = stops.get(sid, 0) + 1
            try:
                self.driver.scroll_into_view(row)
                self.driver.context_menu(row)
                self.wait(lambda: self.driver.exists(f"context-agent-session-stop-{sid}"),
                          timeout=10.0, what=f"the Stop session item of {sid}")
                self.driver.click(f"context-agent-session-stop-{sid}")
                self.wait(lambda: self.driver.exists("confirm-stop-session-confirm"),
                          timeout=10.0, what="the stop confirmation")
                self.driver.click("confirm-stop-session-confirm")
            except (AssertionError, BridgeError) as exc:
                print(f"[pi cleanup] could not stop session {sid}: {exc}")

        def ended() -> bool:
            # The list follows the agent only on a connect or a Refresh.
            self.agent_menu_action(self.name, AGENT_REFRESH)
            time.sleep(2.0)  # let a stop sent last round land first
            left = ours()
            for sid in left:
                stop(sid)
            return not left

        self.switch_to_connections_sidebar()
        try:
            self.wait(ended, timeout=60.0, interval=2.0, what="the walk's sessions to end")
        except AssertionError:
            raise AssertionError(
                f"sessions the walk started still run on the Pi: {ours()} (end them by hand)"
            ) from None
        finally:
            again = {sid: n for sid, n in stops.items() if n > 1}
            if again:
                print(f"[pi cleanup] still listed after a Stop, stopped again (#7407 if it ended only then): {again}")
            self._delete_saved_definitions(agent_id)

    def _delete_stale_definitions(self, agent_id: str) -> None:
        """Delete the ``sys-pr-pi-*`` connections earlier walks left on the agent (#7549).

        Runs before the walk saves anything, so every match is stale. Only names
        with the walk's prefix are selected (:func:`stale_walk_definitions`); a
        row that cannot be deleted is reported, not raised.
        """
        stale = stale_walk_definitions(self.agent_definitions(agent_id))
        if stale:
            self.switch_to_connections_sidebar()
        for def_id, name in stale:
            try:
                self.delete_agent_definition(agent_id, def_id)
                print(f"[pi setup] deleted the stale saved connection {name}")
            except (AssertionError, BridgeError) as exc:
                print(f"[pi setup] could not delete the stale saved connection {name}: {exc}")
        if stale:
            self.evidence(f"deleted {len(stale)} stale sys-pr-pi-* connection(s) left by earlier runs")

    def _delete_saved_definitions(self, agent_id: str) -> None:
        """Delete the connections the walk saved on the agent (#7524).

        Run after the sessions ended, so no background session holds one. A
        definition that cannot be deleted is reported, not raised: the walk's
        verdict is about the Pi, and the next run's names are unique anyway.
        """
        for key in ("persist", "serial"):
            saved = self.state.get(key)
            if not saved:
                continue
            def_id, name = saved
            if all(d.get("id") != def_id for d in self.agent_definitions(agent_id)):
                continue
            try:
                self.delete_agent_definition(agent_id, str(def_id))
                print(f"[pi cleanup] deleted the saved connection {name}")
            except (AssertionError, BridgeError) as exc:
                print(f"[pi cleanup] could not delete the saved connection {name}: {exc}")
