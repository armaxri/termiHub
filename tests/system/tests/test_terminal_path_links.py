"""Clickable file paths and OSC 8 file links in a local terminal tab (#8834, #8871).

A local tab ``cd``s into a fresh folder holding ``src/main.rs`` and prints a
fixture file with ``cat``: a relative ``path:line:col``, a path to a missing
file and an OSC 8 ``file://localhost/…`` hyperlink. Each check hovers the
printed path with the bridge's ``pointTerminal`` verb, which moves the pointer
to the cell like a user's mouse, and Cmd+clicks (macOS) / Ctrl+clicks it:

* an existing file's path is a link (the terminal's hover title names it and
  the key) and opens an editor tab on that file with the cursor on its line
  and column;
* a missing file's path is no link: no title, and a click opens nothing;
* right-clicking a hovered path offers **Open file** and **Copy path**, and
  Copy path puts the absolute path on the clipboard;
* an OSC 8 ``file://`` link opens its file in the editor.

The fixture files are written on the host disk, and the printed text comes
from ``cat`` of a file the test wrote (PowerShell's ``cat`` is ``Get-Content``),
so the same commands run in every shell, escapes included. On Windows the tab
is a Command Marks PowerShell, the local shell whose folder the app follows
(see ``open_cwd_following_terminal``). On Windows the terminal right-click
defaults to Quick Copy/Paste, so the menu check switches it to the menu.
"""

from __future__ import annotations

import os
import sys
import tempfile
import time
import uuid
from pathlib import Path
from typing import Iterator

import pytest

from termihub_harness import (
    ConnectionsUi,
    EditorUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalLinksUi,
    TerminalUi,
    read_os_clipboard,
)
from termihub_harness.ui.terminal_links import (
    LINK_TITLE_EDITOR,
    MENU_COPY_PATH,
    MENU_OPEN_FILE,
    MENU_REVEAL,
    slashes,
)

pytestmark = pytest.mark.integration

WINDOWS = sys.platform == "win32"

#: The file the relative path names, four lines so line 3 exists.
MAIN_RS = "fn main() {\n    let a = 1;\n    let b = 2;\n}\n"
#: The printed relative path with its line and column.
REL_LINK = "src/main.rs:3:2"
#: A path that names no file.
MISSING_LINK = "src/missing.rs:1:1"
#: How long a click that must open nothing is watched (s).
NO_OPEN_GRACE = 2.0


def osc8(uri: str, text: str) -> str:
    """``text`` as an OSC 8 hyperlink to ``uri`` (ST-terminated)."""
    return f"\x1b]8;;{uri}\x1b\\{text}\x1b]8;;\x1b\\"


def file_uri(path: Path) -> str:
    """``file://localhost/<path>``: ``/C:/…`` on Windows, ``/home/…`` elsewhere."""
    posix = path.as_posix()
    return f"file://localhost{posix if posix.startswith('/') else '/' + posix}"


def same_file(a: str, b: Path) -> bool:
    """Whether app path ``a`` names file ``b`` (symlinks such as macOS
    ``/var`` -> ``/private/var`` and Windows case resolved)."""
    return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


class TestTerminalPathLinks(
    TerminalLinksUi, TerminalUi, TabsUi, SidebarUi, ConnectionsUi, EditorUi, SettingsUi,
    SystemTest,
):  # fmt: skip
    """Paths in a local tab's output open in termiHub's editor (#8834)."""

    @pytest.fixture(autouse=True)
    def _folder(self) -> Iterator[None]:
        """A fresh folder with ``src/main.rs``, ``a.txt`` and the printed fixture."""
        self.folder = Path(tempfile.mkdtemp(prefix="thub-path-links-")).resolve()
        (self.folder / "src").mkdir()
        (self.folder / "src" / "main.rs").write_text(MAIN_RS, encoding="utf-8")
        self.a_txt = self.folder / "a.txt"
        self.a_txt.write_text("alpha\nbeta\n", encoding="utf-8")
        yield
        self.driver.close_menus()
        for tab in self.editor_tabs():
            self.close_tab(tab["id"])

    # -- helpers -----------------------------------------------------------------
    def _terminal_in_folder(self) -> str:
        """A local terminal ``cd``'d into the fixture folder, its folder followed;
        return its tab id."""
        tab_id = self.open_cwd_following_terminal() or (self.active_tab() or {}).get("id")
        assert tab_id, "expected an active terminal tab"
        self.run_command(f'cd "{self.folder}"')
        self.wait(
            lambda: same_file(
                (self.driver.get_state("tabCwds") or {}).get(tab_id) or "", self.folder
            ),
            what=f"the tab to report {self.folder} as its folder",
        )
        return tab_id

    def _print(self, tab_id: str, *lines: str) -> str:
        """``cat`` a file holding ``lines`` after a unique marker line; return the marker."""
        marker = f"LINKS{uuid.uuid4().hex[:8]}"
        name = f"{marker.lower()}.txt"
        (self.folder / name).write_bytes(("\n".join([marker, *lines]) + "\n").encode("utf-8"))
        self.run_command(f"cat {name}")
        self.output_row(tab_id, marker)
        return marker

    def _cell(self, tab_id: str, line_start: str, token: str) -> tuple[int, int]:
        row = self.output_row(tab_id, line_start)
        return row["y"], self.token_col(row, token)

    # -- tests -------------------------------------------------------------------
    def test_click_opens_the_file_at_its_line_and_column(self):
        tab_id = self._terminal_in_folder()
        self._print(tab_id, f"error at {REL_LINK}")
        y, col = self._cell(tab_id, "error at ", REL_LINK)
        title = self.hover_link(tab_id, y, col)
        target, _, how = title.partition(" · ")
        assert slashes(target).endswith(f"/{REL_LINK}"), title
        assert how.endswith(LINK_TITLE_EDITOR), title
        self.link_click(tab_id, y, col)
        main = self.folder / "src" / "main.rs"
        self.wait_editor_tab(
            lambda meta: not meta.get("isRemote") and same_file(meta.get("filePath", ""), main),
            what="an editor tab on src/main.rs",
        )
        self.wait_editor_cursor(3, 2)

    def test_missing_file_is_not_a_link(self):
        tab_id = self._terminal_in_folder()
        self._print(tab_id, f"error at {MISSING_LINK}")
        y, col = self._cell(tab_id, "error at ", MISSING_LINK)
        assert self.hover_title_stays_empty(tab_id, y, col) is None
        before = len(self.editor_tabs())
        self.link_click(tab_id, y, col)
        time.sleep(NO_OPEN_GRACE)
        assert len(self.editor_tabs()) == before, "a click on a missing file opened a tab"

    def test_menu_offers_open_file_and_copy_path(self):
        if WINDOWS:
            # Windows defaults the terminal right-click to Quick Copy/Paste.
            self.select_setting(
                "terminal", "settings-right-click-behavior", "contextMenu",
                key="rightClickBehavior", expected="contextMenu",
            )  # fmt: skip
        try:
            tab_id = self._terminal_in_folder()
            self.switch_to_tab(tab_id)
            self._print(tab_id, f"see {REL_LINK}")
            y, col = self._cell(tab_id, "see ", REL_LINK)
            self.hover_link(tab_id, y, col)
            self.open_link_menu(tab_id, MENU_COPY_PATH)
            assert self.driver.exists(MENU_OPEN_FILE), "no Open file row for a file path"
            assert self.driver.exists(MENU_REVEAL), "no Reveal in file browser row"
            assert "Copy path" in self.driver.get_text(MENU_COPY_PATH)
            assert "Open file" in self.driver.get_text(MENU_OPEN_FILE)
            self.driver.click(MENU_COPY_PATH)
            main = self.folder / "src" / "main.rs"
            self.wait(
                lambda: same_file((read_os_clipboard() or "").strip() or "\0", main),
                what=f"{main} on the clipboard",
            )
        finally:
            if WINDOWS:
                self.select_setting(
                    "terminal", "settings-right-click-behavior", "__platform_default__",
                    key="rightClickBehavior", expected=None,
                )  # fmt: skip

    def test_osc8_file_link_opens_in_the_editor(self):
        tab_id = self._terminal_in_folder()
        self._print(tab_id, "osc8 " + osc8(file_uri(self.a_txt), "a.txt"))
        y, col = self._cell(tab_id, "osc8 ", "a.txt")
        title = self.hover_link(tab_id, y, col)
        target, _, how = title.partition(" · ")
        assert same_file(target, self.a_txt), title
        assert how.endswith(LINK_TITLE_EDITOR), title
        self.link_click(tab_id, y, col)
        self.wait_editor_tab(
            lambda meta: not meta.get("isRemote")
            and same_file(meta.get("filePath", ""), self.a_txt),
            what="an editor tab on a.txt",
        )
