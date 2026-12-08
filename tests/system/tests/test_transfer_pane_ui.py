"""Unit tests for TransferPaneUi's row wait against a virtualized pane (#6881).

Machinery group (no app): drives :class:`~termihub_harness.ui.TransferPaneUi`
against a fake driver that reproduces what the transfer view's panes do since
#6656. Each pane's rows are **virtualized** (only a small window is mounted) and
its **filter** box narrows that list.

This is the regression guard for #6881: the transfer-view live grades waited by
refreshing until ``transfer-pane-<side>-row-<name>`` existed, which never happens
for a row that sorts past the window (the Windows sshd home holds ~25 folders,
which sort before files). These tests run in the machinery lane, which executes
in CI, unlike the integration lane the live grades run in.
"""

import pytest

from termihub_harness import deadlines, timing
from termihub_harness.ui import TransferPaneUi, transfer_pane_row_testid


class FakeVirtualizedPanes:
    """A driver double: two filterable panes that mount only their first rows.

    Mirrors ``TransferPane.tsx``: entries are filtered (case-insensitive
    substring, per ``filterEntries``) and only the first ``WINDOW`` survivors get
    a row node, as ``@tanstack/react-virtual`` mounts the visible window only.
    Testids are literal on purpose: the double describes the app's DOM.
    """

    WINDOW = 5

    def __init__(self, local=(), remote=()):
        self.names = {"local": list(local), "remote": list(remote)}
        self.filters = {"local": "", "remote": ""}
        self.refreshes = {"local": 0, "remote": 0}

    def _mounted(self, side):
        query = self.filters[side].strip().lower()
        shown = [n for n in self.names[side] if query in n.lower()]
        return shown[: self.WINDOW]

    def exists(self, test_id):
        for side in ("local", "remote"):
            prefix = f"transfer-pane-{side}-"
            if not test_id.startswith(prefix):
                continue
            rest = test_id[len(prefix) :]
            if rest in ("filter", "refresh"):
                return True
            if rest.startswith("row-"):
                return rest[len("row-") :] in self._mounted(side)
        return False

    def type(self, test_id, text):
        for side in ("local", "remote"):
            if test_id == f"transfer-pane-{side}-filter":
                self.filters[side] = text

    def click(self, test_id):
        for side in ("local", "remote"):
            if test_id == f"transfer-pane-{side}-refresh":
                self.refreshes[side] += 1


class _Panes(TransferPaneUi):
    """TransferPaneUi bound to a fake driver (SystemTest supplies the real one)."""

    def __init__(self, driver):
        self.driver = driver


# The Windows sshd home's shape: ~25 folders sort before the new file (#6881).
HOME = [f"Folder{i:02d}" for i in range(25)] + ["sys-tv-up-1234.txt"]


def test_testid_matches_the_pane_row():
    assert transfer_pane_row_testid("remote", "a.txt") == "transfer-pane-remote-row-a.txt"


def test_finds_a_row_that_sorts_past_the_mounted_window():
    """The regression: the row has no DOM node until the filter narrows to it."""
    driver = FakeVirtualizedPanes(remote=HOME)
    panes = _Panes(driver)
    assert not driver.exists(transfer_pane_row_testid("remote", "sys-tv-up-1234.txt"))

    panes.wait_for_transfer_pane_row("remote", "sys-tv-up-1234.txt", timeout=5)

    assert panes.transfer_pane_row_exists("remote", "sys-tv-up-1234.txt")


def test_filters_only_the_pane_it_waits_on():
    """The other pane keeps its full listing (and its selection)."""
    driver = FakeVirtualizedPanes(local=HOME, remote=HOME)
    panes = _Panes(driver)

    panes.wait_for_transfer_pane_row("remote", "sys-tv-up-1234.txt", timeout=5)

    assert driver.filters == {"local": "", "remote": "sys-tv-up-1234.txt"}
    assert driver.refreshes["local"] == 0


def test_refreshes_while_polling_for_a_row_that_lands_late():
    """An upload lands on the host first; the pane lists it only on a refresh."""
    driver = FakeVirtualizedPanes(remote=HOME[:-1])
    panes = _Panes(driver)
    original_click = driver.click

    def click(test_id):
        original_click(test_id)
        if driver.refreshes["remote"] == 2:
            driver.names["remote"].append("late.txt")

    driver.click = click

    panes.wait_for_transfer_pane_row("remote", "late.txt", timeout=15)

    assert driver.refreshes["remote"] >= 2
    assert panes.transfer_pane_row_exists("remote", "late.txt")


def test_needs_no_refresh_for_a_row_already_listed():
    driver = FakeVirtualizedPanes(local=["a.txt"])
    panes = _Panes(driver)

    panes.wait_for_transfer_pane_row("local", "a.txt", timeout=5, refresh_every=0)

    assert driver.refreshes["local"] == 0


def test_clear_restores_the_full_listing():
    driver = FakeVirtualizedPanes(remote=HOME)
    panes = _Panes(driver)
    panes.wait_for_transfer_pane_row("remote", "sys-tv-up-1234.txt", timeout=5)

    panes.clear_transfer_pane_filter("remote")

    assert driver.filters["remote"] == ""
    assert panes.transfer_pane_row_exists("remote", "Folder00")


def test_times_out_for_a_row_that_never_lists(monkeypatch):
    """Filtering must not mask a missing entry, and the timeout is its own op."""
    monkeypatch.setattr(deadlines, "CONTENDED", False)
    monkeypatch.setattr(deadlines, "DEBUG_SCALE", 1.0)
    panes = _Panes(FakeVirtualizedPanes(remote=HOME))

    with pytest.raises(
        AssertionError,
        match="timed out waiting for transfer-pane row 'ghost.txt' in the 'remote' pane",
    ):
        panes.wait_for_transfer_pane_row("remote", "ghost.txt", timeout=0.05)

    row = {r["op"]: r for r in timing.summarize()}[deadlines.TRANSFER_PANE_ROW_OP]
    assert row["timeouts"] >= 1
    label = "transfer-pane row 'ghost.txt' in the 'remote' pane"
    assert timing.wait_label(label) == deadlines.TRANSFER_PANE_ROW_OP
