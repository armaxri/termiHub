"""Remote desktop tab: Disconnect / Reconnect in the tab menu, close and quit confirms (#9556).

#9542 put remote desktop tabs under the tab session rules a terminal follows:

* while the session is live, the tab-strip menu offers **Disconnect**, and
  picking it ends the session; the tab stays open on "Session ended";
* once it ended, the menu offers **Reconnect**, which connects it again;
* closing a live remote desktop asks first (``closeLiveSessionConfirm``), and
  the confirm says closing only disconnects: programs on the remote computer
  keep running;
* the quit dialog lists a live remote desktop with "Disconnects — remote
  programs keep running".

Vitest covers each piece; this drives them in the real app. The remote is the
``mock-remote-desktop`` backend built into the system-test app (a test pattern,
no server), so the suite runs on every OS with no container.

The methods share one app and run in order; each opens its own session.
"""

from __future__ import annotations

import json
from typing import Optional

import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    ConnectionsUi,
    RemoteDesktopUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    WindowsUi,
    unique_name,
)
from termihub_harness.ui.windows import CLOSE_DIALOG, CLOSE_DIALOG_CANCEL, CLOSE_DIALOG_END

pytestmark = pytest.mark.integration

CONNECTIONS = "connections.json"

#: The pane states of a connected session (``remoteDesktopLiveness``).
LIVE_STATES = ("active", "resizing")

#: Budget for the mock session to go live (or live again).
SESSION_TIMEOUT = 60.0

#: The tab menu's session items (``terminalTabMenuItems.tsx``).
MENU_DISCONNECT = "tab-context-disconnect"
MENU_SESSION_ACTION = "tab-context-session-action"

#: The single-tab close confirm and its buttons (``ConfirmSessionCloseDialog``).
CLOSE_CONFIRM = "confirm-session-close-dialog"
CLOSE_CONFIRM_OK = "confirm-dialog-confirm"
CLOSE_CONFIRM_CANCEL = "confirm-dialog-cancel"

#: The ended overlay's cause line (``RemoteDesktopOverlay.tsx``).
ENDED_CAUSE = "remote-desktop-ended-cause"

#: A disconnect-only row's outcome pill in the quit dialog (``CloseLossList.tsx``, #9592).
OUTCOME_PILL = "close-loss-outcome-disconnect"

#: The red quit counts a disconnect apart from the sessions it ends (#9592).
QUIT_BUTTON_DISCONNECT = "disconnect 1"

#: What the copy says (``app/src/utils/paneSessionCloseCopy.ts``).
CLOSE_WORDING = "disconnects the remote desktop"
CLOSE_KEEPS_RUNNING = "Programs on the remote computer keep running"
QUIT_OUTCOME = "Disconnects — remote programs keep running"


def _connections_doc(name: str) -> str:
    """A v2 nested connections store holding one mock remote desktop."""
    node = {
        "type": "connection",
        "name": name,
        "config": {"type": "mock-remote-desktop", "config": {"host": "mock"}},
    }
    return json.dumps({"version": "2", "children": [node], "agents": []})


class TestRemoteDesktopSessionControls(
    RemoteDesktopUi, SettingsUi, SidebarUi, TabsUi, ConnectionsUi, WindowsUi, SystemTest
):
    """RD-SESSION-01: the remote desktop tab's menu, close confirm and quit row."""

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT
    connection: Optional[str] = None

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave the tab menu, the close confirm or the quit
        # dialog open over the tab strip.
        self.dismiss_modals(CLOSE_DIALOG)

    @pytest.fixture(autouse=True)
    def _seeded_connection(self):
        if not type(self).connection:
            name = unique_name("rd-session-controls")
            type(self).connection = name
            self.restart_app(
                between=lambda: (self.config_dir / CONNECTIONS).write_text(
                    _connections_doc(name), encoding="utf-8"
                )
            )
            # The graphical types are experimental (#1680).
            self.enable_experimental_features()
        yield

    # ── driving the app ─────────────────────────────────────────────────────
    def rd_state(self, tab_id: str) -> Optional[str]:
        """The session state the tab's pane reported (``remoteDesktopStates``)."""
        states = self.driver.get_state("remoteDesktopStates") or {}
        return states.get(tab_id) if isinstance(states, dict) else None

    def wait_live(self, tab_id: str, what: str) -> None:
        self.wait(
            lambda: self.rd_state(tab_id) in LIVE_STATES and self.remote_desktop_phase() == "active",
            timeout=SESSION_TIMEOUT,
            what=what,
        )

    def open_session(self) -> str:
        """Open the mock remote desktop in a fresh tab; return the tab id once live."""
        assert self.connection
        self.close_all_tabs()
        self.switch_to_connections_sidebar()
        self.connect_connection(self.connection)
        tab_id = self.tab_id_of(self.connection)
        tab = self.find_tab(self.connection) or {}
        assert tab.get("contentType") == "remote-desktop", tab
        self.wait_live(tab_id, "the mock remote desktop to become active")
        return tab_id

    # ── tests ───────────────────────────────────────────────────────────────
    def test_live_tab_menu_disconnect_ends_the_session(self):
        tab_id = self.open_session()
        self.open_tab_menu(tab_id, MENU_DISCONNECT)
        assert self.driver.get_text(MENU_DISCONNECT).strip().startswith("Disconnect")
        assert not self.driver.exists(MENU_SESSION_ACTION), "a live session offers no Reconnect"
        self.driver.click(MENU_DISCONNECT)

        self.wait(
            lambda: self.rd_state(tab_id) == "closed",
            timeout=SESSION_TIMEOUT,
            what="Disconnect to end the remote desktop session",
        )
        # The tab stays open on "Session ended", worded as the user's own end.
        self.wait(lambda: self.driver.exists(ENDED_CAUSE), what="the Session ended overlay")
        assert "You disconnected" in self.driver.get_text(ENDED_CAUSE)
        assert self.driver.exists(self.RECONNECT)
        assert tab_id in self.tab_ids()

    def test_ended_tab_menu_reconnect_connects_again(self):
        tab_id = self.open_session()
        self.pick_tab_menu_item(tab_id, MENU_DISCONNECT)
        self.wait(lambda: self.driver.exists(ENDED_CAUSE), what="the Session ended overlay")

        self.open_tab_menu(tab_id, MENU_SESSION_ACTION)
        assert self.driver.get_text(MENU_SESSION_ACTION).strip().startswith("Reconnect")
        assert not self.driver.exists(MENU_DISCONNECT), "an ended session offers no Disconnect"
        self.driver.click(MENU_SESSION_ACTION)

        self.wait_live(tab_id, "Reconnect to bring the remote desktop back")
        assert not self.driver.exists(ENDED_CAUSE)
        assert tab_id in self.tab_ids()

    def test_closing_the_live_tab_asks_with_the_remote_desktop_wording(self):
        tab_id = self.open_session()
        self.driver.click(f"tab-close-{tab_id}")
        self.wait(lambda: self.driver.exists(CLOSE_CONFIRM), what="the live-session close confirm")
        text = " ".join(self.driver.get_text(CLOSE_CONFIRM).split())
        assert CLOSE_WORDING in text, text
        assert CLOSE_KEEPS_RUNNING in text, text

        # Cancel keeps the tab and its session.
        self.driver.click(CLOSE_CONFIRM_CANCEL)
        self.wait(lambda: not self.driver.exists(CLOSE_CONFIRM), what="the confirm to close")
        assert tab_id in self.tab_ids()
        assert self.rd_state(tab_id) in LIVE_STATES

        # Confirming closes it.
        self.driver.click(f"tab-close-{tab_id}")
        self.wait(lambda: self.driver.exists(CLOSE_CONFIRM), what="the close confirm again")
        self.driver.click(CLOSE_CONFIRM_OK)
        self.wait(lambda: tab_id not in self.tab_ids(), what="the remote desktop tab to close")

    def test_quit_lists_the_live_remote_desktop(self):
        tab_id = self.open_session()
        self.request_quit()
        text = " ".join(self.driver.get_text(CLOSE_DIALOG).split())
        assert self.connection and self.connection in text, text
        assert QUIT_OUTCOME in text, text
        assert self.driver.exists(OUTCOME_PILL)
        assert QUIT_OUTCOME in " ".join(self.driver.get_text(OUTCOME_PILL).split())
        # The red quit does not claim the session ends (#9592).
        button = " ".join(self.driver.get_text(CLOSE_DIALOG_END).split())
        assert QUIT_BUTTON_DISCONNECT in button, button

        # Cancel: the app keeps running with the session up.
        self.driver.click(CLOSE_DIALOG_CANCEL)
        self.wait(lambda: not self.driver.exists(CLOSE_DIALOG), what="the quit dialog to close")
        assert self.app.is_running()
        assert tab_id in self.tab_ids()
        assert self.rd_state(tab_id) in LIVE_STATES
