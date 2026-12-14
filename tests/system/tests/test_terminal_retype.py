"""Unit tests for typing an idempotent line again when its output is lost (#6361).

Machinery group (no app): stub drivers stand in for the bridge. They model the
nightly's Git Bash over SSH, which ran ``cho …`` for ``echo …`` (the first key
after a resize lost, #6078): only there is the line typed again. Everywhere
else, including the multi-window echoes whose lost input has no known cause,
a line is typed once and a loss fails.
"""

from __future__ import annotations

from typing import Any, Optional

import pytest

from termihub_harness import SystemTest, TerminalUi, deadlines
from termihub_harness.ui import terminal as terminal_module
from termihub_harness.ui.terminal import type_until_shown
from termihub_harness.ui.windows import WindowsUi


#: A size query like the transfer-queue test's: its output never appears in the
#: typed line, so only a run that executed shows the needle.
CMD = "echo TQ_SIZE:$((4+4)):"


@pytest.fixture(autouse=True)
def _short_retype(monkeypatch: pytest.MonkeyPatch) -> None:
    """Retype after 50 ms instead of 8 s so a lost line costs no real time.

    The serial budgets are kept even on the forced-contended machinery leg:
    there a terminal-output wait is raised to its contended deadline (80 s),
    which these stubs, answering at once, do not need.
    """
    monkeypatch.setattr(terminal_module, "RETYPE_AFTER", 0.05)
    monkeypatch.setattr(deadlines, "CONTENDED", False)


class _FastWait:
    """The real ``SystemTest.wait`` with short timeouts and a tight poll."""

    def wait(self, predicate, *, timeout: float = 1.0, interval: float = 0.005, what="condition"):
        return SystemTest.wait(self, predicate, timeout=min(timeout, 1.0), interval=interval, what=what)


class _Term(_FastWait, TerminalUi):
    def __init__(self, driver: Any) -> None:
        self.driver = driver


class _Windows(_FastWait, WindowsUi):
    pass


class _LossyShell:
    """A terminal whose shell loses the first key of the first ``lossy`` lines.

    A line runs like ``echo``: its words after ``echo`` are printed, with the
    pwsh/bash empty-quote concatenation (``MW_''X`` → ``MW_X``) and the one
    arithmetic expansion the tests type (``$((4+4))`` → ``8``) applied. A line
    whose ``e`` was lost runs ``cho`` and prints ``command not found``.
    """

    window_label = "win-1"

    def __init__(self, lossy: int = 1) -> None:
        self.lossy = lossy
        self.typed: list[str] = []
        self.screen = ""

    def terminal_input(self, text: str, tab_id: Optional[str] = None) -> None:
        self.typed.append(text)
        line = text[1:] if len(self.typed) <= self.lossy else text
        self.screen += f"$ {line}\n"
        if line.startswith("echo "):
            self.screen += line[len("echo ") :].replace("''", "").replace("$((4+4))", "8") + "\n"
        else:
            self.screen += f"bash: {line.split()[0]}: command not found\n"

    def read_terminal(self, tab_id: Optional[str] = None, join_full_width_rows: bool = False) -> str:
        return self.screen


def test_a_shown_line_is_typed_once() -> None:
    shell = _LossyShell(lossy=0)
    text = _Term(shell).run_command_for_output(CMD, "TQ_SIZE:8:", msys_after_resize=True)
    assert shell.typed == [CMD]
    assert "\nTQ_SIZE:8:\n" in text


def test_a_line_that_lost_its_first_key_is_typed_again() -> None:
    shell = _LossyShell(lossy=1)
    text = _Term(shell).run_command_for_output(CMD, "TQ_SIZE:8:", msys_after_resize=True)
    assert shell.typed == [CMD, CMD]
    assert "bash: cho: command not found" in text
    assert "\nTQ_SIZE:8:\n" in text


def test_a_line_lost_twice_fails_with_the_terminal_tail() -> None:
    shell = _LossyShell(lossy=2)
    with pytest.raises(AssertionError, match="cho: command not found"):
        _Term(shell).run_command_for_output(
            CMD, "TQ_SIZE:8:", msys_after_resize=True, timeout=0.1
        )
    assert len(shell.typed) == 2


def test_the_stress_switch_types_an_msys_line_once_so_a_loss_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The stress-repeat job counts every lost key (#6361): no retype there.
    monkeypatch.setenv(terminal_module.NO_RETYPE_ENV, "1")
    shell = _LossyShell(lossy=1)
    with pytest.raises(AssertionError, match="cho: command not found"):
        _Term(shell).run_command_for_output(
            CMD, "TQ_SIZE:8:", msys_after_resize=True, timeout=0.1
        )
    assert shell.typed == [CMD]


def test_the_stress_switch_keeps_a_shown_msys_line_passing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(terminal_module.NO_RETYPE_ENV, "1")
    shell = _LossyShell(lossy=0)
    text = _Term(shell).run_command_for_output(CMD, "TQ_SIZE:8:", msys_after_resize=True)
    assert shell.typed == [CMD]
    assert "\nTQ_SIZE:8:\n" in text


def test_a_lost_line_outside_msys_after_a_resize_is_typed_once_and_fails() -> None:
    shell = _LossyShell(lossy=1)
    with pytest.raises(AssertionError, match="cho: command not found"):
        _Term(shell).run_command_for_output(
            CMD, "TQ_SIZE:8:", msys_after_resize=False, timeout=0.1
        )
    assert shell.typed == [CMD]


def test_the_window_echo_types_the_marker_split_so_the_typed_line_never_matches() -> None:
    shell = _LossyShell(lossy=0)
    _Windows().echo_in_terminal(shell, "tab-1", "MW_RESTORED_a664bc51")
    (typed,) = shell.typed
    assert "MW_RESTORED_a664bc51" not in typed
    assert typed.replace("''", "") == "echo MW_RESTORED_a664bc51"


def test_the_window_echo_is_typed_once_and_a_lost_line_fails() -> None:
    # The restored pwsh of nightly 47057400014 kept only `echo MW_RESTO` on
    # screen. That loss has no known cause, so the echo is not retyped: it
    # fails, and the app log's byte record makes the next one diagnosable.
    shell = _LossyShell(lossy=1)
    with pytest.raises(AssertionError, match="MW_RESTORED_a664bc51"):
        _Windows().echo_in_terminal(shell, "tab-1", "MW_RESTORED_a664bc51")
    assert len(shell.typed) == 1


def test_type_until_shown_reports_the_retype(capsys: pytest.CaptureFixture[str]) -> None:
    attempts: list[float] = []

    def shown(limit: float) -> str:
        attempts.append(limit)
        if len(attempts) == 1:
            raise AssertionError("timed out waiting for 'X'")
        return "X"

    assert type_until_shown(lambda: None, shown, what="'X'", timeout=3.0) == "X"
    assert attempts == [0.05, 3.0]
    assert "[#6361] 'X': not shown after 0.05s, typing it again" in capsys.readouterr().err
