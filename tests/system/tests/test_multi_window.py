"""Multi-window journeys, driven end-to-end over the multi-window bridge.

Each native window runs its own page, store, and bridge socket, so a suite can
address any window by label (``self.driver.window("win-1")``). This drives the
journeys that used to be verified only by hand:

* open a second window with the real "New Window" shortcut (#1902), and close
  an empty one without any prompt;
* move a live terminal tab into it and check the session keeps producing output
  (the #1900 re-parent — the backend PTY never restarts);
* move a whole panel into it with "Move all to window" (#8685);
* restart and check the windowed layout comes back (#1925);
* close a window that owns a live tab and check the configured close policy —
  the detach-vs-terminate dialog, Cancel keeps the window, Move re-parents the
  tab into the surviving window (#1903);
* on Linux/Windows, closing the **last** window quits the app (#1903 per-OS
  quit policy).

The OS-native macOS behaviour — the app staying alive in the Dock after its
last window closes, and Cmd+Q (``MT-WIN-01``/``02``) — is graded with real OS
events aimed at the test instance's PID in ``test_os_input_macos_app.py``.

Runs in the nightly integration lane (Linux and Windows; macOS too, minus the
last-window quit check). The suite drives POSIX-agnostic ``echo`` only, so the
Windows default shell (PowerShell) needs no Git Bash.
"""

from __future__ import annotations

import sys
import uuid

import pytest

from termihub_harness import SettingsUi, SystemTest, TerminalUi, WindowsUi
from termihub_harness.bridge import Driver
from termihub_harness.projection import ProjectionHarness
from termihub_harness.ui.terminal import NEW_TERMINAL
from termihub_harness.ui.windows import (
    CLOSE_DIALOG,
    CLOSE_DIALOG_CANCEL,
    CLOSE_DIALOG_END,
    CLOSE_DIALOG_MOVE,
    CLOSE_DIALOG_MOVE_ROW,
    CLOSE_DIALOG_TERMINATE_ROW,
    find_tab_by_session,
    last_session_window_tab_count,
    last_session_windows,
    window_tabs,
)

pytestmark = pytest.mark.integration


def _marker(tag: str) -> str:
    return f"MW_{tag}_{uuid.uuid4().hex[:8]}"


def _ask_before_every_close(test: SettingsUi) -> None:
    """Make every close of a live session ask, whatever runs in it.

    Under the default "Only when a program is running", a window whose shells
    all sit idle at their prompt closes without the decision dialog (#6805).
    The journeys below are about that dialog, so they ask for it always. Chosen
    in Settings and saved to ``settings.json``: a live-region patch is put back
    by the next layout write (#7274).
    """
    test.save_close_live_session_confirm("always")


class TestMultiWindow(ProjectionHarness, WindowsUi, TerminalUi, SettingsUi, SystemTest):
    """Open → move a live tab → restart/restore → close-with-live-tabs, in order.

    Methods run in definition order against one app, but each re-establishes the
    precondition it needs (a second window, a live tab in it), so a single test
    rerun on its own still exercises its journey.
    """

    # ── Setup helpers ────────────────────────────────────────────────────────
    def _second_window(self) -> Driver:
        return self.secondary_window() or self.open_new_window()

    def _open_terminal_in_main(self) -> str:
        """Open a fresh terminal tab in the main window; return its tab id."""
        before = {tab.get("id") for tab in window_tabs(self.driver)}
        self.driver.click(NEW_TERMINAL)
        tab_id = self.wait(
            lambda: next(
                (t["id"] for t in window_tabs(self.driver) if t.get("id") not in before),
                None,
            ),
            what="a new terminal tab in the main window",
        )
        self.wait(
            lambda: self.driver.read_terminal(tab_id).strip(),
            what="the new terminal's shell prompt",
        )
        return tab_id

    def _live_tab_in(self, target: Driver) -> tuple[str, str]:
        """Move a fresh, live terminal into ``target``; return (session id, tab id)."""
        source_tab = self._open_terminal_in_main()
        session_id = self.live_session_id(self.driver, source_tab)
        before = _marker("BEFORE")
        self.echo_in_terminal(self.driver, source_tab, before)

        self.move_tab_to_window(self.driver, source_tab, target.window_label)
        moved = self.wait_for_session_tab(target, session_id)
        # The destination re-attaches to the running session and replays its
        # scrollback, so output printed before the move is visible there.
        self.wait_for_terminal_text(target, moved["id"], before)
        return session_id, moved["id"]

    def _window_with_live_tab(self) -> tuple[Driver, str, str]:
        """A secondary window holding a live terminal tab: (driver, session, tab)."""
        window = self._second_window()
        for tab in window_tabs(window):
            if tab.get("contentType", "terminal") == "terminal" and tab.get("sessionId"):
                return window, tab["sessionId"], tab["id"]
        session_id, tab_id = self._live_tab_in(window)
        return window, session_id, tab_id

    def _save_restore_mode(self, mode: str) -> None:
        """Choose ``restoreLastSessionMode`` in Settings and wait until it is saved.

        The harness seeds ``never`` (#6261), and under ``never`` the app keeps
        no session at all: ``saveLastSession`` skips the write. A test that waits
        on ``last-session.json`` must opt in first. A live-region patch would
        not reach ``settings.json`` (#4017), so the next layout write put the
        saved ``never`` back and the relaunch read ``never`` too (#7274).
        """
        self.save_restore_last_session_mode(mode)

    # ── Journeys ─────────────────────────────────────────────────────────────
    def test_new_window_opens_an_addressable_second_window(self):
        before = self.driver.windows()
        second = self.open_new_window()

        assert second.window_label not in before
        assert second.window_label != "main"
        # Each window is its own page and store: the new one knows its label …
        assert second.get_state("windowLabel") == second.window_label
        # … and boots empty (the #1902 empty-window state), independent of main.
        assert window_tabs(second) == []
        # The backend registry agrees both windows exist.
        labels = {w["label"] for w in self.driver.list_windows()}
        assert {"main", second.window_label} <= labels
        # The main window is still the suite's driver and still answers.
        assert self.driver.window_label == "main"
        assert self.driver.get_state("windowLabel") == "main"

    def test_closing_an_empty_window_needs_no_decision(self):
        # An empty window has nothing to lose, so it closes straight away (#1903).
        spare = self.open_new_window()
        label = spare.window_label
        self.request_close(spare)
        spare.wait_until_closed()
        self.wait(
            lambda: label not in {w["label"] for w in self.driver.list_windows()},
            what=f"window {label!r} to leave the backend registry",
        )
        assert not self.close_dialog_open(self.driver)

    def test_moved_live_tab_keeps_its_session_output(self):
        second = self._second_window()
        session_id, moved_tab = self._live_tab_in(second)

        # The tab left the main window …
        self.wait(
            lambda: find_tab_by_session(self.driver, session_id) is None,
            what="the moved tab to leave the main window",
        )
        # … and the same backend session keeps running in the new one.
        after = _marker("AFTER")
        self.echo_in_terminal(second, moved_tab, after)

    def test_move_all_moves_every_tab_of_the_panel(self):
        # "Move all to window" hands the whole panel over in one batch (#8685):
        # every live session arrives in the other window and leaves this one.
        second = self._second_window()
        tabs = [self._open_terminal_in_main(), self._open_terminal_in_main()]
        sessions = [self.live_session_id(self.driver, tab) for tab in tabs]

        self.move_panel_to_window(self.driver, tabs[0], second.window_label)

        for session_id in sessions:
            self.wait_for_session_tab(second, session_id)
        self.wait(
            lambda: all(find_tab_by_session(self.driver, s) is None for s in sessions),
            what="the moved tabs to leave the main window",
        )
        # The main window never closes, even when the move emptied it (#8682).
        assert "main" in {w["label"] for w in self.driver.list_windows()}

    def test_windowed_layout_is_restored_after_restart(self):
        # Opt in to session saving before the layout change the wait below
        # needs: a tab moved while the mode was still "never" wrote no save, and
        # switching the mode alone does not trigger one (#6277). So always move a
        # fresh live tab in after the switch, even into a window left over from
        # an earlier test.
        self._save_restore_mode("always")
        second = self._second_window()
        self._live_tab_in(second)
        label = second.window_label
        # The main window aggregates every window's slice into last-session.json
        # (#1925); wait until the save spans both windows before killing the app.
        # The window is listed (empty) from the moment it opened, so also wait for
        # a save written after the tab moved in: a stale save restores the tab
        # into the main window and the second window comes back empty (#4017).
        self.wait(
            lambda: label in last_session_windows(self.config_dir)
            and last_session_window_tab_count(self.config_dir, label) > 0,
            what=f"last-session.json to record window {label!r} with its tab",
        )

        # settings.json already holds "always", so the relaunch restores.
        self.restart_app()

        # The relaunched main window respawns the saved secondary window and
        # seeds it with its tab groups.
        restored = self.driver.wait_for_window(lambda candidate: candidate != "main")
        restored_tab = self.wait(
            lambda: next(
                (t for t in window_tabs(restored) if t.get("contentType", "terminal") == "terminal"),
                None,
            ),
            what="the restored window's terminal tab",
        )
        self.wait(
            lambda: restored.read_terminal(restored_tab["id"]).strip(),
            what="a shell prompt in the restored window",
        )
        marker = _marker("RESTORED")
        self.echo_in_terminal(restored, restored_tab["id"], marker)
        assert self.driver.window_label == "main"

    def test_closing_a_window_with_live_tabs_follows_the_close_policy(self):
        _ask_before_every_close(self)
        second, session_id, _tab = self._window_with_live_tab()
        label = second.window_label

        # A window that would lose a non-persistent session asks first (#1903).
        self.request_close(second)
        self.wait(lambda: second.exists(CLOSE_DIALOG), what="the close decision dialog")
        # The rows follow the focused Move tabs (#6474): the shell moves.
        assert second.exists(CLOSE_DIALOG_MOVE_ROW), "local shell should read 'Moves to …'"
        assert not second.exists(CLOSE_DIALOG_TERMINATE_ROW)

        # Cancel keeps the window and its session.
        second.click(CLOSE_DIALOG_CANCEL)
        self.wait(lambda: not second.exists(CLOSE_DIALOG), what="the dialog to dismiss")
        assert second.is_connected
        assert find_tab_by_session(second, session_id) is not None

        # Move re-parents the live tab into the surviving window, then closes.
        self.request_close(second)
        self.wait(lambda: second.exists(CLOSE_DIALOG_MOVE), what="the Move tabs action")
        second.click(CLOSE_DIALOG_MOVE)
        second.wait_until_closed()
        # Closing one window must not take the surviving window's page with it.
        # On macOS this once failed with the main window's socket closed as well
        # (#4861); fail on that at once, pointing at the evidence, instead of
        # timing out on the registry poll below.
        assert self.driver.is_connected, (
            f"the main window's bridge socket closed when {label!r} closed — see "
            "bridge-events.txt (close code) and probe-diagnostics.txt (app alive?)"
        )
        self.wait(
            lambda: label not in {w["label"] for w in self.driver.list_windows()},
            what=f"window {label!r} to leave the backend registry",
        )

        moved = self.wait_for_session_tab(self.driver, session_id)
        marker = _marker("RESCUED")
        self.echo_in_terminal(self.driver, moved["id"], marker)


@pytest.mark.skipif(
    sys.platform == "darwin",
    reason="macOS keeps the app alive in the Dock after the last window (MT-WIN-01, test_os_input_macos_app.py)",
)
class TestLastWindowQuitPolicy(ProjectionHarness, TerminalUi, SettingsUi, SystemTest):
    """Linux/Windows: closing the last window quits the app (#1903).

    Its own suite (its own app), because the journey ends with the app gone.
    """

    def test_closing_the_last_window_quits_the_app(self):
        _ask_before_every_close(self)
        self.ensure_terminal()
        self.driver.close_window()
        # The main window owns a live local shell and there is no other window
        # to move it to, so the decision dialog offers only Close & end.
        self.wait(lambda: self.driver.exists(CLOSE_DIALOG_END), what="the close decision dialog")
        assert not self.driver.exists(CLOSE_DIALOG_MOVE)
        # Without a move, the rows show the close outcome (#6474).
        assert self.driver.exists(CLOSE_DIALOG_TERMINATE_ROW), "local shell should read 'ended'"
        self.driver.click_ending_app(CLOSE_DIALOG_END)

        self.driver.wait_until_closed()
        self.wait(lambda: not self.app.is_running(), what="the app process to exit")
