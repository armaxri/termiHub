"""File editor: a file that changes or vanishes outside the editor (#8663, #8673, #8693).

Drives the external-change flow end to end in the real app: the OS file watcher
(#1620) sees an outside write or delete, the editor re-reads the file and — with
unsaved edits in the buffer — keeps them and says so. Covered here:

- an outside rewrite raises the "changed on disk" banner, and Save asks first
  (Overwrite / Reload / Compare) without touching the file; Overwrite writes;
- Reload from disk is one undoable edit: the Undo chord brings the edits back
  and the tab is dirty again;
- Compare in the Save question opens the side-by-side diff;
- a deleted file is reported, and Save asks before it re-creates the file.

Like ``test_editor.py``, fixtures are written on the host disk in the home
directory the file browser shows (``ShellFsUi``), which the harness keeps out of
the user's real files. The buffer is dirtied by toggling the EOL — a genuine
model edit, see :class:`~termihub_harness.ui.EditorUi`.
"""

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
OUTSIDE = "written outside the editor\n"


class TestEditorExternalChange(
    TerminalUi, TabsUi, SidebarUi, FilesUi, EditorUi, ShellFsUi, SystemTest
):
    def _open_dirty_editor(self) -> tuple[str, str]:
        """Fresh app → a scratch file in $HOME open in the editor with an unsaved edit.

        Returns the file name and the editor tab id.
        """
        # A pristine app per test, as in test_editor.py: many Monaco editors in
        # one long-lived app churn the WebKit renderer.
        self.restart_app()
        self.ensure_terminal()
        self.remove_home_glob("e2e_edx_*")
        name = f"e2e_edx_{unique_name('f')}.txt"
        self.write_home_file(name, ORIGINAL)
        self.open_file_browser()
        self.open_file_in_editor(name)
        tab_id = self.find_tab(name)["id"]
        self.dirty_editor()
        self.wait(lambda: self.editor_tab_dirty(tab_id), what="the tab to become dirty")
        return name, tab_id

    def _change_outside(self, name: str) -> None:
        """Rewrite the open file on disk and wait for the changed-on-disk banner."""
        self.write_home_file(name, OUTSIDE)
        assert "on disk" in self.wait_for_disk_changed_banner()

    def test_outside_change_shows_banner_and_save_asks_before_overwriting(self):
        name, tab_id = self._open_dirty_editor()
        self._change_outside(name)

        # Save stops to ask; the outside version stays on disk until answered.
        self.save_expecting_conflict_question()
        assert self.read_home_bytes(name) == OUTSIDE.encode("utf-8")

        # Overwrite writes the buffer over the outside version.
        self.answer_overwrite()
        self.wait(
            lambda: b"line one" in (self.read_home_bytes(name) or b""),
            what="Overwrite to write the buffer to disk",
        )
        self.wait(lambda: not self.editor_tab_dirty(tab_id), what="the tab to be clean")
        self.wait_for_disk_changed_banner_cleared()
        assert not self.conflict_question_open()

    def test_reload_from_disk_can_be_undone(self):
        name, tab_id = self._open_dirty_editor()
        self._change_outside(name)

        # Reload from the Save question: the buffer takes the outside version.
        self.save_expecting_conflict_question()
        self.answer_reload()
        self.wait(lambda: not self.editor_tab_dirty(tab_id), what="the reload to clean the tab")
        self.wait_for_disk_changed_banner_cleared()

        # Undo brings the edits back: the buffer differs from disk again.
        self.focus_editor()
        self.undo_via_keybinding()
        self.wait(lambda: self.editor_tab_dirty(tab_id), what="Undo to make the tab dirty")
        # Reload and Undo never write; the outside version is still on disk.
        assert self.read_home_bytes(name) == OUTSIDE.encode("utf-8")

    def test_compare_opens_the_diff(self):
        name, tab_id = self._open_dirty_editor()
        self._change_outside(name)

        # Compare in the Save question shows the disk version next to the buffer.
        self.save_expecting_conflict_question()
        self.answer_compare()

        # Keep my changes closes the diff and the banner; nothing is written.
        self.keep_changes_in_compare()
        self.wait_for_disk_changed_banner_cleared()
        assert self.editor_tab_dirty(tab_id)
        assert self.read_home_bytes(name) == OUTSIDE.encode("utf-8")

    def test_deleted_file_is_reported_and_save_asks_before_recreating(self):
        name, tab_id = self._open_dirty_editor()

        self.remove_home(name)
        assert "deleted or moved" in self.wait_for_gone_banner()

        # Save asks first; the file is not re-created until answered.
        self.save_expecting_recreate_question()
        assert self.read_home_bytes(name) is None

        # Re-create writes the buffer back to the same path.
        self.answer_recreate()
        self.wait(
            lambda: b"line one" in (self.read_home_bytes(name) or b""),
            what="Re-create to write the file back",
        )
        self.wait(lambda: not self.editor_tab_dirty(tab_id), what="the tab to be clean")
        self.wait_for_gone_banner_cleared()
