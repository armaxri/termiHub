"""The "New ▾" menu retry of ``invoke_file_browser_action`` (app-free).

Nightly 48721981783 (macOS): the file-browser row re-measured while the "…"
menu was open, so "New" moved inline, its sub-menu unmounted, and the "…" menu
stayed open without it. The wait for "New folder" then timed out on both
attempts. The action now closes the menus and looks again.
"""

from __future__ import annotations

from typing import Any

import pytest

from termihub_harness.ui import files
from termihub_harness.ui.files import FilesUi


class _Driver:
    """A toolbar whose first "New" click opens nothing; later ones work."""

    def __init__(self, broken_clicks: int):
        self.broken_clicks = broken_clicks
        self.menu_open = False
        self.calls: list[str] = []

    def exists(self, test_id: str) -> bool:
        if test_id == FilesUi.NEW_MENU:
            return True
        if test_id == FilesUi.NEW_FOLDER:
            return self.menu_open
        return False

    def click(self, test_id: str) -> None:
        self.calls.append(f"click {test_id}")
        if test_id == FilesUi.NEW_MENU:
            if self.broken_clicks:
                self.broken_clicks -= 1
            else:
                self.menu_open = True

    def close_menus(self) -> list[str]:
        self.calls.append("close_menus")
        self.menu_open = False
        return []


class _Ui(FilesUi):
    def __init__(self, driver: _Driver):
        self.driver = driver  # type: ignore[assignment]

    def wait(self, predicate: Any, *, timeout: float = 0, what: str = "", **_: Any) -> Any:
        result = predicate()
        if not result:
            raise AssertionError(f"timed out waiting for {what}")
        return result


@pytest.fixture(autouse=True)
def _short_wait(monkeypatch):
    monkeypatch.setattr(files, "NEW_MENU_ITEM_TIMEOUT", 0.0)


def test_a_new_menu_that_opened_without_its_item_is_closed_and_opened_again():
    driver = _Driver(broken_clicks=1)
    _Ui(driver).invoke_file_browser_action(FilesUi.NEW_FOLDER)
    assert driver.calls == [
        f"click {FilesUi.NEW_MENU}",
        "close_menus",
        f"click {FilesUi.NEW_MENU}",
        f"click {FilesUi.NEW_FOLDER}",
    ]


def test_gives_up_after_three_attempts():
    driver = _Driver(broken_clicks=3)
    with pytest.raises(AssertionError, match="in the 'New' menu"):
        _Ui(driver).invoke_file_browser_action(FilesUi.NEW_FOLDER)
    assert driver.calls.count("close_menus") == 2
