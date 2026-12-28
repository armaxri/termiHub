"""Guided-manual tests on real hardware and real remote hosts (#919, epic #913).

These need something no CI container provides: a physical serial adapter, a
real Windows machine, a Raspberry Pi. They run on the maintainer's hardware
with ``./pytest.sh --manual -k real_hardware -s``. The harness drives the app
(builds the connection, deploys and connects the agent, opens the sessions,
types the commands and asserts their output) and the operator only provides
the device or host and confirms what the harness cannot see.

The real device or host is named through an environment variable, parsed by
:mod:`termihub_harness.guided` (unit-tested in ``test_guided_helpers.py``):

| Variable | Example | Used by |
| --- | --- | --- |
| ``TERMIHUB_SERIAL_DEVICE`` | ``/dev/ttyUSB0``, ``COM3`` | physical serial loopback |
| ``TERMIHUB_SERIAL_LOOPBACK_LINES`` | ``1`` | that adapter is wired DTR→DSR, RTS→CTS |
| ``TERMIHUB_REAL_AGENT_HOST`` | ``pi@raspberrypi.local:22`` | agent deploy + sessions on a real host |
| ``TERMIHUB_REAL_AGENT_KEY`` | ``~/.ssh/id_ed25519`` | key auth to that host (default: password) |
| ``TERMIHUB_REAL_AGENT_AUTH`` | ``key`` / ``password`` | key auth with the default key, or force password |
| ``TERMIHUB_AGENT_SERIAL_DEVICE`` | ``/dev/ttyUSB0``, ``COM3`` | serial adapter on that agent host |
| ``TERMIHUB_WINDOWS_AGENT_HOST`` | ``me@winbox:22`` | Docker session from a Windows agent |

A test whose variable is unset skips and says what to set.

**What CI already covers (and so is not repeated here).** The #919 list was
reconciled against the automated lanes:

- MT-SER-09 live serial I/O: ``test_serial.py::TestSerialLiveEcho`` against
  the host ``socat`` echo pair (#3682; Linux and macOS). Only the physical
  adapter stays here.
- MT-AGENT-15 native MSVC agent build: ``agent.yml`` ``build-windows`` job
  (``build-agents.cmd --native``, #3685).
- MT-AGENT-18/19/20 deploy, install and ``--stdio`` connect through a cmd.exe
  and a PowerShell DefaultShell, and MT-AGENT-24 named-pipe reattach: the
  *Windows SSH Host* workflow (``windows-ssh-host.yml``, jobs "Agent deploy to
  Windows SSH host (cmd|powershell)") running
  ``windows_ssh_host_tests::{cmd,powershell}_default_shell_deploy_install_connect_reattach``.
- MT-AGENT-21 Windows agent in the release assets:
  ``release-windows-smoke.yml``.
- MT-AGENT-22/23 PowerShell and cmd.exe ConPTY sessions through the agent:
  ``crates/agent/tests/local_agent_integration.rs``
  (``live_agent_tcp_windows_powershell_session_echo_resize_close_reaps_shell``)
  and ``crates/core/src/backends/local_shell.rs``
  (``windows_cmd_spawn_echo_resize_teardown``) on the Windows CI leg.
- MT-AGENT-25 file browser on a Windows agent: ``crates/core/src/files/local.rs``
  tilde list/stat and read/write tests on the Windows CI leg.
- MT-AGENT-26/27 SSH session and default-key / ssh-agent auth from a Windows
  agent, and the engine half of MT-AGENT-28: ``native_sshd_agent_backends.rs``
  in the same Windows SSH Host workflow.

What stays here:

- **Physical serial adapter** (MT-SER-09, physical variant): a USB-serial
  adapter with TX and RX bridged. The harness asserts the echo; the operator
  unplugs and replugs the adapter, and the harness asserts the auto-reconnect
  loop, the reopened port and that Cancel stops a retry (#5390).
- **Serial line control on a physical adapter** (#6762): the harness runs Send
  break, DTR off/on, RTS off/on and Pulse DTR from the terminal's "…" menu and
  asserts each scrollback marker and the DTR / RTS ticks; with hardware flow
  control it asserts the RTS row is disabled and says why. No platform lets
  termiHub read an output line back, so the operator watches the lines (LEDs, a
  meter or logic analyser, or a board that resets on Pulse DTR), unless
  ``TERMIHUB_SERIAL_LOOPBACK_LINES=1`` says the adapter is wired DTR→DSR and
  RTS→CTS: then the harness reads DSR and CTS and asserts the levels itself
  (#6770), and only Pulse DTR's board reset is left to the operator.
- **Physical serial adapter on an agent host** (#5396): the same adapter on the
  agent host of ``TERMIHUB_REAL_AGENT_HOST``. The agent reopens the port in
  place: the harness asserts the strip's countdown and reason, that a different
  adapter on the same name is not opened, that the original reopens in the same
  agent session (and echoes again), and that Cancel closes the agent session.
  The different-adapter step needs a second adapter; the operator may skip it
  (recorded as not tested, with the reason) and the walk goes on (#7378).
- **Agent on a real remote host** (release residue of #470/#473/#474/#477): the
  GUI deploys the agent to a real Windows notebook or Raspberry Pi, opens a
  shell session (ConPTY on Windows), and a persistent session survives a
  disconnect. CI covers each mechanism against a loopback host on the runner;
  this is the end-to-end walk on real hardware and a real network. Since #6270
  it also asserts what the Pi checklists asked a person to check: the deployed
  binary's architecture, static linking and ``--version``, a file-browser
  round trip and the monitoring numbers. The checks it decides from shell
  output live in :mod:`termihub_harness.real_host` (unit-tested in
  ``test_real_host_helpers.py``). Run it against any SSH host::

      TERMIHUB_REAL_AGENT_HOST=pi@raspberrypi.local:22 \\
        ./tests/system/pytest.sh --manual -s -k real_host_agent_deploy

  A host that accepts only a key: add ``TERMIHUB_REAL_AGENT_KEY=~/.ssh/id_ed25519``
  (or ``TERMIHUB_REAL_AGENT_AUTH=key`` for the default key) and the agent is
  saved with key auth and that file, read in place (#7377).
- **MT-AGENT-28** (container half): a Docker container session through a
  Windows-hosted agent. GitHub's Windows runners only run Windows containers.

MT-SER-02 (bundled Nerd Font glyphs on a clean Windows install) is graded on
the Windows runner, which has no Nerd Font installed, from a native window
capture since #4937 (``test_native_capture_grades.py``).
"""

from __future__ import annotations

import itertools
import os
import time
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    AgentUi,
    ConnectionsUi,
    FilesUi,
    LayoutUi,
    ManualUi,
    MonitoringUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.guided import (
    AGENT_SERIAL_DEVICE_ENV,
    REAL_AGENT_HOST_ENV,
    SERIAL_DEVICE_ENV,
    SERIAL_LOOPBACK_LINES_ENV,
    WINDOWS_AGENT_HOST_ENV,
    AgentAuth,
    HostSpec,
    agent_auth_from_env,
    host_from_env,
    missing_env_reason,
    serial_input_lines_problem,
    serial_loopback_lines,
)
from termihub_harness.real_host import (
    POSIX_DEFAULT_AGENT_PATH,
    agent_version_problem,
    canonical_arch,
    elf_arch_problem,
    expected_agent_asset,
    is_windows_agent,
    monitoring_chip_problems,
    monitoring_stats_problems,
    output_between,
    static_link_problem,
    workspace_agent_version,
)

pytestmark = [pytest.mark.integration, pytest.mark.manual]

#: A real-host connect waits for the operator to answer the password and
#: host-key prompts, then for the upload of the agent binary over a real link.
_REAL_CONNECT_TIMEOUT = 300.0

#: The checkout whose agent build the app under test bundles.
_REPO_ROOT = Path(__file__).resolve().parents[3]

#: Projection region of the monitoring domain (``SYSTEM_MONITORS_REGION`` in
#: ``app/src/store/systemMonitorBridge.ts``): ``statsCache[<session key>]`` holds the
#: latest ``SystemStats`` sample of each monitored terminal session.
_SYSTEM_MONITORS_REGION = "system-monitors"

#: Distinct shell-output markers within one run (see ``_shell``).
_MARKERS = itertools.count(1)

#: The serial rows of the terminal toolbar's "…" menu (#6753,
#: ``SerialLineMenuItems`` with the ``terminal-view`` prefix).
_SERIAL_BREAK = "terminal-view-serial-break"
_SERIAL_DTR = "terminal-view-serial-dtr"
_SERIAL_RTS = "terminal-view-serial-rts"
_SERIAL_PULSE_DTR = "terminal-view-serial-pulse-dtr"

#: The text of each line action's scrollback marker ("— break sent 12:04:31 —",
#: ``serialLine.marker.*`` in ``app/src/i18n/catalog.ts``), without the time.
_SERIAL_MARKER = {
    "break": "break sent",
    "dtr_on": "DTR on",
    "dtr_off": "DTR off",
    "rts_on": "RTS on",
    "rts_off": "RTS off",
    "pulse_dtr": "DTR pulsed",
}

#: Why the RTS row is disabled under hardware flow control
#: (``serialLine.rtsFlowControlled``).
_RTS_FLOW_CONTROLLED = "Hardware flow control drives RTS"



def _secret_prompt(auth: AgentAuth) -> str:
    """The prompt the operator answers for ``auth``: the password or the key's passphrase."""
    return "key passphrase (if any)" if auth.method == "key" else "password"


def _require_host(var: str, example: str, purpose: str) -> HostSpec:
    spec = host_from_env(var)
    if spec is None:
        pytest.skip(missing_env_reason(var, example, purpose))
    return spec


def _serial_device() -> str:
    """The physical adapter named by ``TERMIHUB_SERIAL_DEVICE``, or ``""``."""
    return os.environ.get(SERIAL_DEVICE_ENV, "").strip()


def _needs_serial_device(purpose: str) -> pytest.MarkDecorator:
    """Skip a test when ``TERMIHUB_SERIAL_DEVICE`` is unset.

    A marker, not a ``pytest.skip`` in the body, so the skip happens before the
    class fixture launches the app: a ``--manual`` run without an adapter
    reports what to set without starting termiHub. A default (non-``--manual``)
    run still reports the guided-manual gate: ``conftest`` prepends it ahead of
    this marker (#6985).
    """
    return pytest.mark.skipif(
        not _serial_device(),
        reason=missing_env_reason(SERIAL_DEVICE_ENV, "/dev/ttyUSB0", purpose),
    )


class TestRealHardware(
    TerminalUi,
    TabsUi,
    ConnectionsUi,
    AgentUi,
    PasswordPromptUi,
    SettingsUi,
    FilesUi,
    MonitoringUi,
    SidebarUi,
    LayoutUi,
    ManualUi,
    SystemTest,
):
    """Real device / real host: harness drives and asserts, operator provides."""

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    # ── Helpers ──────────────────────────────────────────────────────────────
    def _connect_real_agent(
        self, spec: HostSpec, label: str, auth: AgentAuth = AgentAuth()
    ) -> dict:
        """Create an agent for ``spec``, connect, and let the operator answer prompts.

        The password (or the key's passphrase) is the operator's, so the harness
        does not answer the prompt. ``auth`` saves the agent with password auth
        (the default) or key auth with the operator's key file (#7377). If the
        host has no agent yet the app offers the setup wizard; the operator
        accepts it and the harness waits for the deploy.
        """
        self.enable_experimental_features()
        name = unique_name(label)
        self.create_remote_agent(
            name,
            host=spec.host,
            port=spec.port,
            username=spec.user,
            auth_method=auth.method,
            key_path=auth.key_path,
        )
        self.connect_agent(name)
        self.manual_step(
            f"termiHub is connecting agent {name!r} to {spec} ({auth} auth). Answer "
            f"the {_secret_prompt(auth)} and host-key prompts. If it offers to install "
            "the agent, accept and let the setup finish.",
            "The agent reaches 'connected' in the sidebar (the harness checks this "
            "next; answer y once you have answered the prompts).",
        )
        return self.wait_agent_connected(name, timeout=_REAL_CONNECT_TIMEOUT)

    def _open_agent_shell(self, agent_name: str) -> str:
        before = self.tab_count()
        self.new_shell_session(agent_name)
        self.wait(lambda: self.tab_count() > before, what="the agent shell tab")
        self.wait(self.has_terminal, what="the agent shell terminal")
        return self.active_tab()["id"]

    def _shell(self, tab_id: str, command: str, *, timeout: float = 60.0) -> str:
        """Run ``command`` in the agent shell ``tab_id`` and return what it printed.

        The output is fenced by two marker lines (``echo`` works the same in a
        POSIX shell and in PowerShell); :func:`output_between` matches them as
        whole lines, so the typed command line never counts as one.
        """
        n = next(_MARKERS)
        begin, end = f"RH_BEGIN_{n}", f"RH_END_{n}"
        self.driver.terminal_input(f"echo {begin}; {command}; echo {end}", tab_id=tab_id)
        seen: dict[str, str] = {}

        def done() -> bool:
            text = self.driver.read_terminal(tab_id, join_full_width_rows=True)
            out = output_between(text, begin, end)
            if out is None:
                return False
            seen["out"] = out
            return True

        self.wait(done, timeout=timeout, what=f"the output of {command!r}")
        return seen["out"]

    @staticmethod
    def _posix_agent_path(agent: dict) -> str:
        """The deployed agent's path as a double-quoted POSIX shell word.

        The app installs to ``agentPath`` when the agent has one and to
        ``~/.local/bin/termihub-agent`` otherwise; a relative or ``~/`` path is
        relative to the login's home.
        """
        path = (agent.get("config") or {}).get("agentPath") or POSIX_DEFAULT_AGENT_PATH
        if path.startswith("~/"):
            path = path[2:]
        if not path.startswith("/"):
            path = f"$HOME/{path}"
        return f'"{path}"'

    def _agent_version_reported(self, name: str) -> str:
        """The ``agentVersion`` the connected agent sent (it lands after the state)."""

        def version() -> Optional[str]:
            capabilities = (self.find_agent(name) or {}).get("capabilities") or {}
            return capabilities.get("agentVersion")

        return self.wait(version, what=f"agent {name!r} to report its agentVersion")

    def _assert_deployed_binary(self, tab_id: str, agent: dict, windows: bool) -> None:
        """Arch, static linking and ``--version`` of the deployed agent (#470)."""
        expected_version = workspace_agent_version(_REPO_ROOT)
        reported = self._agent_version_reported(agent["name"])
        if windows:
            path = (agent.get("config") or {}).get("agentPath")
            assert path, "the Windows agent has no stored install path (agentPath)"
            arch = self._shell(tab_id, "$env:PROCESSOR_ARCHITECTURE").strip()
            print(f"real host: Windows {arch}, agent at {path}")
            assert expected_agent_asset("Windows", arch), (
                f"the app ships no Windows agent for PROCESSOR_ARCHITECTURE {arch!r}"
            )
            version_out = self._shell(tab_id, f"& '{path}' --version")
        else:
            path = self._posix_agent_path(agent)
            uname_a = self._shell(tab_id, "uname -a")
            uname_s = self._shell(tab_id, "uname -s").strip()
            uname_m = self._shell(tab_id, "uname -m").strip()
            print(f"real host: {uname_a}\nagent at {path}")
            asset = expected_agent_asset(uname_s, uname_m)
            assert asset, f"the app ships no agent for {uname_s} {uname_m}"
            if uname_s.lower() == "linux":
                header = self._shell(tab_id, f"od -An -tx1 -N20 {path} 2>&1")
                problem = elf_arch_problem(uname_m, header)
                assert problem is None, f"{problem} (expected the {asset} agent)"
                ldd = self._shell(tab_id, f"ldd {path} 2>&1")
                file_out = self._shell(tab_id, f"file -bL {path} 2>&1")
                problem = static_link_problem(ldd, file_out)
                assert problem is None, problem
            else:
                # macOS: a Mach-O binary, so only its architecture is checked.
                file_out = self._shell(tab_id, f"file -bL {path} 2>&1")
                arch = {"aarch64": "arm64"}.get(canonical_arch(uname_m) or "", uname_m)
                assert arch in file_out, f"the deployed agent is not a {uname_m} binary: {file_out!r}"
            version_out = self._shell(tab_id, f"{path} --version 2>&1")
        problem = agent_version_problem(version_out, expected_version, reported)
        assert problem is None, problem

    def _assert_file_browser_round_trip(self, tab_id: str, windows: bool) -> None:
        """The file browser lists the home and a scratch folder through the agent.

        A file created through the browser shows up in the shell, one written by
        the shell shows up in the browser, and a browser delete removes it from
        the host. Only the scratch folder and its two named files are touched.
        """
        home = self._shell(tab_id, "echo $HOME").strip()
        assert home and "'" not in home, f"unusable HOME on the agent host: {home!r}"
        scratch = unique_name("rh-files")
        created, written = f"{scratch}-created.txt", f"{scratch}-written.txt"
        sep = "\\" if windows else "/"
        folder = f"{home.rstrip(sep)}{sep}{scratch}"
        if windows:
            enter_home = f"Set-Location '{home}'"
            enter = f"New-Item -ItemType Directory '{folder}' | Out-Null; Set-Location '{folder}'"
            exists = "if (Test-Path '{0}') {{ 'present' }} else {{ 'absent' }}"
            write = f"Set-Content -Path '{written}' -Value 'written by the shell'"
            cleanup = (
                f"Set-Location '{home}'; Remove-Item -Force -ErrorAction SilentlyContinue "
                f"'{folder}\\{created}','{folder}\\{written}'; Remove-Item '{folder}'"
            )
        else:
            enter_home = f"cd '{home}'"
            enter = f"mkdir '{folder}' && cd '{folder}'"
            exists = "if [ -e '{0}' ]; then echo present; else echo absent; fi"
            write = f"echo 'written by the shell' > '{written}'"
            cleanup = (
                f"cd '{home}'; rm -f '{folder}/{created}' '{folder}/{written}'; rmdir '{folder}'"
            )

        self._shell(tab_id, enter_home)
        self.switch_to_files_sidebar()
        leaf = home.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]
        self.wait_for_path_contains(leaf, timeout=30.0)
        print(f"file browser lists the home: {self.wait_file_browser_settled(timeout=30.0)}")
        self._shell(tab_id, enter)
        try:
            self.wait_for_path_contains(scratch, timeout=30.0)
            self.wait_file_browser_settled(timeout=30.0)

            self.create_file_via_browser(created)
            assert self._shell(tab_id, exists.format(created)).strip() == "present", (
                f"{created}, made in the file browser, is not on the host"
            )
            self.clear_entry_filter()
            self._shell(tab_id, write)
            self.wait_for_file_row(written)
            self.clear_entry_filter()
            self.delete_entry(created)
            assert self._shell(tab_id, exists.format(created)).strip() == "absent", (
                f"{created}, deleted in the file browser, is still on the host"
            )
        finally:
            self._shell(tab_id, cleanup)

    def _monitor_stats(self, tab_id: str) -> Optional[dict[str, Any]]:
        """The latest monitoring sample for the agent shell tab, or ``None``."""
        cache = self.projection_region_cache(_SYSTEM_MONITORS_REGION).get("statsCache")
        if not isinstance(cache, dict) or not cache:
            return None
        key = self.terminal_session_lifecycle(tab_id).get("sessionId")
        stats = cache.get(key) if key else None
        if stats is None and len(cache) == 1:
            stats = next(iter(cache.values()))
        return stats if isinstance(stats, dict) else None

    def _assert_monitoring(self, tab_id: str, agent: dict, windows: bool) -> None:
        """The status bar shows plausible CPU, memory and disk for the real host."""
        supported = (agent.get("capabilities") or {}).get("monitoringSupported") is not False
        if windows and not supported:
            print("real host: the Windows agent reports no monitoring support; not asserted")
            return
        assert supported, "the agent reports no monitoring support on a POSIX host"
        self.switch_to_tab(tab_id)
        chips = self.wait_for_monitoring_stats(timeout=60.0)
        problems = monitoring_chip_problems(chips)
        assert not problems, problems
        stats = self.wait(lambda: self._monitor_stats(tab_id), what="a monitoring sample")
        problems = monitoring_stats_problems(stats)
        assert not problems, f"{problems} in {stats}"
        print(f"monitoring: {chips}")

    # ── Serial line control helpers (#6762) ───────────────────────────────────
    def _open_serial_tab(self, device: str, label: str, **kwargs: Any) -> dict:
        """Create a serial connection on ``device``, connect it, return its tab."""
        name = unique_name(label)
        self.create_serial_connection(name, port=device, connect=True, **kwargs)
        tab = self.wait(lambda: self.find_tab(name), what="the serial tab")
        self.wait(self.has_terminal, what="the serial session")
        self.wait(
            lambda: self.terminal_session_status(tab["id"]) == "connected",
            what="the serial session to connect",
        )
        return tab

    def _serial_rows(self) -> dict[str, dict[str, Any]]:
        """Open the "…" menu and read the serial rows; the menu is closed again.

        Each row maps to ``checked`` (``aria-checked``, for DTR and RTS),
        ``disabled`` and its ``text`` (a row says why it is off in its own
        hint, #9861, not a native title). The menu re-reads the line levels from
        the backend when it opens, so the ticks are the backend's levels.
        """
        self.reveal_toolbar_action(_SERIAL_DTR, overflow=self.TERMINAL_MORE_ACTIONS)
        # The DTR row is disabled until the levels arrive from the backend.
        self.wait(
            lambda: self.driver.get_attribute(_SERIAL_DTR, "aria-disabled") != "true",
            what="the serial line levels in the menu",
        )
        rows: dict[str, dict[str, Any]] = {}
        try:
            for test_id in (_SERIAL_BREAK, _SERIAL_DTR, _SERIAL_RTS, _SERIAL_PULSE_DTR):
                assert self.driver.exists(test_id), f'the "…" menu has no {test_id} row'
                rows[test_id] = {
                    "checked": self.driver.get_attribute(test_id, "aria-checked"),
                    "disabled": self.driver.get_attribute(test_id, "aria-disabled") == "true",
                    "text": self.driver.get_text(test_id) or "",
                }
        finally:
            self.driver.close_menus()
        return rows

    def _assert_ticks(self, *, dtr: bool, rts: bool) -> None:
        def ticks() -> bool:
            rows = self._serial_rows()
            return (
                rows[_SERIAL_DTR]["checked"] == str(dtr).lower()
                and rows[_SERIAL_RTS]["checked"] == str(rts).lower()
            )

        self.wait(ticks, timeout=15.0, interval=1.0, what=f"the ticks DTR={dtr} RTS={rts}")

    def _assert_line_levels(
        self, tab_id: str, *, dtr: bool, rts: bool, instruction: str, expected: str
    ) -> None:
        """Check DTR / RTS on the wire after an action.

        On a looped adapter (``TERMIHUB_SERIAL_LOOPBACK_LINES``, #6770) the
        harness reads DSR and CTS and asserts they follow DTR and RTS. Otherwise
        the operator confirms ``expected`` by eye.
        """
        if not serial_loopback_lines():
            self.manual_observe(instruction, expected)
            return
        session_id = self.terminal_session_lifecycle(tab_id).get("sessionId")
        assert session_id, f"the serial tab has no backend session id: {tab_id}"
        # The input lines follow within microseconds; a short poll absorbs a
        # USB adapter that reports its modem status on the next interrupt.
        deadline = time.monotonic() + 5.0
        while True:
            inputs = self.driver.read_serial_input_lines(session_id)
            problem = serial_input_lines_problem(inputs, dtr=dtr, rts=rts)
            if problem is None:
                print(f"serial lines DTR={dtr} RTS={rts}: read back {inputs}")
                return
            if time.monotonic() > deadline:
                raise AssertionError(f"{instruction} On the looped adapter: {problem}")
            time.sleep(0.2)

    def _serial_action(self, tab_id: str, row: str, marker: str) -> None:
        """Run a serial row from the "…" menu; wait for its scrollback marker.

        The marker's text repeats (DTR off, then on, then off again), so the
        harness waits for one more occurrence than before the click. The
        session must still be connected afterwards: no action ends it.
        """
        text = _SERIAL_MARKER[marker]

        def count() -> int:
            return self.driver.read_terminal(tab_id, join_full_width_rows=True).count(text)

        before = count()
        self.invoke_toolbar_action(row, overflow=self.TERMINAL_MORE_ACTIONS)
        self.wait(
            lambda: count() > before,
            timeout=15.0,
            what=f"the scrollback marker {text!r}",
        )
        assert self.terminal_session_status(tab_id) == "connected", (
            f"the serial session is no longer connected after {text!r}"
        )

    # ── Physical serial adapter (MT-SER-09, physical variant) ─────────────────
    @_needs_serial_device("a USB-serial adapter with TX and RX bridged")
    def test_physical_serial_loopback_echo_unplug_and_auto_reconnect(self):
        """A real USB-serial adapter with TX↔RX bridged echoes what the app sends;
        unplugging it puts the tab into the auto-reconnect loop (on by default for
        serial, #5390), which waits for the device without a countdown or a
        give-up (#7111), replugging reopens the port within a couple of seconds,
        and Stop reconnecting ends the wait."""
        device = _serial_device()
        self.close_all_tabs()
        name = unique_name("serial-physical")
        self.create_serial_connection(name, port=device, connect=True)
        tab = self.wait(lambda: self.find_tab(name), what="the serial tab")
        self.wait(self.has_terminal, what="the serial session")

        # Serial has no local echo: only the adapter's loopback can return it.
        marker = unique_name("SERIAL_LOOP")
        self.run_command(marker)
        assert marker in self.wait_for_output(marker, tab_id=tab["id"])

        self.manual_step(
            f"Unplug the adapter at {device} now. Keep it unplugged.",
            "Within a few seconds the tab shows the reconnect strip saying "
            f"\"Waiting for {device.rsplit('/', 1)[-1]}\" and \"It is not present on this "
            "computer.\", with no countdown and no attempt count, and the app stays "
            "responsive (the harness checks both next).",
        )
        self.wait(
            lambda: self.terminal_session_lifecycle(tab["id"]).get("waitingForDevice") == device,
            timeout=30.0,
            what="the serial tab to wait for its device",
        )
        assert self.terminal_session_status(tab["id"]) == "reconnecting"
        assert self.driver.exists("terminal-auto-reconnect-countdown")
        assert isinstance(self.driver.get_state(), dict)

        self.manual_step(
            f"Plug the same adapter back in (it should come back as {device}). You "
            "may wait longer than 3 minutes first: the tab keeps waiting.",
            "Within about 2 seconds the strip disappears and the tab is live again "
            "(the harness checks the loopback echo next).",
        )
        self.wait(
            lambda: self.terminal_session_status(tab["id"]) == "connected",
            timeout=15.0,
            what="the serial port to be reopened",
        )
        marker = unique_name("SERIAL_BACK")
        self.run_command(marker)
        assert marker in self.wait_for_output(marker, tab_id=tab["id"])

        self.manual_step(
            f"Unplug the adapter at {device} again and keep it unplugged.",
            "The reconnect strip appears again; the harness then presses Stop "
            "reconnecting.",
        )
        self.wait(
            lambda: self.terminal_session_lifecycle(tab["id"]).get("waitingForDevice") == device,
            timeout=30.0,
            what="the serial tab to wait for its device again",
        )
        self.driver.click("terminal-auto-reconnect-cancel-btn")
        self.wait(
            lambda: self.terminal_session_exited(tab["id"]),
            timeout=15.0,
            what="Cancel to stop the serial retry",
        )
        assert not self.driver.exists("terminal-auto-reconnect-countdown")

    # ── Serial line control on a physical adapter (#6762) ─────────────────────
    @_needs_serial_device(
        "a USB-serial adapter whose DTR and RTS lines you can watch (LEDs, a "
        "meter, a logic analyser) or a board that resets on DTR"
    )
    def test_physical_serial_line_control_break_dtr_rts(self):
        """Send break, DTR off/on, RTS off/on and Pulse DTR on a real adapter (#6753).

        The harness runs each action from the terminal's "…" menu and asserts
        its scrollback marker, that the session stays connected, and the DTR /
        RTS ticks the menu shows. termiHub cannot read an output line back, so
        the operator confirms the levels on the wire: an LED, a meter or logic
        analyser on DTR and RTS. Pulse DTR is confirmed by a board that resets
        on it (Arduino, ESP32) or one blink of the DTR indicator. Run::

            TERMIHUB_SERIAL_DEVICE=/dev/ttyUSB0 \\
              ./tests/system/pytest.sh --manual -s -k serial_line_control

        With the adapter wired DTR→DSR and RTS→CTS, add
        ``TERMIHUB_SERIAL_LOOPBACK_LINES=1`` (#6770): the harness reads DSR and
        CTS after each action and asserts they follow DTR and RTS, so only
        Pulse DTR's board reset is left to the operator.
        """
        device = _serial_device()
        looped = serial_loopback_lines()
        self.close_all_tabs()
        tab = self._open_serial_tab(device, "serial-line")

        # The OS raises DTR and RTS when it opens the port; RTS is settable.
        rows = self._serial_rows()
        assert rows[_SERIAL_DTR]["checked"] == "true", f"DTR is not ticked on open: {rows}"
        assert rows[_SERIAL_RTS]["checked"] == "true", f"RTS is not ticked on open: {rows}"
        assert not rows[_SERIAL_RTS]["disabled"], f"RTS is disabled without flow control: {rows}"
        assert not rows[_SERIAL_BREAK]["disabled"] and not rows[_SERIAL_PULSE_DTR]["disabled"]

        if looped:
            print(f"{SERIAL_LOOPBACK_LINES_ENV} is set: asserting DSR / CTS on {device}")
            self._assert_line_levels(
                tab["id"],
                dtr=True,
                rts=True,
                instruction="termiHub opened the port.",
                expected="DTR and RTS are both asserted (on) now.",
            )
        else:
            self.manual_step(
                f"termiHub has {device} open. Get the DTR and RTS lines of the adapter in "
                "view: its LEDs, a meter or logic analyser on the pins, or a board wired to "
                "DTR. (On a TTL adapter an asserted line reads LOW; on RS-232 it reads "
                "positive.)",
                "DTR and RTS are both asserted (on) now.",
            )

        self._serial_action(tab["id"], _SERIAL_BREAK, "break")
        self._assert_ticks(dtr=True, rts=True)

        self._serial_action(tab["id"], _SERIAL_DTR, "dtr_off")
        self._assert_ticks(dtr=False, rts=True)
        self._assert_line_levels(
            tab["id"],
            dtr=False,
            rts=True,
            instruction="The harness dropped DTR (the tab shows '— DTR off … —').",
            expected="DTR is deasserted (off); RTS is still asserted (on).",
        )

        self._serial_action(tab["id"], _SERIAL_RTS, "rts_off")
        self._assert_ticks(dtr=False, rts=False)
        self._assert_line_levels(
            tab["id"],
            dtr=False,
            rts=False,
            instruction="The harness dropped RTS too (the tab shows '— RTS off … —').",
            expected="DTR and RTS are both deasserted (off).",
        )

        self._serial_action(tab["id"], _SERIAL_DTR, "dtr_on")
        self._serial_action(tab["id"], _SERIAL_RTS, "rts_on")
        self._assert_ticks(dtr=True, rts=True)
        self._assert_line_levels(
            tab["id"],
            dtr=True,
            rts=True,
            instruction="The harness raised DTR and RTS again (the tab shows '— DTR on … —' "
            "and '— RTS on … —').",
            expected="DTR and RTS are both asserted (on) again.",
        )

        self.manual_step(
            "Get ready to watch the DTR line or the board. The harness pulses DTR "
            "(100 ms) as soon as you answer this step.",
            "You are watching DTR or the board.",
        )
        self._serial_action(tab["id"], _SERIAL_PULSE_DTR, "pulse_dtr")
        # A pulse puts DTR back to where it was.
        self._assert_ticks(dtr=True, rts=True)
        if looped:
            # The read waits out the pulse, so DSR shows the restored level.
            self._assert_line_levels(
                tab["id"],
                dtr=True,
                rts=True,
                instruction="The harness pulsed DTR.",
                expected="DTR is asserted (on) again.",
            )
        self.manual_observe(
            "The harness pulsed DTR (the tab shows '— DTR pulsed … —').",
            "The board reset (or the DTR indicator blinked once)"
            + ("." if looped else " and DTR is asserted (on) again."),
        )
        self.close_all_tabs()

    @_needs_serial_device("a USB-serial adapter (any wiring)")
    def test_physical_serial_hardware_flow_control_locks_rts(self):
        """With hardware (RTS/CTS) flow control, the RTS row is disabled and says why.

        The other rows stay usable: DTR still toggles and Send break still runs.
        Needs only the adapter, no operator step.
        """
        device = _serial_device()
        self.close_all_tabs()
        tab = self._open_serial_tab(device, "serial-rtscts", flow_control="hardware")

        rows = self._serial_rows()
        rts = rows[_SERIAL_RTS]
        assert rts["disabled"], f"RTS is settable under hardware flow control: {rows}"
        assert _RTS_FLOW_CONTROLLED in rts["text"], f"the RTS row does not say why: {rts}"
        assert not rows[_SERIAL_DTR]["disabled"], f"DTR is disabled under flow control: {rows}"

        self._serial_action(tab["id"], _SERIAL_BREAK, "break")
        self._serial_action(tab["id"], _SERIAL_DTR, "dtr_off")
        self._serial_action(tab["id"], _SERIAL_DTR, "dtr_on")
        rows = self._serial_rows()
        assert rows[_SERIAL_RTS]["disabled"], "RTS became settable after the DTR changes"
        self.close_all_tabs()

    # ── Physical serial adapter on an agent host (#5396) ──────────────────────
    @pytest.mark.hands_on("pi")  # #7639
    def test_agent_hosted_serial_unplug_different_device_and_reopen_in_place(self):
        """A real USB-serial adapter (TX↔RX bridged) on the agent host: unplugging
        it makes the agent reopen the port in place (#5396). The strip shows the
        agent's countdown and reason, a different adapter is not opened, the
        original reopens in the same agent session, and Cancel ends that session."""
        device = os.environ.get(AGENT_SERIAL_DEVICE_ENV, "").strip()
        if not device:
            pytest.skip(
                missing_env_reason(
                    AGENT_SERIAL_DEVICE_ENV,
                    "/dev/ttyUSB0",
                    f"a USB-serial adapter with TX and RX bridged on the "
                    f"{REAL_AGENT_HOST_ENV} host, ideally plus a second, different adapter",
                )
            )
        spec = _require_host(
            REAL_AGENT_HOST_ENV, "pi@raspberrypi.local:22", "the agent host the adapter is on"
        )
        auth = agent_auth_from_env()
        self.close_all_tabs()
        agent = self._connect_real_agent(spec, "agent-serial", auth)
        name = unique_name("agent-serial-physical")
        definition = self.create_agent_definition(
            agent["name"], name, session_type="serial", fields={"port": device}
        )
        before = self.tab_count()
        self.open_persistent_definition(definition["id"])
        self.wait(lambda: self.tab_count() > before, what="the agent serial tab")
        tab = self.wait(lambda: self.find_tab(name), what="the agent serial tab")
        self.wait(self.has_terminal, what="the agent serial session")
        session_id = self.wait(
            lambda: self.terminal_session_lifecycle(tab["id"]).get("sessionId"),
            what="the agent serial tab's session id",
        )

        # Serial has no local echo: only the adapter's loopback can return it.
        marker = unique_name("AGENT_SERIAL_LOOP")
        self.run_command(marker)
        assert marker in self.wait_for_output(marker, tab_id=tab["id"])

        self.manual_step(
            f"On the agent host {spec.host}, unplug the adapter at {device} now and keep "
            "it unplugged. The agent waits for it for as long as the tab is open "
            "(#7111), so there is no hurry.",
            "Within a few seconds the tab shows the reconnect strip saying it waits for "
            "the device, and the reason (the harness checks both next).",
        )
        self.wait(
            lambda: self.terminal_session_lifecycle(tab["id"]).get("waitingForDevice") == device,
            timeout=30.0,
            what="the agent serial tab to wait for its device",
        )
        assert self.terminal_session_status(tab["id"]) == "reconnecting"
        self.wait(
            lambda: self.driver.exists("terminal-auto-reconnect-countdown")
            and self.driver.exists("terminal-disconnect-trigger-error-box"),
            what="the strip's countdown and reason",
        )
        reason = self.terminal_session_lifecycle(tab["id"]).get("reconnectError") or ""
        assert device in reason, f"the reconnect reason does not name {device}: {reason!r}"
        # The agent keeps the same session alive while it reopens the port.
        assert self.terminal_session_lifecycle(tab["id"]).get("sessionId") == session_id

        # Needs a second adapter, which most operators do not own: a skip is
        # recorded as not tested and the reopen and Cancel checks still run (#7378).
        different_adapter = self.manual_step_optional(
            f"Plug a DIFFERENT USB-serial adapter into the agent host, so that it takes "
            f"the name {device}. Leave the original unplugged. No second adapter? "
            "Skip this step; the rest of the walk goes on.",
            "The strip stays up and its reason says a different device is on the port "
            "and was not opened, or that the device could not be identified yet (the "
            "harness checks this next).",
            skip_reason="no second, different adapter",
        )

        def refused() -> bool:
            life = self.terminal_session_lifecycle(tab["id"])
            text = (life.get("reconnectError") or "").lower()
            return life.get("status") == "reconnecting" and (
                "not opened" in text or "could not be identified" in text
            )

        if different_adapter:
            self.wait(
                refused,
                timeout=60.0,
                what="the agent to see the different adapter and refuse to open it",
            )
            assert self.terminal_session_status(tab["id"]) == "reconnecting"

        replug = (
            "Unplug the different adapter and plug the original back in"
            if different_adapter
            else "Plug the original adapter back in"
        )
        self.manual_step(
            f"{replug} (it should come back as {device}).",
            "Within about 2 seconds the strip disappears and the tab is live again "
            "(the harness checks the session and the loopback echo next).",
        )
        self.wait(
            lambda: self.terminal_session_status(tab["id"]) == "connected",
            timeout=15.0,
            what="the agent to reopen the serial port",
        )
        assert self.terminal_session_lifecycle(tab["id"]).get("sessionId") == session_id, (
            "the agent reopened the port in a new session instead of the same one"
        )
        marker = unique_name("AGENT_SERIAL_BACK")
        self.run_command(marker)
        assert marker in self.wait_for_output(marker, tab_id=tab["id"])

        self.manual_step(
            f"Unplug the adapter at {device} again and keep it unplugged.",
            "The reconnect strip appears again; the harness then presses Cancel.",
        )
        self.wait(
            lambda: self.terminal_session_status(tab["id"]) == "reconnecting",
            timeout=30.0,
            what="the agent serial tab to enter the reconnect loop again",
        )
        self.wait(
            lambda: self.driver.exists("terminal-auto-reconnect-cancel-btn"),
            timeout=30.0,
            what="the reconnect strip's Cancel button",
        )
        self.driver.click("terminal-auto-reconnect-cancel-btn")
        self.wait(
            lambda: self.terminal_session_exited(tab["id"]),
            timeout=15.0,
            what="Cancel to stop the agent's serial retry",
        )
        assert not self.driver.exists("terminal-auto-reconnect-countdown")

        # Cancel closes the agent session itself, not only the tab's view of it.
        def closed_on_agent() -> bool:
            self.agent_menu_action(agent["name"], self.CTX_REFRESH)
            return not any(
                s.get("sessionId") == session_id for s in self.agent_sessions(agent["id"])
            )

        self.wait(
            closed_on_agent,
            timeout=30.0,
            interval=2.0,
            what="the agent to close the serial session after Cancel",
        )
        self.disconnect_agent(agent["name"])

    # ── Agent on a real host (#470/#473/#474/#477 residue) ───────────────────
    @pytest.mark.hands_on("pi")  # #7639
    def test_real_host_agent_deploy_shell_and_persistent_reattach(self):
        """Deploy to a real Windows notebook or Pi, then assert what #470/#473 checked.

        Run it against any SSH host; the operator answers the password prompt::

            TERMIHUB_REAL_AGENT_HOST=pi@raspberrypi.local:22 \\
              ./tests/system/pytest.sh --manual -s -k real_host_agent_deploy

        A key-only host: add ``TERMIHUB_REAL_AGENT_KEY=<private key>`` (or
        ``TERMIHUB_REAL_AGENT_AUTH=key`` for ``~/.ssh/id_ed25519`` and the other
        default names) and the agent is saved with key auth (#7377).

        Asserted (#6270): the deployed binary is built for the host's
        ``uname -m`` (its ELF machine), is statically linked (``ldd`` / ``file``),
        and its ``--version`` is this checkout's agent version, which the agent
        also reported on connect. The file browser lists the home and a scratch
        folder through the agent, with a create, shell check and delete round
        trip. The status bar shows plausible CPU, memory and disk numbers, and a
        persistent session survives a disconnect. On Windows the PowerShell and
        cmd.exe shells must both be listed. Only the redraw of a full-screen
        program after a resize is left to the operator's eye.
        """
        spec = _require_host(
            REAL_AGENT_HOST_ENV, "pi@raspberrypi.local:22", "a real Windows or Linux/arm64 host"
        )
        auth = agent_auth_from_env()
        self.close_all_tabs()
        agent = self._connect_real_agent(spec, "real-agent", auth)
        shells = self.agent_available_shells(agent["name"])
        assert shells, "the real agent reported no shells"
        windows = is_windows_agent(shells)
        if windows:
            joined = " ".join(shells).lower()
            assert "powershell" in joined and "cmd" in joined, (
                f"a Windows agent must list PowerShell and cmd.exe, got {shells}"
            )

        tab_id = self._open_agent_shell(agent["name"])
        marker = unique_name("real-agent-echo")
        self.run_command(f"echo {marker}")
        assert marker in self.wait_for_output(marker, tab_id=tab_id)

        agent = self.find_agent(agent["name"]) or agent
        self._assert_deployed_binary(tab_id, agent, windows)
        self._assert_file_browser_round_trip(tab_id, windows)
        self._assert_monitoring(tab_id, agent, windows)

        self.switch_to_tab(tab_id)
        self.manual_observe(
            f"A shell tab is open on the real host ({', '.join(shells)}). Resize the "
            "termiHub window and run a full-screen program there (Windows: "
            "`Get-Process | more` in PowerShell; Linux: `top`).",
            "The output reflows to the new size and the program draws correctly.",
        )

        definition = self.create_agent_definition(
            agent["name"], unique_name("real-persist"), persistent=True
        )
        self.start_persistent_session(definition["id"])
        self.wait_persistent_running(agent["id"], definition["id"])
        self.disconnect_agent(agent["name"])
        self.wait(
            lambda: self.agent_connection_state(agent["name"]) == "disconnected",
            what="the agent to disconnect",
        )
        self.connect_agent(agent["name"])
        self.manual_step(
            f"termiHub is reconnecting the agent. Answer the {_secret_prompt(auth)} "
            "prompt if asked.",
            "The agent reconnects.",
        )
        self.wait_agent_connected(agent["name"], timeout=_REAL_CONNECT_TIMEOUT)
        self.wait(
            lambda: any(
                s.get("definitionId") == definition["id"]
                for s in self.agent_sessions(agent["id"])
            ),
            timeout=60.0,
            what="the persistent session to survive the reconnect",
        )
        self.disconnect_agent(agent["name"])

    # ── MT-AGENT-28: Docker container session from a Windows agent ───────────
    @pytest.mark.hands_on("windows")  # #7639
    def test_windows_agent_docker_container_session(self):
        """MT-AGENT-28 (and the Docker half of MT-AGENT-26): a container session
        through a Windows-hosted agent."""
        spec = _require_host(
            WINDOWS_AGENT_HOST_ENV,
            "me@winbox:22",
            "a Windows host with Docker Desktop (Linux containers) or a Podman machine",
        )
        self.close_all_tabs()
        agent = self._connect_real_agent(spec, "win-docker-agent")
        self.manual_step(
            f"Under agent {agent['name']!r}, choose New Connection, pick the Docker "
            "type with image `alpine` and runtime Auto, turn on Remove on exit, and "
            "open it. In the container run `ls /`, resize the pane, and open the "
            "file browser for the tab.",
            "The container shell is interactive, `ls /` lists directories, the resize "
            "does not end the session, and the file browser lists the container's /.",
        )
        self.close_all_tabs()
        self.manual_step(
            "The harness closed the tab. On the Windows host run `docker ps -a`.",
            "The alpine container is gone (Remove on exit) and no session is left "
            "running under the agent.",
        )
        self.disconnect_agent(agent["name"])

