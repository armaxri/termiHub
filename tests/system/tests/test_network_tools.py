"""Network Tools panel UI (NT-01..09).

Drives the Network Tools sidebar (always on since #5858) and each diagnostic tool's panel:
open the panel from a sidebar quick-action and assert its controls render and
are disabled while empty. These are the **portable** cases — they need no
network and assert on the live DOM (panel/control presence, the `disabled`
attribute) the bridge can read.

The cases needing real network I/O (live ping stats, port-scan results, DNS
resolution, HTTP-monitor checks) live in `network-tools-live.test.js` and are
**not** ported here — several reference `data-testid`s that don't yet exist on
the result rows/controls (tracked in #934).
"""

from __future__ import annotations

import pytest

from termihub_harness import (
    NetworkToolsUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
)

pytestmark = pytest.mark.integration


class TestNetworkTools(NetworkToolsUi, SidebarUi, SettingsUi, TabsUi, SystemTest):
    @pytest.fixture(autouse=True)
    def _cleanup_between_tests(self):
        yield
        self.close_all_tabs()
        self.switch_to_connections_sidebar()

    # ── NT-01: sidebar ──────────────────────────────────────────────────────────
    @pytest.mark.smoke
    def test_sidebar_shows_all_quick_actions(self):
        """NT-01: the sidebar lists every quick action, the Local section's
        actions, and New monitor in its toolbar (#8145)."""
        self.open_network_tools_sidebar()
        assert self.driver.exists("network-tools-sidebar")
        for tool in (
            "ping",
            "port-scanner",
            "dns-lookup",
            "wol",
            "open-ports",
            "traceroute",
        ):
            assert self.driver.exists(f"network-quick-action-{tool}"), tool
        assert self.driver.exists("network-new-monitor")

    # ── NT-02..07: each tool panel opens with its controls ──────────────────────
    def test_ping_panel_opens_with_controls(self):
        """NT-02: Ping panel — host input + Start, disabled while host empty."""
        self.open_tool_panel("ping", "ping-panel")
        assert self.driver.exists("ping-host")
        assert self.driver.exists("ping-start")
        assert self.is_disabled("ping-start")

    def test_port_scanner_panel_opens_with_controls(self):
        """NT-03: Port Scanner — host/ports inputs + Run, disabled while empty."""
        self.open_tool_panel("port-scanner", "port-scanner-panel")
        assert self.driver.exists("port-scanner-host")
        assert self.driver.exists("port-scanner-ports")
        assert self.driver.exists("port-scanner-run")
        assert self.is_disabled("port-scanner-run")

    def test_dns_lookup_panel_opens_with_controls(self):
        """NT-04: DNS Lookup — hostname input + Run button."""
        self.open_tool_panel("dns-lookup", "dns-lookup-panel")
        assert self.driver.exists("dns-hostname")
        assert self.driver.exists("dns-run")

    def test_traceroute_panel_opens_with_controls(self):
        """NT-06: Traceroute — host input + Run, disabled while host empty."""
        self.open_tool_panel("traceroute", "traceroute-panel")
        assert self.driver.exists("traceroute-host")
        assert self.driver.exists("traceroute-run")
        assert self.is_disabled("traceroute-run")

    def test_wol_panel_opens_with_controls(self):
        """NT-07: Wake-on-LAN — MAC input + Send, disabled while MAC empty."""
        self.open_tool_panel("wol", "wol-panel")
        assert self.driver.exists("wol-mac")
        assert self.driver.exists("wol-send")
        assert self.is_disabled("wol-send")

    def test_wol_send_is_neutral_and_offers_ping_for_a_saved_host(self):
        """NT-07b (#8818): a saved device can hold a host; a send to its MAC says
        only that the packet was sent (no reply comes) and offers "Ping <host>",
        which opens Ping prefilled. The packet goes to loopback, so no network."""
        mac = "02:00:5E:88:18:01"
        host = "wol-8818.invalid"
        self.open_tool_panel("wol", "wol-panel")
        self.driver.type("wol-mac", mac)
        self.driver.type("wol-broadcast", "127.0.0.1")

        # Save the device with a host.
        self.driver.click("wol-save-device")
        self.wait(lambda: self.driver.exists("wol-save-host"), what="the save dialog")
        self.driver.type("wol-save-name", "NT-07b device")
        self.driver.type("wol-save-host", host)
        self.driver.click("confirm-dialog-confirm")
        self.wait(
            lambda: not self.driver.exists("wol-save-modal"), what="the save to finish"
        )

        self.driver.click("wol-send")
        self.wait(lambda: self.driver.exists("wol-sent"), what="the sent line")
        assert self.driver.get_attribute("wol-sent", "data-kind") == "info"
        sent = self.driver.get_text("wol-sent") or ""
        assert f"Packet sent to {mac}" in sent, sent
        assert "no reply" in sent, sent
        assert (self.driver.get_text("wol-sent-ping") or "").strip() == f"Ping {host}"

        self.driver.click("wol-sent-ping")
        self.wait(lambda: self.driver.exists("ping-panel"), what="the Ping panel")
        self.wait(
            lambda: self.driver.get_value("ping-host") == host, what="Ping prefilled"
        )

    def test_http_monitor_panel_opens_with_controls(self):
        """NT-08: HTTP Monitor (via New Monitor) — URL input + Start button."""
        self.open_http_monitor()
        assert self.driver.exists("http-monitor-url")
        assert self.driver.exists("http-monitor-start")

    # ── NT-05: open ports responds to a local query ─────────────────────────────
    def test_open_ports_refresh_returns_a_result(self):
        """NT-05: the Open Ports panel auto-loads listening ports on open, and
        Refresh (a local query) re-fetches — a results footer means the backend
        answered."""
        self.open_tool_panel("open-ports", "open-ports-panel")
        assert self.driver.exists("open-ports-refresh")

        # The panel auto-loads on mount, so the idle "Click “Refresh”" placeholder
        # is replaced by a results footer ("N listening ports") once the backend
        # responds; that footer is the deterministic "it answered" signal (there
        # is always at least the app's own listening socket, and even 0 answers).
        def answered() -> bool:
            # The footer's own test id: the loading placeholder also reads
            # "listening ports", so the panel text alone is no signal (#9211).
            return self.driver.exists("open-ports-footer")

        self.wait(answered, what="Open Ports to auto-load a result")

        # Explicit Refresh re-queries the local backend; it must resolve too.
        self.driver.click("open-ports-refresh")
        self.wait(answered, what="Open Ports to return a result after Refresh")

    # ── NT-09: multiple diagnostic tabs coexist ─────────────────────────────────
    def test_multiple_panels_open_simultaneously(self):
        """NT-09: each tool opens its own tab — opening a second tool doesn't
        close the first. (A hidden tab's panel stays mounted but out of the
        document, #6871/#6873, so coexistence is asserted on the tabs.)"""
        self.open_tool_panel("ping", "ping-panel")
        self.open_network_tools_sidebar()
        self.driver.click("network-quick-action-dns-lookup")
        self.wait(lambda: self.driver.exists("dns-lookup-panel"), what="the DNS panel")
        assert self.find_tab("Ping") is not None
        assert self.find_tab("DNS lookup") is not None
