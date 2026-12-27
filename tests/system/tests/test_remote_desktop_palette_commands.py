"""Remote desktop actions in the command palette, and a bound key in the canvas (#9577).

#9545 made the remote desktop toolbar's actions app commands
(``app/src/services/remoteDesktopCommands.ts``):

* the command palette lists them (Send Ctrl+Alt+Del, Full screen, Scaling,
  Disconnect remote desktop, ...) only while a connected remote desktop tab is
  active, and running one does what the toolbar does;
* Settings ▸ Keyboard can bind them (they ship unbound). A bound key is matched
  in the capture phase, so it runs the action while the canvas holds the
  keyboard, and the key itself never reaches the remote.

Vitest covers the registry, the listing, the runners and the key match. This
drives them in the real app:

* the palette listing, a Scaling command and Disconnect run against the
  ``mock-remote-desktop`` backend built into the system-test app (seeded in
  ``connections.json``, as ``test_remote_desktop_session_controls.py`` does);
* the bound key runs against the scripted VNC server
  (:mod:`termihub_harness.vnc_server`), which records every key event it
  receives. The mock backend only counts input, so it cannot tell Ctrl+Alt+Del
  from the bound key. Both need no container, so the suite runs on every OS.

The binding is seeded in ``settings.json`` (``keybindingOverrides``) before the
app starts, as Settings ▸ Keyboard stores it.
"""

from __future__ import annotations

import json
import sys
import time
from typing import Optional

import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    ConnectionsUi,
    PasswordPromptUi,
    RemoteDesktopUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.vnc_server import ScriptedVncServer

pytestmark = pytest.mark.integration

MAC = sys.platform == "darwin"
CONNECTIONS = "connections.json"

#: The pane states of a connected session (``remoteDesktopLiveness``).
LIVE_STATES = ("active", "resizing")
#: Budget for a session to go live, or to end.
SESSION_TIMEOUT = 60.0

#: The palette (``CommandPalette.tsx``) and a control that is not a terminal or
#: the canvas, to press the palette chord on.
PALETTE_INPUT = "command-palette-input"
SHORTCUT_FOCUS_TARGET = "activity-bar-settings"

#: The commands (``REMOTE_DESKTOP_COMMAND_ACTIONS``) and their palette rows
#: (``PaletteOption.tsx``: ``command-palette-item-<entry key>``).
CAD_ACTION = "remote-desktop-send-ctrl-alt-del"
FULLSCREEN_ACTION = "remote-desktop-toggle-fullscreen"
SCALE_PIXEL_ACTION = "remote-desktop-scale-pixel"
DISCONNECT_ACTION = "remote-desktop-disconnect"


def palette_row(action: str) -> str:
    return f"command-palette-item-command:{action}"


#: (query, action) pairs the palette must list on a remote desktop tab only.
LISTED = (
    ("Send Ctrl+Alt+Del", CAD_ACTION),
    ("Full screen", FULLSCREEN_ACTION),
)

#: The toolbar's Scaling control carries the mode in force (``RemoteDesktopToolbar``).
SCALE_CONTROL = "remote-desktop-scale"

#: The ended overlay's cause line (``RemoteDesktopOverlay.tsx``).
ENDED_CAUSE = "remote-desktop-ended-cause"

#: The key bound to Send Ctrl+Alt+Del: Ctrl+Shift+J. No default uses it, and it
#: is not the canvas's release chord (Ctrl+Alt+Shift).
BOUND_KEY = "j"
BOUND_BINDING = "Ctrl+Shift+J"

#: The keysyms the scripted VNC server records (``crates/core/src/backends/vnc/keymap.rs``):
#: Ctrl+Alt+Del is ControlLeft, AltLeft, Delete pressed, then released in reverse.
KEYSYM_CTRL = "0xffe3"
KEYSYM_ALT = "0xffe9"
KEYSYM_DELETE = "0xffff"
CAD_KEYSYMS = (KEYSYM_CTRL, KEYSYM_ALT, KEYSYM_DELETE)
#: The bound key itself (j / J) and Shift, which must never reach the remote.
FORBIDDEN_KEYSYMS = ("0x6a", "0x4a", "0xffe1")
#: A plain key typed around the bound one, to show the canvas forwards keys.
PLAIN_KEY = "a"
KEYSYM_PLAIN = "0x61"


def _connections_doc(name: str) -> str:
    """A v2 nested connections store holding one mock remote desktop."""
    node = {
        "type": "connection",
        "name": name,
        "config": {"type": "mock-remote-desktop", "config": {"host": "mock"}},
    }
    return json.dumps({"version": "2", "children": [node], "agents": []})


def _key_events(events: list[str]) -> list[tuple[str, str]]:
    """``(keysym, "down"|"up")`` of each ``key #N <keysym> <down|up>`` event."""
    keys = []
    for event in events:
        parts = event.split()
        if len(parts) == 4 and parts[0] == "key":
            keys.append((parts[2], parts[3]))
    return keys


class TestRemoteDesktopPaletteCommands(
    RemoteDesktopUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    TabsUi,
    TerminalUi,
    ConnectionsUi,
    SystemTest,
):
    """RD-PALETTE-01: the remote desktop commands in the palette and a bound key."""

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT
    mock_connection: Optional[str] = None
    #: The scripted VNC server of the running test (it stops with the test).
    vnc: Optional[ScriptedVncServer] = None

    def reset_before_rerun(self) -> None:
        if self.driver.exists(PALETTE_INPUT):
            self.driver.press_key("Escape", PALETTE_INPUT)
        self.dismiss_modals()

    @pytest.fixture(autouse=True)
    def _seeded(self):
        cls = type(self)
        if not cls.mock_connection:
            name = unique_name("rd-palette-mock")
            cls.mock_connection = name

            def seed() -> None:
                (self.config_dir / CONNECTIONS).write_text(
                    _connections_doc(name), encoding="utf-8"
                )
                # The graphical types are experimental (#1680); the binding is
                # what Settings ▸ Keyboard stores for a recorded key.
                self.write_settings_file(
                    experimentalFeaturesEnabled=True,
                    keybindingOverrides=[{"action": CAD_ACTION, "key": BOUND_BINDING}],
                )

            self.restart_app(between=seed)
            self.enable_experimental_features()
        yield

    # ── driving the app ─────────────────────────────────────────────────────
    def rd_state(self, tab_id: str) -> Optional[str]:
        """The session state the tab's pane reported (``remoteDesktopStates``)."""
        states = self.driver.get_state("remoteDesktopStates") or {}
        return states.get(tab_id) if isinstance(states, dict) else None

    def wait_live(self, tab_id: str, what: str) -> None:
        self.wait(
            lambda: (
                self.rd_state(tab_id) in LIVE_STATES
                and self.remote_desktop_phase() == "active"
            ),
            timeout=SESSION_TIMEOUT,
            what=what,
        )

    def open_mock_session(self) -> str:
        """Open the mock remote desktop in a fresh tab; return the tab id once live."""
        assert self.mock_connection
        self.close_all_tabs()
        self.switch_to_connections_sidebar()
        self.connect_connection(self.mock_connection)
        tab_id = self.tab_id_of(self.mock_connection)
        tab = self.find_tab(self.mock_connection) or {}
        assert tab.get("contentType") == "remote-desktop", tab
        self.wait_live(tab_id, "the mock remote desktop to become active")
        return tab_id

    def open_vnc_session(self, request: pytest.FixtureRequest) -> str:
        """Start a scripted VNC server for this test and open a session to it.

        Returns the tab id once the session is live. The server stops when the
        test ends, so each attempt saves a connection to its own port.
        """
        vnc = ScriptedVncServer(width=640, height=480)
        request.addfinalizer(vnc.close)
        self.vnc = vnc
        self.close_all_tabs()
        self.switch_to_connections_sidebar()
        name = unique_name("rd-palette-vnc")
        self.create_vnc_connection(
            name, host="127.0.0.1", port=vnc.port, scale_mode="fit"
        )
        # The server takes no password (security type None); the editor left it
        # empty, so the app may still ask once.
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline and self.remote_desktop_phase() != "active":
            if self.password_prompt_open():
                self.handle_password_prompt("unused")
                break
            time.sleep(0.5)
        tab_id = self.tab_id_of(name)
        self.wait_live(tab_id, "the VNC session to become active")
        return tab_id

    def open_palette(self, query: str) -> None:
        self.driver.press_key(
            "p", SHORTCUT_FOCUS_TARGET, meta=MAC, ctrl=not MAC, shift=not MAC
        )
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, query)
        self.wait(
            lambda: self.driver.get_value(PALETTE_INPUT) == query,
            what=f"the palette to filter by {query!r}",
        )

    def close_palette(self) -> None:
        self.driver.press_key("Escape", PALETTE_INPUT)
        self.wait(
            lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close"
        )

    def run_palette_command(self, query: str, action: str) -> None:
        row = palette_row(action)
        self.open_palette(query)
        self.wait(lambda: self.driver.exists(row), what=f"the palette row {row}")
        assert self.driver.get_attribute(row, "aria-disabled") != "true", (
            f"{row} is listed but unavailable"
        )
        self.driver.click(row)
        self.wait(
            lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close"
        )

    def stays_absent(self, test_id: str, seconds: float = 1.5) -> bool:
        """``test_id`` does not show up within ``seconds``."""
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if self.driver.exists(test_id):
                return False
            time.sleep(0.25)
        return not self.driver.exists(test_id)

    def server_keys(self, since: int) -> list[tuple[str, str]]:
        assert self.vnc
        return _key_events(self.vnc.events()[since:])

    def type_plain_key(self) -> None:
        """Press the plain key on the canvas until the server records it."""
        assert self.vnc
        seen = len(self.vnc.events())
        self.wait(
            lambda: (
                self.driver.press_key(PLAIN_KEY, self.CANVAS),
                (KEYSYM_PLAIN, "down") in self.server_keys(seen),
            )[1],
            timeout=30.0,
            interval=1.0,
            what=f"the {PLAIN_KEY!r} key typed into the canvas to reach the VNC server",
        )

    # ── tests ───────────────────────────────────────────────────────────────
    def test_palette_lists_the_commands_only_on_a_remote_desktop_tab(self):
        self.open_mock_session()
        for query, action in LISTED:
            self.open_palette(query)
            self.wait(
                lambda a=action: self.driver.exists(palette_row(a)),
                what=f"the palette to list {query!r} on a remote desktop tab",
            )
            self.close_palette()

        # On a terminal tab the same queries find none of them.
        self.close_all_tabs()
        self.ensure_terminal()
        tab = self.active_tab() or {}
        assert tab.get("contentType") != "remote-desktop", tab
        for query, action in LISTED:
            self.open_palette(query)
            assert self.stays_absent(palette_row(action)), (
                f"the palette lists {query!r} on a terminal tab"
            )
            self.close_palette()

    def test_palette_scaling_command_changes_the_scale_mode(self):
        self.open_mock_session()
        self.wait(
            lambda: self.driver.exists(SCALE_CONTROL),
            what="the toolbar's Scaling control",
        )
        assert self.driver.get_attribute(SCALE_CONTROL, "data-scale-mode") != "pixel", (
            "the mock session must not start at 1:1 pixel"
        )
        self.run_palette_command("Scaling: 1:1 pixel", SCALE_PIXEL_ACTION)
        self.wait(
            lambda: (
                self.driver.get_attribute(SCALE_CONTROL, "data-scale-mode") == "pixel"
            ),
            what="Scaling: 1:1 pixel to switch the tab's scale mode",
        )

    def test_palette_disconnect_ends_the_session_and_keeps_the_tab(self):
        tab_id = self.open_mock_session()
        self.run_palette_command("Disconnect remote desktop", DISCONNECT_ACTION)
        self.wait(
            lambda: self.rd_state(tab_id) == "closed",
            timeout=SESSION_TIMEOUT,
            what="Disconnect remote desktop to end the session",
        )
        self.wait(
            lambda: self.driver.exists(ENDED_CAUSE), what="the Session ended overlay"
        )
        assert tab_id in self.tab_ids(), "Disconnect closed the tab"

    def test_bound_key_sends_ctrl_alt_del_from_the_captured_canvas(
        self, request: pytest.FixtureRequest
    ):
        self.open_vnc_session(request)
        assert self.vnc

        # The canvas takes the keyboard on a click, and forwards a plain key.
        seen = len(self.vnc.events())
        self.wait(
            lambda: (
                self.driver.click(self.CANVAS),
                any(e.startswith("pointer") for e in self.vnc.events()[seen:]),
            )[1],
            timeout=30.0,
            interval=1.0,
            what="a click on the canvas to reach the VNC server",
        )
        self.type_plain_key()

        # The bound key, pressed in the canvas, sends Ctrl+Alt+Del.
        seen = len(self.vnc.events())
        self.driver.press_key(BOUND_KEY, self.CANVAS, ctrl=True, shift=True)
        self.wait(
            lambda: (KEYSYM_DELETE, "up") in self.server_keys(seen),
            timeout=30.0,
            what="Ctrl+Alt+Del to reach the VNC server",
        )
        # A plain key after it: once it arrives, anything the bound key sent has too.
        self.type_plain_key()
        keys = self.server_keys(seen)

        cad = [k for k in keys if k[0] in CAD_KEYSYMS]
        assert cad == [
            (KEYSYM_CTRL, "down"),
            (KEYSYM_ALT, "down"),
            (KEYSYM_DELETE, "down"),
            (KEYSYM_DELETE, "up"),
            (KEYSYM_ALT, "up"),
            (KEYSYM_CTRL, "up"),
        ], f"not Ctrl, Alt, Delete press then release: {keys}"
        leaked = [k for k in keys if k[0] in FORBIDDEN_KEYSYMS]
        assert not leaked, (
            f"the bound key reached the remote: {leaked} (all keys: {keys})"
        )
        assert {k[0] for k in keys} <= {*CAD_KEYSYMS, KEYSYM_PLAIN}, (
            f"unexpected keys at the server: {keys}"
        )
