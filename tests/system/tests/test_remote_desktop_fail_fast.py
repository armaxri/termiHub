"""Unit tests for the remote-desktop connect fail-fast (#6566).

Machinery group (no app): a waiting test fails at once, with the failure
overlay's text, when the tab's connect already failed, instead of running into
its full timeout; a password prompt that follows the failure is not a failure.
"""

from __future__ import annotations

from typing import Iterator

import pytest

from termihub_harness.ui.remote_desktop import RemoteDesktopUi


class _Driver:
    def __init__(self, error_text: str) -> None:
        self.error_text = error_text

    def exists(self, test_id: str) -> bool:
        return test_id == RemoteDesktopUi.OVERLAY_ERROR and bool(self.error_text)

    def get_text(self, test_id: str) -> str:
        return self.error_text if test_id == RemoteDesktopUi.OVERLAY_ERROR else ""


class _Tab(RemoteDesktopUi):
    """A tab whose phase and prompt follow scripted sequences (last value sticks)."""

    def __init__(self, phases: list[str], prompts: list[bool], error_text: str = "") -> None:
        self.driver = _Driver(error_text)  # type: ignore[assignment]
        self._phases: Iterator[str] = iter(phases)
        self._prompts: Iterator[bool] = iter(prompts)
        self._phase = phases[0]
        self._prompt = prompts[0]

    def remote_desktop_phase(self) -> str:
        self._phase = next(self._phases, self._phase)
        return self._phase

    def password_prompt_open(self) -> bool:
        self._prompt = next(self._prompts, self._prompt)
        return self._prompt


def test_a_failed_connect_fails_at_once_with_the_overlay_text():
    tab = _Tab(
        ["error"],
        [False],
        error_text="Connection failed  Spawn failed: VNC error: password check failed!",
    )
    with pytest.raises(AssertionError, match="password check failed!"):
        tab.raise_if_remote_desktop_failed(prompt_grace=0.0)


@pytest.mark.parametrize("phase", ["connecting", "reconnecting", "active", "none"])
def test_a_connect_that_has_not_failed_passes(phase):
    _Tab([phase], [False]).raise_if_remote_desktop_failed(prompt_grace=0.0)


def test_a_password_prompt_after_the_failure_is_not_a_failure():
    # The tab asks for a password the server rejected a connect without (#6566):
    # the overlay shows first, the prompt a moment later.
    tab = _Tab(["error"], [False, False, True], error_text="Authentication failed")
    tab.raise_if_remote_desktop_failed(prompt_grace=2.0)
