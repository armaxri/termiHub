"""Clickable file and folder paths in an SSH tab (#8872, #8940).

An SSH tab with Command Marks (the shell hook, which reports the remote folder
in OSC 7) creates a fresh folder in the remote home with ``src/main.rs`` and
``src/sub/``, ``cd``s into it and prints an absolute file path, a relative
``path:line:col`` and an absolute folder path. The bridge's ``pointTerminal``
verb moves the pointer to a printed path like a user's mouse and Cmd+clicks
(macOS) / Ctrl+clicks it:

* both file paths become links under the pointer: the terminal's hover title
  names the remote path (the relative one resolved against the reported
  folder), the key that opens it and that it opens in the editor (#9036);
* clicking the relative path opens a remote editor tab on that file through
  the SSH session, with the cursor on its line and column;
* the folder path's hover title says it shows in the file browser, and
  clicking it shows that folder there;
* right-clicking a hovered file path offers **Reveal in file browser**, which
  shows the folder holding it.

Runs against the Docker ``ssh-password`` fixture on Linux and the native sshd
on macOS and Windows (#5176). On Windows the login shell is Git Bash: it
prints ``$PWD`` as ``/c/…`` while the link resolves to the ``C:/…`` form the
Win32-OpenSSH SFTP server reads (#8975), so paths are compared through
:func:`_norm`.
"""

from __future__ import annotations

import re
import sys
import uuid
from typing import Iterator

import pytest

from termihub_harness import (
    ConnectionsUi,
    PasswordPromptUi,
    SettingsUi,
    SftpUi,
    SidebarUi,
    SshUi,
    SystemTest,
    TabsUi,
    TerminalLinksUi,
    TerminalUi,
    unique_name,
)
from termihub_harness.ui.terminal_links import (
    LINK_TITLE_EDITOR,
    LINK_TITLE_FILE_BROWSER,
    MENU_OPEN_FILE,
    MENU_REVEAL,
)

pytestmark = pytest.mark.integration

WINDOWS = sys.platform == "win32"

#: The printed relative path with its line and column.
REL_LINK = "src/main.rs:3:2"

#: A Git Bash (MSYS) drive path: ``/c`` or ``/c/…``.
_MSYS_DRIVE = re.compile(r"^/([A-Za-z])(?=/|$)")
#: A Windows drive path, also behind the leading ``/`` of ``/C:/…``.
_DRIVE = re.compile(r"^/?([A-Za-z]):(?=/|$)")


def _norm(path: str) -> str:
    """``path`` in one spelling for comparison: forward slashes, and a Windows
    drive (``C:\\x``, ``/C:/x``, Git Bash's ``/c/x``) as ``C:/x`` (#8975).
    A POSIX path stays as it is."""
    p = path.replace("\\", "/")
    p = _MSYS_DRIVE.sub(lambda m: f"{m.group(1).upper()}:", p, count=1)
    return _DRIVE.sub(lambda m: f"{m.group(1).upper()}:", p, count=1)


@pytest.mark.usefixtures("ssh_password_fixtures")
@pytest.mark.native_sshd(platforms=("darwin", "win32"))
class TestSshPathLinks(
    TerminalLinksUi, TerminalUi, TabsUi, SidebarUi, ConnectionsUi, PasswordPromptUi, SshUi,
    SftpUi, SettingsUi, SystemTest,
):  # fmt: skip
    """Paths in an SSH tab's output open through the SSH session (#8872)."""

    @pytest.fixture(autouse=True)
    def _session(self) -> Iterator[None]:
        """An SSH tab ``cd``'d into a fresh remote folder; closed afterwards."""
        self.dir_name = f"thub-links-{uuid.uuid4().hex[:8]}"
        self.connect_ssh_password(unique_name("ssh-path-links"), command_marks=True)
        tab = self.active_tab()
        assert tab and tab.get("contentType", "terminal") == "terminal", tab
        self.tab_id: str = tab["id"]
        d = self.dir_name
        self.run_command(
            f"cd ~ && mkdir -p {d}/src/sub && printf 'a\\nb\\nc\\nd\\n' > {d}/src/main.rs && cd {d}"
        )
        self.wait(
            lambda: (
                _norm((self.driver.get_state("tabCwds") or {}).get(self.tab_id) or "")
                .rstrip("/")
                .endswith(f"/{d}")
            ),
            what=f"the SSH tab to report ~/{d} as its folder",
        )
        yield
        self.driver.close_menus()
        try:
            self.switch_to_tab(self.tab_id)
            self.run_command(f"cd ~ && rm -rf {d}")
        finally:
            self.close_all_tabs()
            self.switch_to_connections_sidebar()

    # -- helpers -----------------------------------------------------------------
    def _print_paths(self) -> dict[str, tuple[int, int, str]]:
        """Print the three paths, each on a labelled row; return per label the
        cell (``y``, ``col``) inside the path and the path as printed."""
        self.run_command('echo "ABS $PWD/src/main.rs"')
        self.run_command(f'echo "REL {REL_LINK}"')
        self.run_command('echo "DIR $PWD/src/sub"')
        cells = {}
        for label in ("ABS", "REL", "DIR"):
            row = self.output_row(self.tab_id, f"{label} /" if label != "REL" else "REL src/")
            token = row["text"].split(f"{label} ", 1)[1].strip()
            cells[label] = (row["y"], self.token_col(row, token), token)
        return cells

    def _remote(self, rel: str) -> str:
        """The tail every spelling of ``~/<dir>/<rel>`` ends with, once
        :func:`_norm`'d."""
        return f"/{self.dir_name}/{rel}"

    # -- tests -------------------------------------------------------------------
    def test_file_paths_become_links_under_the_pointer(self):
        cells = self._print_paths()
        y, col, printed = cells["ABS"]
        target, _, how = self.hover_link(self.tab_id, y, col).partition(" · ")
        assert _norm(target) == _norm(printed), (target, printed)
        assert how.endswith(LINK_TITLE_EDITOR), how
        y, col, _ = cells["REL"]
        target, _, how = self.hover_link(self.tab_id, y, col).partition(" · ")
        assert _norm(target).endswith(self._remote(REL_LINK)), target
        assert how.endswith(LINK_TITLE_EDITOR), how

    def test_click_opens_a_remote_editor_at_the_line(self):
        cells = self._print_paths()
        y, col, _ = cells["REL"]
        self.hover_link(self.tab_id, y, col)
        self.link_click(self.tab_id, y, col)
        self.wait_editor_tab(
            lambda meta: (
                bool(meta.get("isRemote"))
                and _norm(str(meta.get("filePath", ""))).endswith(self._remote("src/main.rs"))
            ),
            what="a remote editor tab on src/main.rs",
        )
        self.wait_editor_cursor(3, 2)

    def test_folder_click_shows_it_in_the_file_browser(self):
        self.connect_sftp_browser()
        cells = self._print_paths()
        y, col, _ = cells["DIR"]
        title = self.hover_link(self.tab_id, y, col)
        assert title.endswith(LINK_TITLE_FILE_BROWSER), title
        self.link_click(self.tab_id, y, col)
        self.wait(
            lambda: _norm(self.file_browser_path()).rstrip("/").endswith(self._remote("src/sub")),
            what="the file browser at src/sub",
        )

    def test_reveal_row_shows_the_file_folder(self):
        if WINDOWS:
            # Windows defaults the terminal right-click to Quick Copy/Paste, which
            # renders no context menu (#9243); the twin in test_terminal_path_links
            # does the same.
            self.select_setting(
                "terminal", "settings-right-click-behavior", "contextMenu",
                key="rightClickBehavior", expected="contextMenu",
            )  # fmt: skip
            self.switch_to_tab(self.tab_id)
        try:
            self.connect_sftp_browser()
            cells = self._print_paths()
            y, col, _ = cells["ABS"]
            self.hover_link(self.tab_id, y, col)
            self.open_link_menu(self.tab_id, MENU_OPEN_FILE)
            self.open_path_submenu()
            assert self.driver.exists(MENU_REVEAL), "no Reveal row in Path ▸"
            self.driver.click(MENU_REVEAL)
            self.wait(
                lambda: _norm(self.file_browser_path()).rstrip("/").endswith(self._remote("src")),
                what="the file browser at src",
            )
        finally:
            if WINDOWS:
                self.driver.close_menus()
                self.select_setting(
                    "terminal", "settings-right-click-behavior", "__platform_default__",
                    key="rightClickBehavior", expected=None,
                )  # fmt: skip
