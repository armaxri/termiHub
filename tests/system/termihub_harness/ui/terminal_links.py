"""Links in terminal output: find, hover and Cmd/Ctrl+click them (#8871, #8940).

File paths, URLs and OSC 8 hyperlinks in a terminal become links only under the
pointer, and open only on Cmd+click (macOS) or Ctrl+click (elsewhere). The
bridge's ``pointTerminal`` verb moves the pointer to one cell (and clicks it)
and returns the terminal element's ``title``: the hovered link's target and
the key that opens it, ``None`` while no link is hovered. :class:`TerminalLinksUi`
finds a printed token's cell, hovers it until the app reports a link, clicks
it with the link key, and reads the editor tabs a click opened.
"""

from __future__ import annotations

import time
from typing import Any, Callable, Optional

from .base import HarnessMixin
from .lookups import iter_tabs

#: The hover title's tail for a file, which opens in the editor (#9036); the
#: key before it is "Cmd" on macOS and "Ctrl" elsewhere.
LINK_TITLE_EDITOR = "+click to open in editor"
#: The hover title's tail for a folder, which opens in the File Browser (#9036).
LINK_TITLE_FILE_BROWSER = "+click to show in file browser"

#: How long a path that must *not* become a link is watched (s): the existence
#: check behind a path link is a throttled stat, well under this.
NO_LINK_GRACE = 3.0

#: The terminal menu's rows for a hovered path (``TerminalContextMenu.tsx``).
MENU_OPEN_FILE = "terminal-context-open-file"
MENU_REVEAL = "terminal-context-reveal-in-file-browser"
MENU_COPY_PATH = "terminal-context-copy-path"
#: A file path's "Path ▸" row: Reveal and Copy path sit in its submenu (#9938).
MENU_PATH = "terminal-context-path"


def slashes(path: str) -> str:
    """``path`` with ``/`` separators, for comparing app and test spellings."""
    return path.replace("\\", "/")


class TerminalLinksUi(HarnessMixin):
    """Mixin: hover and Cmd/Ctrl+click links printed in a terminal."""

    # -- locate ------------------------------------------------------------------
    def output_row(self, tab_id: str, line_start: str) -> dict[str, Any]:
        """Wait for the last output row of ``tab_id`` whose text starts with
        ``line_start`` (leading blanks ignored); return its ``readTerminalCells`` row.

        An output row, not the command line that printed it: the caller picks a
        ``line_start`` the typed command does not start with.
        """

        def found() -> Optional[dict[str, Any]]:
            rows = [
                row
                for row in self.driver.read_terminal_cells(line_start, tab_id=tab_id)
                if row["text"].lstrip().startswith(line_start)
            ]
            return rows[-1] if rows else None

        return self.wait(found, what=f"an output row starting {line_start!r}")

    @staticmethod
    def token_col(row: dict[str, Any], token: str) -> int:
        """A column inside ``token`` on ``row`` (its second cell; ASCII text)."""
        index = row["text"].find(token)
        assert index >= 0, f"{token!r} is not on the row {row['text']!r}"
        return index + min(1, len(token) - 1)

    # -- point -------------------------------------------------------------------
    def hover_link(self, tab_id: str, y: int, col: int) -> str:
        """Hover cell (``y``, ``col``) until the app reports a link there; return
        the hover title (the link's target and the key that opens it)."""
        return self.wait(
            lambda: self.driver.point_terminal(y, col, gesture="hover", tab_id=tab_id),
            what=f"a link under the pointer at row {y}, column {col}",
        )

    def hover_title_stays_empty(self, tab_id: str, y: int, col: int) -> Optional[str]:
        """Hover cell (``y``, ``col``) for :data:`NO_LINK_GRACE`; return the first
        hover title that showed, or ``None`` when no link appeared."""
        deadline = time.monotonic() + NO_LINK_GRACE
        while time.monotonic() < deadline:
            title = self.driver.point_terminal(y, col, gesture="hover", tab_id=tab_id)
            if title:
                return title
            time.sleep(0.2)
        return None

    def link_click(self, tab_id: str, y: int, col: int) -> None:
        """Cmd+click (macOS) / Ctrl+click (elsewhere) cell (``y``, ``col``)."""
        self.driver.point_terminal(y, col, gesture="click", link_modifier=True, tab_id=tab_id)

    # -- what a click opened -----------------------------------------------------
    def editor_tabs(self) -> list[dict[str, Any]]:
        """Every open editor tab (``contentType == "editor"``)."""
        return [
            tab
            for tab in iter_tabs(self.driver.get_state("rootPanel"))
            if tab.get("contentType") == "editor"
        ]

    def wait_editor_tab(self, matches: Callable[[dict[str, Any]], bool], what: str) -> dict:
        """Wait for an editor tab whose ``editorMeta`` ``matches``; return the tab."""
        return self.wait(
            lambda: next(
                (t for t in self.editor_tabs() if matches(t.get("editorMeta") or {})), None
            ),
            what=what,
        )

    def wait_editor_cursor(self, line: int, column: int) -> dict[str, Any]:
        """Wait for the active editor's cursor at ``line``:``column``; return the status."""
        last: dict[str, Any] = {}

        def at() -> Optional[dict[str, Any]]:
            nonlocal last
            last = self.driver.get_state("editorStatus") or {}
            return last if (last.get("line"), last.get("column")) == (line, column) else None

        try:
            return self.wait(at, what=f"the editor cursor at {line}:{column}")
        except AssertionError as exc:
            got = (last.get("line"), last.get("column"))
            raise AssertionError(f"{exc}; the cursor is at {got}") from None

    def open_link_menu(self, tab_id: str, row_testid: str) -> None:
        """Right-click the terminal of ``tab_id``; wait for the link row ``row_testid``.

        The menu takes the link the pointer last hovered (``getHoveredTerminalLink``),
        so the caller hovers it first.
        """
        self.driver.context_menu(f"terminal-context-trigger-{tab_id}")
        self.wait(lambda: self.driver.exists(row_testid), what=f"{row_testid} in the terminal menu")

    def open_path_submenu(self) -> None:
        """Open the open terminal menu's "Path ▸" (#9938): Reveal and Copy path."""
        self.driver.click(MENU_PATH)
        self.wait(lambda: self.driver.exists(MENU_COPY_PATH), what="Copy path in Path ▸")
