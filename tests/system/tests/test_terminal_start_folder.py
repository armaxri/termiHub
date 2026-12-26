"""New terminal in the current folder, and "Open a terminal here" (#8942).

The real-app half of #8847. **New terminal** starts in the folder of the
terminal you are in when that terminal is a local shell whose folder termiHub
knows; **Settings ▸ General ▸ New terminal starts in ▸ Home folder** turns that
off. The file browser offers **Open a terminal here** in its header "…" menu
and in each folder row's menus (the row's "…" button and its right-click
menu), which open New terminal in that folder. Vitest covers the store and the
menus; only this suite proves that the folder reaches the new shell.

Every grade asks the new shell itself: it types ``pwd -P`` into the new tab and
waits for the folder in the output. The folders are made under the system temp
dir and resolved first (macOS's ``/var`` is a link to ``/private/var``), so the
shell's physical folder, the folder termiHub tracks and the folder the browser
shows are the same string.

The app, and so every shell it starts, runs with a scratch ``HOME``,
``ZDOTDIR``, ``XDG_*`` and ``HISTFILE`` (:func:`scratch_shell_env`), so no test
reads or writes the user's dotfiles or history. That scratch ``HOME`` is the
folder a "Home folder" New terminal starts in.

POSIX only: on Windows the default shell is PowerShell, whose folder the app
follows only with Command Marks on, and the folder is graded there by vitest.
"""

from __future__ import annotations

import shutil
import sys
import tempfile
from pathlib import Path
from typing import Callable

import pytest

from termihub_harness import (
    FilesUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    file_row_testid,
    unique_name,
)
from termihub_harness.ui.files import same_local_folder
from termihub_harness.ui.session_log import scratch_shell_env
from termihub_harness.ui.settings import SETTINGS_REGION
from termihub_harness.ui.terminal import terminal_tail

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        sys.platform.startswith("win"),
        reason="the start folder is graded with a POSIX shell's pwd",
    ),
]

#: Settings ▸ General ▸ New terminal starts in, and its two values.
START_FOLDER_SELECT = "settings-new-terminal-start-folder"
START_FOLDER_KEY = "newTerminalStartFolder"
CURRENT_FOLDER = "current"
HOME_FOLDER = "home"
#: "Open a terminal here" in the header's "…" menu.
OPEN_HERE_HEADER = "file-browser-open-terminal-here"
#: "Open a terminal here" in a folder row's right-click menu and its "…" menu.
OPEN_HERE_CONTEXT = "context-file-open-terminal-here"
OPEN_HERE_ROW_MENU = "file-menu-open-terminal-here"
#: What the new shell prints before its physical folder.
PWD_MARK = "THUB_PWD="


def pwd_lines(text: str) -> list[str]:
    """The lines of terminal ``text`` that the ``pwd`` echo printed, stripped.

    A whole line, not a substring: the workspace's path is the start of its
    sub-folder's path, so a substring match would pass a shell in the wrong one.
    The typed command line holds ``$(pwd -P)``, never a path, so it is not one.
    """
    return [
        line.strip() for line in text.splitlines() if line.strip().startswith(PWD_MARK)
    ]


def row_menu_button(name: str) -> str:
    """The "…" button of the file-browser row for entry ``name``."""
    return f"file-row-menu-{name}"


class TestTerminalStartFolder(
    SettingsUi, FilesUi, SidebarUi, TerminalUi, TabsUi, SystemTest
):
    """Where New terminal and "Open a terminal here" start the new shell."""

    home: Path

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        root = Path(tempfile.mkdtemp(prefix="thub_start_folder_home_")).resolve()
        request.addfinalizer(lambda: shutil.rmtree(root, ignore_errors=True))
        cls.home = root
        return scratch_shell_env(root)

    @pytest.fixture(autouse=True)
    def _workspace(self, request: pytest.FixtureRequest):
        """A fresh folder per test, resolved, with a sub-folder; removed afterwards."""
        root = Path(tempfile.mkdtemp(prefix="thub_start_folder_")).resolve()
        sub = root / f"here_{unique_name('sub')}"
        sub.mkdir()
        request.instance.workspace = root
        request.instance.sub = sub
        try:
            yield root
        finally:
            shutil.rmtree(root, ignore_errors=True)

    workspace: Path
    sub: Path

    def reset_before_rerun(self) -> None:
        self.dismiss_modals()
        self.close_all_tabs()

    # ── helpers ──────────────────────────────────────────────────────────
    def _choose_start_folder(self, value: str) -> None:
        """Pick New terminal starts in ▸ ``value`` like a user; close Settings after.

        Idempotent (#9239): ``current`` is the default, so on a fresh profile
        the select already shows it and picking it again changes nothing, fires
        no save and leaves the key unset. When the setting already resolves to
        ``value`` there is nothing to pick.
        """
        stored = self.projection_region_cache(SETTINGS_REGION).get(START_FOLDER_KEY)
        effective = CURRENT_FOLDER if stored is None else stored
        if effective != value:
            self.select_setting(
                "general", START_FOLDER_SELECT, value, key=START_FOLDER_KEY, expected=value
            )
        self.close_all_tabs()

    def _active_tab_id(self) -> str:
        tab_id = (self.active_tab() or {}).get("id")
        assert tab_id, "expected an active terminal tab"
        return tab_id

    def _terminal_in(self, folder: Path) -> str:
        """Open a terminal, ``cd`` it into ``folder`` and wait until termiHub tracks it.

        The Files sidebar stays hidden while the shell changes folder. Returns
        the tab's id.
        """
        self.switch_to_connections_sidebar()
        self.ensure_terminal()
        tab_id = self._active_tab_id()
        self.run_command(f'cd "{folder}"')
        self.wait(
            lambda: same_local_folder(
                str((self.driver.get_state("tabCwds") or {}).get(tab_id) or ""),
                str(folder),
            ),
            what=f"tab {tab_id} to report the folder {folder}",
        )
        return tab_id

    def _opens_new_tab(self, action: Callable[[], None]) -> str:
        """Run ``action``; wait for the one new tab it opens to be active with a prompt."""
        before = set(self.tab_ids())
        action()
        tab_id = self.wait(
            lambda: next(iter(set(self.tab_ids()) - before), None),
            what="the new terminal tab",
        )
        self.wait(
            lambda: (self.active_tab() or {}).get("id") == tab_id,
            what="the new terminal tab to become active",
        )
        self.wait(self._active_terminal_ready, what="the new terminal's prompt")
        return tab_id

    def _assert_shell_in(self, tab_id: str, folder: Path) -> None:
        """The shell of tab ``tab_id`` (the active one) reports ``folder`` as its folder."""
        self.run_command(f'echo "{PWD_MARK}$(pwd -P)"')
        want = f"{PWD_MARK}{folder}"
        last = ""

        def reported() -> bool:
            nonlocal last
            last = self.driver.read_terminal(tab_id)
            return want in pwd_lines(last)

        try:
            self.wait(reported, what=f"the new shell to report {folder}")
        except AssertionError as exc:
            raise AssertionError(
                f"{exc}\nthe terminal shows:\n{terminal_tail(last)}"
            ) from None

    def _browser_in_workspace(self, tab_id: str) -> None:
        """Make ``tab_id`` active and wait until the Files sidebar lists the workspace."""
        self.switch_to_tab(tab_id)
        self.switch_to_files_sidebar()
        self.wait_for_file_browser_folder(str(self.workspace))
        self.wait_file_browser_settled()
        self.wait_for_file_row(self.sub.name)

    # ── New terminal ─────────────────────────────────────────────────────
    def test_new_terminal_starts_in_the_current_terminals_folder(self):
        self.close_all_tabs()
        self._choose_start_folder(CURRENT_FOLDER)
        self._terminal_in(self.sub)

        tab_id = self._opens_new_tab(self.open_new_terminal)

        self._assert_shell_in(tab_id, self.sub)
        self.close_all_tabs()

    def test_home_folder_setting_starts_new_terminal_in_home(self):
        self.close_all_tabs()
        self._choose_start_folder(HOME_FOLDER)
        try:
            self._terminal_in(self.sub)

            tab_id = self._opens_new_tab(self.open_new_terminal)

            self._assert_shell_in(tab_id, self.home)
        finally:
            self.close_all_tabs()
            self._choose_start_folder(CURRENT_FOLDER)

    # ── Open a terminal here ─────────────────────────────────────────────
    def test_open_a_terminal_here_from_the_header_menu(self):
        self.close_all_tabs()
        first = self._terminal_in(self.workspace)
        self._browser_in_workspace(first)

        tab_id = self._opens_new_tab(
            lambda: self.invoke_file_browser_action(OPEN_HERE_HEADER)
        )

        self._assert_shell_in(tab_id, self.workspace)
        self.switch_to_connections_sidebar()
        self.close_all_tabs()

    def test_open_a_terminal_here_from_a_folder_rows_right_click_menu(self):
        self.close_all_tabs()
        first = self._terminal_in(self.workspace)
        self._browser_in_workspace(first)

        def open_here() -> None:
            self.open_file_menu(self.sub.name)
            self.wait(
                lambda: self.driver.exists(OPEN_HERE_CONTEXT),
                what="Open a terminal here in the folder's right-click menu",
            )
            self.driver.click(OPEN_HERE_CONTEXT)

        tab_id = self._opens_new_tab(open_here)

        self._assert_shell_in(tab_id, self.sub)
        self.switch_to_connections_sidebar()
        self.close_all_tabs()

    def test_open_a_terminal_here_from_a_folder_rows_menu_button(self):
        self.close_all_tabs()
        first = self._terminal_in(self.workspace)
        self._browser_in_workspace(first)
        row = file_row_testid(self.sub.name)
        button = row_menu_button(self.sub.name)

        def open_here() -> None:
            # The row's "…" button shows on hover, like a pointer user sees it.
            self.driver.force_hover(row)
            try:
                self.wait(
                    lambda: self.driver.exists(button), what='the row\'s "…" button'
                )
                self.driver.click(button)
                self.wait(
                    lambda: self.driver.exists(OPEN_HERE_ROW_MENU),
                    what='Open a terminal here in the folder\'s "…" menu',
                )
                self.driver.click(OPEN_HERE_ROW_MENU)
            finally:
                self.driver.force_hover(None)

        tab_id = self._opens_new_tab(open_here)

        self._assert_shell_in(tab_id, self.sub)
        self.switch_to_connections_sidebar()
        self.close_all_tabs()
