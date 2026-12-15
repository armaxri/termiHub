"""Dual-pane transfer view helpers: find a row in a virtualized pane (#6881).

Each pane of the transfer view (``TransferPane.tsx``) windows its rows with
``@tanstack/react-virtual`` since #6656, the same way the Files sidebar does
(#1582): only the rows inside the visible window plus overscan have a DOM node.
A row that sorts below the window, such as a new file in a home dir with ~25
folders (folders sort first), has **no** ``transfer-pane-<side>-row-<name>`` node
at all, so a naive "refresh until the row exists" wait can never succeed.

:class:`TransferPaneUi` finds a row the way a user would: it types the name into
the pane's filter box (``transfer-pane-<side>-filter``, added by #6656), which
narrows the listing until the row is inside the mounted window. It is the
transfer-view counterpart of :meth:`~termihub_harness.ui.FilesUi.wait_for_file_row`.
"""

from __future__ import annotations

import time

from .. import deadlines, timing
from ..systemtest import DEFAULT_WAIT_TIMEOUT
from .base import HarnessMixin

#: The two panes of the transfer view.
TRANSFER_PANE_SIDES = ("local", "remote")


def transfer_pane_row_testid(side: str, name: str) -> str:
    """The ``data-testid`` of ``name``'s row in the ``local`` / ``remote`` pane.

    Present in the DOM only while the row is inside the pane's mounted window;
    see :meth:`TransferPaneUi.wait_for_transfer_pane_row`, which filters to the
    entry rather than assuming every listed entry has a node.
    """
    return f"transfer-pane-{side}-row-{name}"


def transfer_pane_filter_testid(side: str) -> str:
    """The ``data-testid`` of the ``local`` / ``remote`` pane's filter box."""
    return f"transfer-pane-{side}-filter"


def transfer_pane_refresh_testid(side: str) -> str:
    """The ``data-testid`` of the ``local`` / ``remote`` pane's Refresh button."""
    return f"transfer-pane-{side}-refresh"


class TransferPaneUi(HarnessMixin):
    """Find, filter and refresh rows in the transfer view's two panes."""

    def transfer_pane_row_exists(self, side: str, name: str) -> bool:
        """Whether ``name``'s row in the ``side`` pane is mounted right now."""
        return self.driver.exists(transfer_pane_row_testid(side, name))

    def filter_transfer_pane(self, side: str, query: str) -> None:
        """Narrow the ``side`` pane to entries whose name contains ``query``.

        Matching is case-insensitive and substring-based (``filterEntries`` in
        ``app/src/utils/fileBrowserNav.ts``, shared with the Files sidebar). Passing
        ``""`` clears the filter. Entering another folder clears it too.
        """
        self.driver.type(transfer_pane_filter_testid(side), query)

    def clear_transfer_pane_filter(self, side: str) -> None:
        """Drop the ``side`` pane's filter so the full listing shows again."""
        self.filter_transfer_pane(side, "")

    def refresh_transfer_pane(self, side: str) -> None:
        """Re-list the ``side`` pane's folder through its Refresh button."""
        self.driver.click(transfer_pane_refresh_testid(side))

    def wait_for_transfer_pane_row(
        self,
        side: str,
        name: str,
        *,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        refresh_every: float = 2.0,
    ) -> None:
        """Poll until ``name`` lists in the ``side`` pane, filtering to it.

        The pane is virtualized, so this types ``name`` into the pane's filter
        box on every tick. That brings the row into the mounted window wherever
        it sorts. The filter is re-applied each tick rather than once, because
        entering a folder clears it, and re-typing the same value is a no-op for
        React's controlled input.

        A pane re-reads its folder only on navigation or Refresh, so a file that
        lands from a transfer or the host is not in the cached listing. This
        refreshes every ``refresh_every`` seconds while polling (0 never
        refreshes). Refreshing keeps the filter.

        The filter is **left applied** on return: the row's DOM node exists only
        because of it, and callers click or drag the row next. Call
        :meth:`clear_transfer_pane_filter` when a test needs the whole listing.
        """
        # Its own poll loop (not SystemTest.wait), so it records its own timing
        # sample under a named op and takes that op's deadline (#4216).
        op = deadlines.TRANSFER_PANE_ROW_OP
        budget = deadlines.ui_budget(timeout, op)
        started = time.monotonic()
        deadline = started + budget
        refresh = transfer_pane_refresh_testid(side)
        filter_box = transfer_pane_filter_testid(side)
        next_refresh = 0.0  # refresh on the first tick
        while time.monotonic() < deadline:
            now = time.monotonic()
            if refresh_every and now >= next_refresh and self.driver.exists(refresh):
                self.driver.click(refresh)
                next_refresh = now + refresh_every
            if self.driver.exists(filter_box):
                self.filter_transfer_pane(side, name)
            if self.transfer_pane_row_exists(side, name):
                timing.record(op, time.monotonic() - started, budget)
                return
            time.sleep(0.5)  # the folder changes only on a refresh, so poll gently
        timing.record(op, time.monotonic() - started, budget, timed_out=True)
        raise AssertionError((
            f"timed out waiting for transfer-pane row {name!r} in the {side!r} pane"
        ))
