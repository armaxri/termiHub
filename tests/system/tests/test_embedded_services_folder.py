"""The folder an embedded-services test serves, without an app (#6140).

The Windows nightly failed broadly with "The folder /tmp does not exist": the
helpers served a POSIX path by default. A test's served folder is now a fresh
temp dir of the platform, made by the harness.
"""

from __future__ import annotations

import inspect
import socket
import tempfile
from pathlib import Path

import pytest

from termihub_harness.ui.embedded_services import EmbeddedServicesUi, served_folder


def test_served_folder_is_a_fresh_temp_dir_of_this_platform():
    first, second = served_folder(), served_folder()
    assert first != second
    for folder in (first, second):
        assert folder.is_dir() and folder.is_absolute()
        assert folder == folder.resolve()
        assert folder.is_relative_to(Path(tempfile.gettempdir()).resolve())


def test_served_folder_holds_the_file_it_was_asked_for():
    folder = served_folder("hello.txt", "hi")
    assert (folder / "hello.txt").read_text(encoding="utf-8") == "hi"


def test_no_helper_serves_a_posix_path_by_default():
    for helper in (EmbeddedServicesUi.fill_editor, EmbeddedServicesUi.create_server):
        default = inspect.signature(helper).parameters["root"].default
        assert default is None, f"{helper.__name__} serves {default!r} by default"


# ── port pick + start outcome (#6353) ───────────────────────────────────────
def test_a_tftp_port_is_free_for_udp():
    """TFTP listens on UDP: its port must be one a UDP socket can bind."""
    port = EmbeddedServicesUi.free_port("tftp")
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.bind(("127.0.0.1", port))


class _StatesDriver:
    def __init__(self, entry: dict):
        self.entry = entry

    def get_state(self, key: str):
        assert key == "embeddedServerStates"
        return {"srv-1": self.entry}


def _ui(entry: dict) -> EmbeddedServicesUi:
    ui = EmbeddedServicesUi.__new__(EmbeddedServicesUi)
    ui.driver = _StatesDriver(entry)  # type: ignore[attr-defined]
    return ui


def test_a_start_that_ends_in_error_fails_with_the_apps_reason():
    ui = _ui({"status": "error", "error": "Port 53541 cannot be opened (os error 10013)"})
    with pytest.raises(AssertionError, match="os error 10013"):
        ui._started("srv-1", was_error=False)


def test_an_error_left_from_an_earlier_start_is_waited_past():
    ui = _ui({"status": "error", "error": "old"})
    assert ui._started("srv-1", was_error=True) is False
    ui.driver.entry = {"status": "running"}
    assert ui._started("srv-1", was_error=True) is True
