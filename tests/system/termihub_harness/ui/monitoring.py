"""Remote system-monitoring status-bar helpers (issue #831).

``MonitoringUi`` reads the monitoring chips in the status bar (cpu/mem/disk) and
drives the host dropdown's refresh / stop-monitoring actions. SSH suites that assert on
monitoring mix this in alongside :class:`~termihub_harness.SystemTest`.
"""

from __future__ import annotations

from typing import Optional

from ..systemtest import DEFAULT_WAIT_TIMEOUT
from .base import HarnessMixin


#: Host-menu lifecycle items and the line under each (#5840); mirrors
#: ``PAUSE_DESCRIPTION`` / ``STOP_DESCRIPTION`` in ``app/src/components/StatusBar/StatusBar.tsx``.
PAUSE_LABEL = "Pause monitoring"
PAUSE_DESCRIPTION = "Keep the numbers, stop updating them"
STOP_LABEL = "Stop monitoring"
STOP_DESCRIPTION = "Remove the numbers until you start it again"


def menu_item_label(text: str, description: str) -> str:
    """The label of a menu item whose text also carries its description line.

    The bridge reads an element's whole text, so a described item reads as
    label plus description (with or without a line break between them).
    """
    text = text.strip()
    if description and text.endswith(description):
        text = text[: -len(description)]
    return text.strip()


class MonitoringUi(HarnessMixin):
    """Read monitoring stats and drive the host refresh / stop-monitoring dropdown."""

    def monitoring_visible(self) -> bool:
        """Whether any monitoring status-bar element is present (any state)."""
        return any(
            self.driver.exists(test_id)
            for test_id in (
                "monitoring-connect-btn",
                "monitoring-loading",
                "monitoring-host",
                "monitoring-cpu",
            )
        )

    def monitoring_host_name(self) -> str:
        """The host the stats describe, as the host chip names it; ``""`` while absent.

        Read from the chip's accessible name ("Host stats: <host>"): beside an
        SSH or telnet tab for the same machine the chip is its icon alone
        (#8717), so its visible text is empty.
        """
        if not self.driver.exists("monitoring-host"):
            return ""
        label = (self.driver.get_attribute("monitoring-host", "aria-label") or "").strip()
        prefix = "Host stats: "
        return label[len(prefix):] if label.startswith(prefix) else ""

    def monitoring_stats(self) -> Optional[dict[str, str]]:
        """The connected monitoring stats (cpu/mem/disk text), or None."""
        if not self.driver.exists("monitoring-cpu"):
            return None
        return {
            "cpu": self.driver.get_text("monitoring-cpu"),
            "mem": self.driver.get_text("monitoring-mem"),
            "disk": self.driver.get_text("monitoring-disk"),
        }

    def wait_for_monitoring_stats(self, *, timeout: float = DEFAULT_WAIT_TIMEOUT) -> dict[str, str]:
        """Poll until monitoring has connected and shows stats; return them."""
        return self.wait(
            self.monitoring_stats, timeout=timeout, what="monitoring stats to appear"
        )

    def open_monitoring_dropdown(self) -> None:
        """Click the monitoring host chip to open its refresh / stop-monitoring menu."""
        self.driver.click("monitoring-host")
        self.wait(
            lambda: self.driver.exists("monitoring-stop"),
            what="the monitoring dropdown",
        )

    def close_monitoring_dropdown(self) -> None:
        """Close the host menu if it is open (idempotent).

        An open Radix menu makes the rest of the app inert (``pointer-events:
        none`` on the body), so a step that leaves it open fails the next click
        anywhere, e.g. a tab's close button "covered by <html>" (2026-11-28).
        """
        if not self.driver.exists("monitoring-stop"):
            return
        self.driver.press_key("Escape", "monitoring-stop")
        self.wait(
            lambda: not self.driver.exists("monitoring-stop"),
            what="the monitoring dropdown to close",
        )

    def monitoring_stop(self) -> None:
        """Open the monitoring dropdown and click "Stop monitoring" (#5750)."""
        self.open_monitoring_dropdown()
        self.driver.click("monitoring-stop")
