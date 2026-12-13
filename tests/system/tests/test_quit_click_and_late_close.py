"""Unit tests for two harness races the 2026-12-11 nightly surfaced.

No app: scripted drivers stand in for the bridge.

* ``Driver.click_ending_app`` — confirming a quit dialog ends the app, which
  can close the window's socket before the click's reply is sent (MT-WIN-04 on
  macOS). That lost reply is the expected outcome; other refusals still raise.
* ``TabsUi.close_tab`` — a live-session confirm that opened after the previous
  close's settle covers the next close button (the Windows rerun of the "This
  PC" test). It is confirmed before the next close click.
"""

from __future__ import annotations

import pytest

from termihub_harness.bridge import BridgeError, Driver
from termihub_harness.ui.tabs import TabsUi


# ── Driver.click_ending_app ─────────────────────────────────────────────────
def _driver_raising(exc: BridgeError | None) -> Driver:
    driver = Driver.__new__(Driver)
    clicks: list[str] = []

    def click(test_id: str, force: bool = False) -> None:
        clicks.append(test_id)
        if exc is not None:
            raise exc

    driver.click = click  # type: ignore[method-assign]
    driver.clicks = clicks  # type: ignore[attr-defined]
    return driver


def test_click_ending_app_swallows_the_reply_the_quit_cut_off():
    driver = _driver_raising(BridgeError("", "bridge connection closed"))
    driver.click_ending_app("close-window-decision-end")
    assert driver.clicks == ["close-window-decision-end"]  # type: ignore[attr-defined]


def test_click_ending_app_still_raises_a_refused_click():
    refused = BridgeError("click", 'no element with data-testid="close-window-decision-end"')
    driver = _driver_raising(refused)
    with pytest.raises(BridgeError, match="no element"):
        driver.click_ending_app("close-window-decision-end")


def test_click_ending_app_passes_a_normal_click_through():
    driver = _driver_raising(None)
    driver.click_ending_app("close-window-decision-end")
    assert driver.clicks == ["close-window-decision-end"]  # type: ignore[attr-defined]


# ── TabsUi.close_tab with a late live-session dialog ────────────────────────
class _LateDialogDriver:
    """Two live tabs; the first close's confirm dialog is already open."""

    def __init__(self) -> None:
        self.tabs = ["t1", "t2"]
        self.open_dialog: str | None = "confirm-session-close-dialog"
        self.pending_close = "t1"
        self.clicks: list[str] = []

    def exists(self, test_id: str) -> bool:
        return test_id == self.open_dialog

    def click(self, test_id: str, force: bool = False) -> None:
        self.clicks.append(test_id)
        if test_id.startswith("tab-close-"):
            if self.open_dialog:
                raise BridgeError("click", f"{test_id} is covered by {self.open_dialog}")
            # This close's dialog arrives late again: after the fixed settle.
            self.pending_close = test_id.removeprefix("tab-close-")
            return
        if test_id == "confirm-dialog-confirm" and self.open_dialog:
            self.open_dialog = None
            self.tabs.remove(self.pending_close)


class _Tabs(TabsUi):
    def __init__(self, driver: _LateDialogDriver) -> None:
        self.driver = driver  # type: ignore[assignment]

    def _all_tabs(self):
        return [{"id": tab} for tab in self.driver.tabs]  # type: ignore[attr-defined]

    def wait(self, predicate, *, timeout=0, interval=0, what=""):
        result = predicate()
        if not result:
            raise AssertionError(f"timed out waiting for {what}")
        return result


def test_close_tab_confirms_a_dialog_left_open_by_the_previous_close(monkeypatch):
    monkeypatch.setattr("termihub_harness.ui.tabs.time.sleep", lambda _s: None)
    driver = _LateDialogDriver()
    _Tabs(driver).close_tab("t2")
    # The stale dialog was answered first (closing t1), then t2's close clicked.
    assert driver.clicks[:2] == ["confirm-dialog-confirm", "tab-close-t2"]
    assert driver.tabs == ["t2"]
