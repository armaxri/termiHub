"""Unit tests for waiting on a command's last line and the prompt after it (#6353).

Machinery group (no app): a stub driver replays terminal buffers. It models the
nightly's auto-scroll grade on Windows, where ``seq 501 600`` was typed while
PowerShell still ran ``seq 1 500``: the line ``500`` had rendered, the prompt
had not, and the typed line was mangled.
"""

from __future__ import annotations

from typing import Any

import pytest

from termihub_harness import SystemTest, TerminalUi, deadlines
from termihub_harness.ui.terminal import prompt_after_line

SEQ_RUNNING = "PS C:\\Users\\runner> seq 1 500\n" + "\n".join(str(n) for n in range(1, 501))
SEQ_DONE = SEQ_RUNNING + "\nPS C:\\Users\\runner> "


@pytest.fixture(autouse=True)
def _serial_budgets(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep the serial budgets on the forced-contended machinery leg."""
    monkeypatch.setattr(deadlines, "CONTENDED", False)


class _Driver:
    """Returns each buffer in turn, then the last one for good."""

    def __init__(self, *buffers: str) -> None:
        self.buffers = list(buffers)
        self.reads = 0

    def read_terminal(self, tab_id: Any = None) -> str:
        self.reads += 1
        return self.buffers.pop(0) if len(self.buffers) > 1 else self.buffers[0]


class _Term(TerminalUi):
    def __init__(self, driver: _Driver) -> None:
        self.driver = driver

    def wait(self, predicate, *, timeout: float = 1.0, interval: float = 0.005, what="condition"):
        return SystemTest.wait(self, predicate, timeout=min(timeout, 0.3), interval=interval, what=what)


def test_last_line_without_a_prompt_is_not_done():
    assert not prompt_after_line(SEQ_RUNNING, "500")


def test_last_line_then_prompt_is_done():
    assert prompt_after_line(SEQ_DONE, "500")
    assert prompt_after_line("$ seq 1 3\n1\n2\n3\n$ ", "3")


def test_the_echoed_command_line_does_not_count():
    # "seq 1 500" contains "500" but is not the line "500".
    assert not prompt_after_line("PS C:\\> seq 1 500\nPS C:\\> ", "500")


def test_trailing_blank_lines_are_not_a_prompt():
    assert not prompt_after_line(SEQ_RUNNING + "\n\n   \n", "500")


def test_the_last_occurrence_of_the_line_decides():
    # An earlier "3" followed by text must not satisfy a later, still-running "3".
    text = "$ seq 1 3\n1\n2\n3\n$ seq 3 3\n3"
    assert not prompt_after_line(text, "3")


def test_wait_returns_once_the_prompt_follows_the_line():
    driver = _Driver(SEQ_RUNNING, SEQ_RUNNING, SEQ_DONE)
    assert _Term(driver).wait_for_line_then_prompt("500") == SEQ_DONE
    assert driver.reads == 3


def test_wait_times_out_without_a_prompt_and_shows_the_tail():
    with pytest.raises(AssertionError) as exc:
        _Term(_Driver(SEQ_RUNNING)).wait_for_line_then_prompt("500")
    message = str(exc.value)
    assert "the line '500' and the prompt after it" in message
    assert "  | 500" in message
