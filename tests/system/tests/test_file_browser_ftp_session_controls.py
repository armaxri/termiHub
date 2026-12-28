"""FTP tab: Disconnect / Reconnect in the tab menu, close and quit confirms (#9574).

#9550 put terminal-less connection tabs (``contentType: "file-browser"``, FTP
and FTPS) under the tab session rules a terminal and a remote desktop follow:

* while the session is connected, the tab-strip menu offers **Disconnect**;
  picking it closes the session and the tab rests on "Session ended";
* once it ended, the menu offers **Reconnect**, which connects it again;
* closing a connected FTP tab asks first (``closeLiveSessionConfirm``), and the
  confirm says closing disconnects the file browser from the server;
* the quit dialog lists a connected FTP tab with "Disconnects from the server".

Vitest covers each piece (``FileBrowserTab.sessionControls.test.tsx``,
``utils/fileBrowserClose.test.ts``); this drives them in the real app.

The server is an in-process ``pyftpdlib`` FTP server on loopback (anonymous,
read-only, one file), not the ``ftp-server`` container: what is graded is the
tab, not the FTP protocol (``test_ftp_file_browser_live.py`` covers that against
the fixture), and an in-process server runs on every OS, including the macOS and
Windows lanes that have no Linux container runtime.

The methods share one app and run in order; each opens its own tab.
"""

from __future__ import annotations

import socket
import tempfile
import threading
from pathlib import Path
from typing import Iterator, Optional

import pytest

from termihub_harness import (
    ConnectionsUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    WindowsUi,
    unique_name,
)
from termihub_harness.ui.windows import CLOSE_DIALOG, CLOSE_DIALOG_CANCEL, CLOSE_DIALOG_END

pytestmark = pytest.mark.integration

FTP_HOST = "127.0.0.1"

#: The insecure-FTP pre-connect modal and its Connect Anyway button (#1338).
WARNING_MODAL = "insecure-ftp-warning"
WARNING_CONFIRM = "confirm-dialog-confirm"

#: The terminal-less tab body and its states (``FileBrowserTab.tsx``,
#: ``FileBrowserEndedScreen.tsx``).
FILE_BROWSER_TAB = "file-browser-tab"
FILE_BROWSER_RETRY = "file-browser-tab-retry"
ENDED_SCREEN = "file-browser-tab-ended"
ENDED_CAUSE = "file-browser-tab-ended-cause"
ENDED_RECONNECT = "file-browser-tab-reconnect"

#: The tab menu's session items (``terminalTabMenuItems.tsx``).
MENU_DISCONNECT = "tab-context-disconnect"
MENU_SESSION_ACTION = "tab-context-session-action"

#: The single-tab close confirm and its buttons (``ConfirmSessionCloseDialog``).
CLOSE_CONFIRM = "confirm-session-close-dialog"
CLOSE_CONFIRM_OK = "confirm-dialog-confirm"
CLOSE_CONFIRM_CANCEL = "confirm-dialog-cancel"

#: A disconnect-only row's outcome pill in the quit dialog (``CloseLossList.tsx``, #9592).
OUTCOME_PILL = "close-loss-outcome-disconnect"

#: The red quit counts a disconnect apart from the sessions it ends (#9592).
QUIT_BUTTON_DISCONNECT = "disconnect 1"

#: What the copy says (``app/src/utils/paneSessionCloseCopy.ts``).
CLOSE_WORDING = "disconnects the file browser from the server"
QUIT_OUTCOME = "Disconnects from the server"

#: Budget for the FTP connect (or reconnect) to finish.
CONNECT_TIMEOUT = 45.0


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((FTP_HOST, 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="module")
def ftp_port() -> Iterator[int]:
    """An anonymous, read-only ``pyftpdlib`` server on loopback; yields its port.

    The server thread polls with ``blocking=False`` and closes its own sockets
    once the stop event is set, so the close never races an in-flight poll
    (#1477, see ``test_transfer_checkers.py``).
    """
    from pyftpdlib.authorizers import DummyAuthorizer
    from pyftpdlib.handlers import FTPHandler
    from pyftpdlib.servers import FTPServer

    root = Path(tempfile.mkdtemp(prefix="e2e_ftp_tab_"))
    (root / "readme.txt").write_text("termiHub FTP tab session test\n", encoding="utf-8")
    authorizer = DummyAuthorizer()
    authorizer.add_anonymous(str(root), perm="elr")

    class _Handler(FTPHandler):
        pass

    _Handler.authorizer = authorizer
    port = _free_port()
    server = FTPServer((FTP_HOST, port), _Handler)
    stop = threading.Event()

    def _run() -> None:
        try:
            while not stop.is_set():
                server.serve_forever(timeout=0.1, blocking=False)
        finally:
            server.close_all()

    thread = threading.Thread(target=_run, name="ftp-tab-session-server", daemon=True)
    thread.start()
    try:
        yield port
    finally:
        stop.set()
        thread.join(timeout=5.0)


@pytest.mark.usefixtures("ftp_port")
class TestFtpTabSessionControls(
    SettingsUi, SidebarUi, TabsUi, ConnectionsUi, WindowsUi, SystemTest
):
    """FB-SESSION-01: the FTP tab's menu, close confirm and quit row."""

    connection: Optional[str] = None

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave the tab menu, the insecure-FTP warning, the
        # close confirm or the quit dialog open over the tab strip.
        self.dismiss_modals(CLOSE_DIALOG, WARNING_MODAL)

    @pytest.fixture(autouse=True)
    def _saved_connection(self, ftp_port: int):
        if not type(self).connection:
            name = unique_name("ftp-session-controls")
            self.create_ftp_connection(
                name, host=FTP_HOST, port=ftp_port, tls_mode="none", anonymous=True
            )
            type(self).connection = name
        yield

    # ── driving the app ─────────────────────────────────────────────────────
    def fb_state(self, tab_id: str) -> Optional[str]:
        """The state the tab's pane reported (``fileBrowserTabStates``)."""
        states = self.driver.get_state("fileBrowserTabStates") or {}
        return states.get(tab_id) if isinstance(states, dict) else None

    def wait_connected(self, tab_id: str, what: str) -> None:
        def connected() -> bool:
            if self.driver.exists(WARNING_MODAL):
                # Plain FTP asks before it sends anything in clear text (#1338).
                self.driver.click(WARNING_CONFIRM)
                return False
            if self.driver.exists(FILE_BROWSER_RETRY):
                raise AssertionError(
                    "the FTP connect failed: " + self.driver.get_text(FILE_BROWSER_TAB)
                )
            return self.fb_state(tab_id) == "connected"

        self.wait(connected, timeout=CONNECT_TIMEOUT, what=what)

    def open_ftp_tab(self) -> str:
        """Connect the saved FTP connection in a fresh tab; return its id once connected."""
        assert self.connection
        self.close_all_tabs()
        self.switch_to_connections_sidebar()
        self.connect_connection(self.connection)
        self.wait(lambda: self.driver.exists(WARNING_MODAL), what="the insecure-FTP warning")
        self.driver.click(WARNING_CONFIRM)
        tab_id = self.tab_id_of(self.connection)
        tab = self.find_tab(self.connection) or {}
        assert tab.get("contentType") == "file-browser", tab
        self.wait_connected(tab_id, "the FTP tab to connect")
        return tab_id

    # ── tests ───────────────────────────────────────────────────────────────
    def test_connected_tab_menu_disconnect_ends_the_session(self):
        tab_id = self.open_ftp_tab()
        self.open_tab_menu(tab_id, MENU_DISCONNECT)
        assert self.driver.get_text(MENU_DISCONNECT).strip().startswith("Disconnect")
        assert not self.driver.exists(MENU_SESSION_ACTION), "a connected tab offers no Reconnect"
        self.driver.click(MENU_DISCONNECT)

        self.wait(lambda: self.fb_state(tab_id) == "ended", what="Disconnect to end the session")
        # The tab stays open on "Session ended", with Reconnect.
        self.wait(lambda: self.driver.exists(ENDED_SCREEN), what="the Session ended screen")
        assert self.driver.get_text(ENDED_CAUSE).strip()
        assert self.driver.exists(ENDED_RECONNECT)
        assert tab_id in self.tab_ids()

    def test_ended_tab_menu_reconnect_connects_again(self):
        tab_id = self.open_ftp_tab()
        self.pick_tab_menu_item(tab_id, MENU_DISCONNECT)
        self.wait(lambda: self.driver.exists(ENDED_SCREEN), what="the Session ended screen")

        self.open_tab_menu(tab_id, MENU_SESSION_ACTION)
        assert self.driver.get_text(MENU_SESSION_ACTION).strip().startswith("Reconnect")
        assert not self.driver.exists(MENU_DISCONNECT), "an ended tab offers no Disconnect"
        self.driver.click(MENU_SESSION_ACTION)

        self.wait_connected(tab_id, "Reconnect to connect the FTP tab again")
        assert not self.driver.exists(ENDED_SCREEN)
        assert tab_id in self.tab_ids()

    def test_closing_the_connected_tab_asks_with_the_file_browser_wording(self):
        tab_id = self.open_ftp_tab()
        self.driver.click(f"tab-close-{tab_id}")
        self.wait(lambda: self.driver.exists(CLOSE_CONFIRM), what="the live-session close confirm")
        text = " ".join(self.driver.get_text(CLOSE_CONFIRM).split())
        assert CLOSE_WORDING in text, text

        # Cancel keeps the tab and its session.
        self.driver.click(CLOSE_CONFIRM_CANCEL)
        self.wait(lambda: not self.driver.exists(CLOSE_CONFIRM), what="the confirm to close")
        assert tab_id in self.tab_ids()
        assert self.fb_state(tab_id) == "connected"

        # Confirming closes it.
        self.driver.click(f"tab-close-{tab_id}")
        self.wait(lambda: self.driver.exists(CLOSE_CONFIRM), what="the close confirm again")
        self.driver.click(CLOSE_CONFIRM_OK)
        self.wait(lambda: tab_id not in self.tab_ids(), what="the FTP tab to close")

    def test_quit_lists_the_connected_ftp_tab(self):
        tab_id = self.open_ftp_tab()
        self.request_quit()
        text = " ".join(self.driver.get_text(CLOSE_DIALOG).split())
        assert self.connection and self.connection in text, text
        assert QUIT_OUTCOME in text, text
        assert self.driver.exists(OUTCOME_PILL)
        assert QUIT_OUTCOME in " ".join(self.driver.get_text(OUTCOME_PILL).split())
        # The red quit does not claim the session ends (#9592).
        button = " ".join(self.driver.get_text(CLOSE_DIALOG_END).split())
        assert QUIT_BUTTON_DISCONNECT in button, button

        # Cancel: the app keeps running with the tab connected.
        self.driver.click(CLOSE_DIALOG_CANCEL)
        self.wait(lambda: not self.driver.exists(CLOSE_DIALOG), what="the quit dialog to close")
        assert self.app.is_running()
        assert tab_id in self.tab_ids()
        assert self.fb_state(tab_id) == "connected"
