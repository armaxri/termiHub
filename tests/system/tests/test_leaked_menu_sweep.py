"""The per-test sweep closes a menu an earlier test left open (#6277).

An open Radix menu makes the page inert, so the next test's first click
failed as "covered by <html>". The sweep closes it and names it, so the
test that leaked it can be found.
"""

from __future__ import annotations

from termihub_harness.bridge import BridgeError
from termihub_harness.systemtest import SystemTest


class _Driver:
    def __init__(self, closed=None, exc=None):
        self._closed = closed or []
        self._exc = exc
        self.calls = 0

    def close_menus(self):
        self.calls += 1
        if self._exc:
            raise self._exc
        return self._closed


def test_names_the_menu_it_closed(capsys):
    driver = _Driver(['data-testid="monitoring-menu"', "body pointer-events: none"])
    SystemTest._close_leaked_menus(driver, "tests/x.py::T::test_next")
    out = capsys.readouterr().out
    assert "[leaked-menu] tests/x.py::T::test_next" in out
    assert 'data-testid="monitoring-menu"; body pointer-events: none' in out


def test_is_quiet_when_nothing_was_open(capsys):
    driver = _Driver([])
    SystemTest._close_leaked_menus(driver, "n")
    assert driver.calls == 1
    assert capsys.readouterr().out == ""


def test_a_bridge_error_is_left_to_the_test(capsys):
    SystemTest._close_leaked_menus(_Driver(exc=BridgeError("closeMenus", "gone")), "n")
    assert capsys.readouterr().out == ""


def test_an_older_driver_without_the_verb_is_skipped():
    SystemTest._close_leaked_menus(object(), "n")
