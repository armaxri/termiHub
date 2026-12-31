"""Network Tools sidebar + diagnostic-panel helpers (issue #831, port #810).

``NetworkToolsUi`` opens the Network Tools sidebar and its tool panels (ping,
port scanner, DNS, open ports, traceroute, Wake-on-LAN, HTTP monitor). The view
graduated from the experimental switch (#5858), so no toggle is needed. It
builds on :class:`~termihub_harness.ui.SidebarUi` (to switch the activity-bar
view), so suites combine it alongside :class:`~termihub_harness.SystemTest`.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Optional

from ..bridge import BridgeError
from .base import HarnessMixin

#: The store's monitor states and Monitors folders (#9935).
MONITORS_STATE = "httpMonitors"
MONITOR_FOLDERS_STATE = "httpMonitorFolders"
#: The Network tools toolbar's "…" and its New folder entry (#9935).
NETWORK_TOOLS_OVERFLOW = "network-tools-more"
NEW_MONITOR_FOLDER = "network-new-monitor-folder"


def monitor_row_testid(monitor_id: str) -> str:
    """A monitor's sidebar row (``monitor-row-<id>``), the focusable tree item."""
    return f"monitor-row-{monitor_id}"


def monitor_folder_row_testid(folder_id: str) -> str:
    """A Monitors folder row (``monitor-folder-toggle-<id>``, #9935)."""
    return f"monitor-folder-toggle-{folder_id}"


class NetworkToolsUi(HarnessMixin):
    """Open the Network Tools sidebar and its diagnostic tool panels."""

    if TYPE_CHECKING:  # borrowed from the mixins suites combine this with
        def _ensure_sidebar(self, view: str, test_id: str) -> None: ...

    def open_network_tools_sidebar(self) -> None:
        """Show the Network Tools sidebar (idempotent)."""
        self._ensure_sidebar("network-tools", "activity-bar-network-tools")
        self.wait(
            lambda: self.driver.exists("network-tools-sidebar"),
            what="the Network Tools sidebar",
        )

    def open_tool_panel(self, tool: str, panel_testid: str) -> None:
        """Click a sidebar quick-action (``ping``, ``dns-lookup``, …) and wait
        for its panel to render in a split-view tab."""
        self.open_network_tools_sidebar()
        self.driver.click(f"network-quick-action-{tool}")
        self.wait(lambda: self.driver.exists(panel_testid), what=f"the {tool} panel")

    def open_http_monitor(self) -> None:
        """Open the HTTP-monitor panel via "New monitor" in the sidebar's toolbar (#8145)."""
        self.open_network_tools_sidebar()
        self.driver.click("network-new-monitor")
        self.wait(
            lambda: self.driver.exists("http-monitor-panel"),
            what="the HTTP monitor panel",
        )

    def open_http_monitor_entry(self, monitor_id: str) -> None:
        """Open a saved monitor from its sidebar row, the one list of monitors
        (#7955): the HTTP monitor page shows its checks, with its actions (Edit,
        Pause, Start, Stop, Delete) on the open monitor's header."""
        self.open_network_tools_sidebar()
        self.wait(
            lambda: self.driver.exists(f"monitor-row-{monitor_id}"),
            what=f"the sidebar row of monitor {monitor_id}",
        )
        self.driver.click(f"monitor-row-{monitor_id}")
        self.wait(
            lambda: self.driver.exists("http-monitor-displayed-title"),
            what=f"the checks of monitor {monitor_id}",
        )

    # ── live diagnostic flows (issue #946) ──────────────────────────────────────
    # Each opens the tool's panel, fills its input(s), and triggers the run. The
    # ``type`` bridge verb replaces the field value, so no clearing is needed.
    # Results are DOM-only (component state fed by Tauri events), so callers
    # assert on rendered rows/text rather than the store.

    def start_ping(self, host: str) -> None:
        """Open the Ping panel, target ``host``, and start pinging."""
        self.open_tool_panel("ping", "ping-panel")
        self.driver.type("ping-host", host)
        self.driver.click("ping-start")

    def stop_ping(self) -> None:
        """Stop a running ping, if one is running, and wait until it has ended.

        A Stop is only finished once the backend's canceled-complete event has
        flipped the panel back to Start. Until then ``ping-stop`` is still shown
        (with live stats), so a caller that returns early races the next
        ``stop_ping`` against that event: ``exists`` sees Stop, the button then
        vanishes, and the click fails with "no element" (#6362). Waiting for
        Start here closes that window, and a Stop that vanished between the
        check and the click means the run had already ended.
        """
        if not self.driver.exists("ping-stop"):
            return
        try:
            self.driver.click("ping-stop")
        except BridgeError as exc:
            if "no element" not in str(exc):
                raise
        self.wait(lambda: self.driver.exists("ping-start"), what="the ping run to end")

    def run_port_scan(self, host: str, ports: str) -> None:
        """Open the Port Scanner panel and scan ``ports`` (e.g. ``"80,8080"``) on ``host``."""
        self.open_tool_panel("port-scanner", "port-scanner-panel")
        self.driver.type("port-scanner-host", host)
        self.driver.type("port-scanner-ports", ports)
        self.driver.click("port-scanner-run")

    def run_dns_lookup(
        self,
        hostname: str,
        *,
        record_type: Optional[str] = None,
        server: Optional[str] = None,
    ) -> None:
        """Open the DNS Lookup panel and resolve ``hostname``.

        ``record_type`` (``"MX"``, ``"TXT"``, …) picks the Type dropdown;
        ``server`` fills the custom resolver field — a bare IP or an ``ip:port``
        such as a :class:`~termihub_harness.StubDnsServer` address (#3692).
        """
        self.open_tool_panel("dns-lookup", "dns-lookup-panel")
        self.driver.type("dns-hostname", hostname)
        if record_type is not None:
            self.driver.select("dns-record-type", record_type)
        if server is not None:
            self.driver.type("dns-server", server)
        self.driver.click("dns-run")

    # ── run location ("Run on", #2191 / #3692) ──────────────────────────────────

    def _try_select_run_location(self, tool: str, value: str) -> bool:
        self.driver.select(f"network-runloc-{tool}", value)
        return True

    def set_tool_run_location(self, tool: str, agent_id: Optional[str]) -> None:
        """Set the open ``tool`` panel's "Run on" selector.

        ``agent_id`` picks that agent (option value ``agent:<id>``); ``None``
        picks This computer. The agent option appears only once the agent is in
        the projected agent list, so the select is retried until it exists.
        """
        value = "this" if agent_id is None else f"agent:{agent_id}"
        self.wait(
            lambda: self._try_select_run_location(tool, value),
            what=f"the {tool!r} Run-on option {value!r}",
        )

    def refresh_open_ports(self) -> str:
        """Open the Open Ports panel, click Refresh, and return the panel text
        once the "N listening ports" footer reflects the completed run."""
        self.open_tool_panel("open-ports", "open-ports-panel")
        self.wait(
            lambda: not self.driver.exists("open-ports-refresh")
            or "Refreshing" not in (self.driver.get_text("open-ports-refresh") or ""),
            what="any in-flight open-ports listing to finish",
        )
        self.driver.click("open-ports-refresh")
        self.wait(
            lambda: "Refreshing" not in (self.driver.get_text("open-ports-refresh") or "")
            and self.driver.exists("open-ports-footer"),
            what="the open-ports listing to complete",
        )
        return self.driver.get_text("open-ports-panel") or ""

    def start_http_monitor(
        self,
        url: str,
        *,
        allow_private_network: bool = False,
        name: Optional[str] = None,
        description: Optional[str] = None,
    ) -> None:
        """Open the HTTP Monitor panel, target ``url``, and start monitoring.

        ``allow_private_network`` ticks the panel's "Private network" opt-in: the
        SSRF guard refuses loopback/private targets without it, so a
        suite monitoring its local fixture server must pass ``True`` (#4017).
        ``name`` and ``description`` fill the optional row name and one-line
        description the sidebar shows (#5789).
        """
        self.open_http_monitor()
        self.fill_and_start_http_monitor(
            url,
            allow_private_network=allow_private_network,
            name=name,
            description=description,
        )

    def fill_and_start_http_monitor(
        self,
        url: str,
        *,
        allow_private_network: bool = False,
        name: Optional[str] = None,
        description: Optional[str] = None,
    ) -> None:
        """Fill the open New monitor form and press its Save and start.

        :meth:`start_http_monitor` opens the form from the toolbar first; a
        Monitors folder's row menu ▸ **New monitor** opens it for that folder
        (#9935), and the toolbar's button would forget the folder, so a suite
        that made it there calls this directly. The arguments are
        :meth:`start_http_monitor`'s.
        """
        self.wait(
            lambda: self.driver.exists("http-monitor-url"),
            what="the New monitor form",
        )
        self.driver.type("http-monitor-url", url)
        if name is not None:
            self.driver.type("http-monitor-name", name)
        if description is not None:
            self.driver.type("http-monitor-description", description)
        if allow_private_network:
            if self.driver.get_attribute("http-monitor-allow-private", "aria-checked") != "true":
                self.driver.click("http-monitor-allow-private")
            self.wait(
                lambda: self.driver.get_attribute("http-monitor-allow-private", "aria-checked")
                == "true",
                what="the private-network opt-in to be checked",
            )
        self.driver.click("http-monitor-start")

    # ── Monitors folders (#9935) ────────────────────────────────────────────────

    def request_new_monitor_folder(self) -> None:
        """The toolbar's "…" ▸ **New folder**: the folder name input opens at
        the top of Monitors (``InlineFolderInput``), for the caller to fill."""
        self.open_network_tools_sidebar()
        self.invoke_toolbar_action(NEW_MONITOR_FOLDER, overflow=NETWORK_TOOLS_OVERFLOW)

    def monitor_states(self) -> list[dict[str, Any]]:
        """The store's monitor states (``httpMonitors``), each id in ``config``."""
        states = self.driver.get_state(MONITORS_STATE)
        return [s for s in states if isinstance(s, dict)] if isinstance(states, list) else []

    def monitor_folders(self) -> list[dict[str, Any]]:
        """The store's Monitors folders (``httpMonitorFolders``, #9935)."""
        folders = self.driver.get_state(MONITOR_FOLDERS_STATE)
        return [f for f in folders if isinstance(f, dict)] if isinstance(folders, list) else []

    def stop_http_monitor(self) -> None:
        """Stop a running HTTP monitor, if the Stop button is present."""
        if self.driver.exists("http-monitor-stop"):
            self.driver.click("http-monitor-stop")
