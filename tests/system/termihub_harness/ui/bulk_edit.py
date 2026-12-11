"""Bulk edit helpers: select several connections and edit them at once (#7325).

"Edit N connections…" (#7231) is on the row menu of a multi-selection. The
bridge's click carries no modifier keys, so the selection is built the keyboard
way (#6838): click the first row, then Shift+ArrowDown onto each next row. The
rows therefore have to be neighbours in the tree, in the order given.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any, Sequence

from ..saved_connections import load_store, stored_settings
from .base import HarnessMixin
from .lookups import connection_item_testid, find_connection

#: "Edit N connections…" in the row menu of a multi-selection.
CTX_BULK_EDIT = "context-connection-bulk-edit"
BULK_EDIT_DIALOG = "bulk-edit-dialog"
BULK_EDIT_USERNAME = "bulk-edit-username"
BULK_EDIT_SAVE = "bulk-edit-save"
BULK_EDIT_CANCEL = "bulk-edit-cancel"
BULK_EDIT_SKIP_NOTE = "bulk-edit-skip-note"
#: The result toast and its Undo button.
BULK_EDIT_UNDO_TOAST = "bulk-edit-undo-toast"
BULK_EDIT_UNDO = f"{BULK_EDIT_UNDO_TOAST}-undo"


def bulk_edit_menu_count(label: str) -> int:
    """The N of an "Edit N connections…" menu label; ``0`` when it has none."""
    words = label.split()
    return int(words[1]) if len(words) > 1 and words[1].isdigit() else 0


class BulkEditUi(HarnessMixin):
    """Select neighbouring connections, open the bulk edit dialog, save, undo."""

    if TYPE_CHECKING:  # supplied by SystemTest
        @property
        def config_dir(self) -> Path: ...

    def _row(self, name: str) -> str:
        conn = self.wait(lambda: find_connection(self.driver, name), what=f"connection {name!r}")
        row = connection_item_testid(conn["id"])
        self.wait(lambda: self.driver.exists(row), what=f"the {name!r} row")
        return row

    def select_connections(self, names: Sequence[str]) -> None:
        """Select ``names``: neighbouring tree rows, given top to bottom."""
        self.driver.click(self._row(names[0]))
        for previous in names[:-1]:
            self.driver.press_key("ArrowDown", self._row(previous), shift=True)

    def open_bulk_edit(self, names: Sequence[str]) -> None:
        """Select ``names`` and open "Edit N connections…" from the first row's menu."""
        self.select_connections(names)
        first = self._row(names[0])

        def menu_open() -> bool:
            if self.driver.exists(CTX_BULK_EDIT):
                return True
            self.driver.context_menu(first)
            return self.driver.exists(CTX_BULK_EDIT)

        self.wait(menu_open, what=f"the bulk edit entry on a selection of {len(names)}")
        count = bulk_edit_menu_count(self.driver.get_text(CTX_BULK_EDIT))
        assert count == len(names), (
            f"the menu offers to edit {count} connections, {len(names)} were selected "
            "(are the rows neighbours, in this order?)"
        )
        self.driver.click(CTX_BULK_EDIT)
        self.wait(lambda: self.driver.exists(BULK_EDIT_DIALOG), what="the bulk edit dialog")

    def save_bulk_edit(self) -> None:
        """Press Save and wait for the dialog to close."""
        self.driver.click(BULK_EDIT_SAVE)
        self.wait(lambda: not self.driver.exists(BULK_EDIT_DIALOG), what="the dialog to close")

    def undo_bulk_edit(self) -> None:
        """Press Undo on the bulk edit's result toast."""
        self.wait(lambda: self.driver.exists(BULK_EDIT_UNDO), what="the bulk edit's Undo")
        self.driver.click(BULK_EDIT_UNDO)

    def usernames_on_disk(self, names: Sequence[str]) -> dict[str, Any]:
        """The stored username of each named connection (``None`` where it has none)."""
        return stored_settings(load_store(self.config_dir), list(names), "username")

    def wait_usernames_on_disk(self, expected: dict[str, Any], *, what: str) -> None:
        """Wait until the stored usernames are exactly ``expected``."""
        names = list(expected)
        try:
            self.wait(lambda: self.usernames_on_disk(names) == expected, what=what)
        except AssertionError as exc:
            raise AssertionError(f"{exc}; on disk: {self.usernames_on_disk(names)}") from None
