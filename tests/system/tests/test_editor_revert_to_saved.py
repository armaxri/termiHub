"""File editor: Revert to saved from the command palette (#9233, #9261).

Drives Revert to saved end to end in the real app, next to the external-change
suite (``test_editor_external_change.py``) whose undoable reload it reuses:

- typing into a local file makes its tab unsaved;
- **Revert to saved** in the command palette loads the file again: the tab is
  clean, which the editor only reports when the buffer equals the text it just
  read, and the file on disk is untouched;
- the Undo chord brings the typed edit back and the tab is unsaved again; a
  Save then writes exactly the original text plus the edit;
- on a clean editor the palette row is disabled and says "No unsaved changes".

Like ``test_editor.py``, the fixture is written in the home directory the file
browser shows (``ShellFsUi``), never into the user's own files. The edit is
typed through the ``compose`` bridge verb into Monaco's input, as in
``test_ime_composition.py``: Monaco draws to a canvas and has no other
test-addressable text input.
"""

import sys

import pytest

from termihub_harness import (
    EditorUi,
    FilesUi,
    ShellFsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)

pytestmark = [pytest.mark.integration, pytest.mark.category("editor")]

ORIGINAL = "line one\nline two\nline three\n"
TYPED = "typed edit "

PALETTE_INPUT = "command-palette-input"
#: A control that is not a terminal or the editor, to press the palette chord on.
SHORTCUT_FOCUS_TARGET = "activity-bar-settings"
REVERT_ROW = "command-palette-item-command:editor-revert"
REVERT_REASON = "command-palette-reason-command:editor-revert"


class TestEditorRevertToSaved(
    TerminalUi, TabsUi, SidebarUi, FilesUi, EditorUi, ShellFsUi, SystemTest
):
    def reset_before_rerun(self) -> None:
        if self.driver.exists(PALETTE_INPUT):
            self.driver.press_key("Escape", PALETTE_INPUT)

    # -- the palette -------------------------------------------------------------
    def _open_palette_at_revert(self) -> None:
        """Open the command palette and filter it to the Revert to saved row.

        The chord (Cmd+P on macOS, Ctrl+Shift+P elsewhere) is pressed on a
        control outside the editor, as ``WindowsUi.move_all_tabs_via_palette``
        does; the editor tab stays the active tab the command acts on.
        """
        mac = sys.platform == "darwin"
        self.driver.press_key("p", SHORTCUT_FOCUS_TARGET, meta=mac, ctrl=not mac, shift=not mac)
        self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
        self.driver.type(PALETTE_INPUT, "Revert to saved")
        self.wait(lambda: self.driver.exists(REVERT_ROW), what="the palette's Revert to saved row")

    def _close_palette(self) -> None:
        self.driver.press_key("Escape", PALETTE_INPUT)
        self.wait(lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close")

    def _revert_row_disabled(self) -> bool:
        return self.driver.get_attribute(REVERT_ROW, "aria-disabled") == "true"

    # -- the test ----------------------------------------------------------------
    def test_revert_from_palette_discards_edits_and_undo_brings_them_back(self):
        # A pristine app per test, as in test_editor.py.
        self.restart_app()
        self.ensure_terminal()
        self.remove_home_glob("e2e_rev_*")
        name = f"e2e_rev_{unique_name('f')}.txt"
        self.write_home_file(name, ORIGINAL)
        self.open_file_browser()
        self.open_file_in_editor(name)
        self.wait_for_editor_status()
        tab_id = self.find_tab(name)["id"]

        # 1. Type an edit: the tab is unsaved, the file on disk unchanged.
        self.focus_editor()
        self.driver.compose(["t"], TYPED, test_id=self.INPUT)
        self.wait(lambda: self.editor_tab_dirty(tab_id), what="the typed edit to dirty the tab")
        assert self.read_home_bytes(name) == ORIGINAL.encode("utf-8")

        # 2. Revert to saved from the palette: the row is enabled while there are
        # edits; running it reloads the file. The tab is clean only when the
        # buffer equals the text read from disk, which is still the original.
        self._open_palette_at_revert()
        assert not self._revert_row_disabled(), "Revert to saved is off on a dirty editor"
        self.driver.click(REVERT_ROW)
        self.wait(lambda: not self.driver.exists(PALETTE_INPUT), what="the palette to close")
        self.wait(lambda: not self.editor_tab_dirty(tab_id), what="the revert to clean the tab")
        assert self.read_home_bytes(name) == ORIGINAL.encode("utf-8")

        # 3. Undo brings the typed edit back: the tab is unsaved again.
        self.focus_editor()
        self.undo_via_keybinding()
        self.wait(lambda: self.editor_tab_dirty(tab_id), what="Undo to make the tab dirty")
        # Revert and Undo never write.
        assert self.read_home_bytes(name) == ORIGINAL.encode("utf-8")

        # Saving now writes the original text with the typed edit in it once:
        # Undo restored exactly the edit Revert threw away.
        self.save_editor()
        self.wait(lambda: not self.editor_tab_dirty(tab_id), what="the save to finish")
        saved = (self.read_home_bytes(name) or b"").decode("utf-8")
        assert saved.count(TYPED) == 1, saved
        assert saved.replace(TYPED, "", 1) == ORIGINAL, saved

        # 4. On the clean editor the palette row is off and says why.
        self._open_palette_at_revert()
        self.wait(self._revert_row_disabled, what="the Revert to saved row to be disabled")
        assert "No unsaved changes" in self.driver.get_text(REVERT_REASON)
        self._close_palette()
