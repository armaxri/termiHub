"""Built-in (Monaco) file-editor helpers (issue #809).

``EditorUi`` opens a file in the editor, reads its status, and drives the status
-bar editor controls (indent, EOL, language). Assertions map to **store state**
rather than scraping Monaco's canvas:

- ``editorStatus`` (``get_state("editorStatus")``) — ``line``/``column``,
  ``tabSize``/``insertSpaces``, ``eol``, ``encoding``, ``language``. ``None`` when
  no editor tab is active, which is exactly the "status bar clears" signal.
- ``editorDirtyTabs`` — per-tab dirty flags that drive the tab dirty dot and the
  close-confirm dialog.

Monaco renders to a canvas with no test-addressable text input, so an "edit" is
made through a real user gesture that mutates the model: switching the EOL in the
status bar's line-ending menu (``status-bar-eol``). That is a genuine model change, so it dirties the
buffer exactly like typing — without needing to inject keystrokes into Monaco.

Suites combine this with :class:`~termihub_harness.ui.FilesUi` (to open the file),
:class:`~termihub_harness.ui.TabsUi` (to find/close the editor tab), and
:class:`~termihub_harness.SystemTest`.
"""

from __future__ import annotations

import sys
from typing import TYPE_CHECKING, Any, Optional

from ..bridge import BridgeError
from .base import HarnessMixin
from .files import file_row_testid


class EditorUi(HarnessMixin):
    """Open files in the Monaco editor and drive its status-bar controls."""

    CTX_FILE_EDIT = "context-file-edit"
    SAVE = "file-editor-save"
    #: The graceful-error panel FileEditor renders for an unreadable file.
    ERROR = "file-editor-error"
    STATUS_TAB_SIZE = "status-bar-tab-size"
    STATUS_EOL = "status-bar-eol"
    #: The line-ending menu's choices (#8667).
    EOL_LF = "eol-lf"
    EOL_CRLF = "eol-crlf"
    STATUS_LANGUAGE = "status-bar-language"
    LANG_SEARCH = "lang-menu-search"
    #: The Monaco hidden input, tagged in FileEditor so pressKey can target it.
    INPUT = "editor-input"
    #: Remote-permission affordances (#1325 / #1329 / #1330).
    REMOTE_BADGE = "file-editor-remote-badge"
    READONLY_BADGE = "file-editor-readonly-badge"
    READONLY_BANNER = "file-editor-readonly-banner"
    READONLY_BANNER_DISMISS = "file-editor-readonly-banner-dismiss"
    SAVE_WITH_SUDO = "file-editor-save-with-sudo"
    SUDO_BADGE = "file-editor-sudo-badge"
    SAVE_ERROR = "file-editor-save-error"
    SAVE_COPY = "file-editor-save-copy"
    SUDO_DIALOG = "sudo-prompt-dialog"
    SUDO_INPUT = "sudo-prompt-input"
    SUDO_SUBMIT = "sudo-prompt-submit"
    SUDO_ERROR = "sudo-prompt-error"
    #: External-change affordances (#8663): the changed / deleted banners, the
    #: question a Save asks, and the Compare diff.
    DISK_CHANGED_BANNER = "file-editor-disk-changed-banner"
    CONFLICT_SAVE_DIALOG = "file-editor-conflict-save-dialog"
    CONFLICT_SAVE_OVERWRITE = "file-editor-conflict-save-confirm"
    CONFLICT_SAVE_RELOAD = "file-editor-conflict-save-alternate"
    DISK_CHANGED_COMPARE = "file-editor-disk-changed-compare"
    COMPARE_DIALOG = "file-editor-compare-dialog"
    COMPARE_KEEP = "file-editor-compare-keep"
    GONE_BANNER = "file-editor-gone-banner"
    GONE_SAVE_DIALOG = "file-editor-gone-save-dialog"
    GONE_SAVE_RECREATE = "file-editor-gone-save-confirm"

    if TYPE_CHECKING:  # provided by FilesUi / TabsUi, with which suites combine this
        def wait_for_file_row(self, name: str, *, timeout: float = ...) -> None: ...

    # -- open --------------------------------------------------------------------
    def _activate_file_row(self, name: str, *, via: str) -> None:
        """Trigger the "open in editor" gesture on file row ``name``.

        ``via="menu"`` right-clicks the row and clicks **Edit**; ``via="double"``
        double-clicks the row (PR #61's open-on-double-click). The caller waits for
        whichever outcome it expects (an editor status, or the error panel).
        """
        self.wait_for_file_row(name)
        row = file_row_testid(name)
        if via == "double":
            self.driver.double_click(row)
        else:
            self.driver.context_menu(row)
            self.wait(lambda: self.driver.exists(self.CTX_FILE_EDIT), what="the file Edit menu")
            self.driver.click(self.CTX_FILE_EDIT)

    def open_file_in_editor(self, name: str, *, via: str = "menu") -> None:
        """Open file ``name`` in the editor and wait for the editor status to mount.

        Either gesture resolves once ``editorStatus`` is populated — the editor is
        mounted and active. See :meth:`_activate_file_row` for ``via``.
        """
        self._activate_file_row(name, via=via)
        self.wait_for_editor_status()

    def open_file_expecting_error(self, name: str, *, via: str = "menu") -> None:
        """Open file ``name`` and wait for the editor's graceful-error panel.

        An undecodable file (binary / non-UTF-8) fails to load, so the editor
        never mounts a Monaco model and ``editorStatus`` stays empty — instead
        ``FileEditor`` renders its ``file-editor__error`` panel (tagged
        ``file-editor-error``). Same open gesture as :meth:`open_file_in_editor`,
        but waits for that error panel rather than the status bar — asserting the
        app surfaces the failure gracefully instead of crashing.
        """
        self._activate_file_row(name, via=via)
        self.wait(lambda: self.driver.exists(self.ERROR), what="the editor error panel")

    # -- status ------------------------------------------------------------------
    def editor_status(self) -> Optional[dict[str, Any]]:
        """The current ``editorStatus`` store slice, or ``None`` when no editor."""
        try:
            return self.driver.get_state("editorStatus")
        except BridgeError:
            return None

    def wait_for_editor_status(self) -> dict[str, Any]:
        """Poll until an editor is active (``editorStatus`` populated); return it."""
        return self.wait(self.editor_status, what="the editor status to populate")

    def editor_status_present(self) -> bool:
        """Whether the status bar is showing editor items (an editor is active)."""
        return self.driver.exists(self.STATUS_TAB_SIZE)

    def editor_tab_dirty(self, tab_id: str) -> bool:
        """Whether the editor tab ``tab_id`` is flagged dirty in the store."""
        try:
            return bool(self.driver.get_state(f"editorDirtyTabs.{tab_id}"))
        except BridgeError:
            return False

    # -- edit / save -------------------------------------------------------------
    def dirty_editor(self) -> None:
        """Make the active editor dirty via a real model edit (EOL toggle).

        Toggling the end-of-line sequence mutates the Monaco model, so the buffer
        becomes modified exactly as typing would — the bridge-native stand-in for
        keystrokes a canvas editor cannot receive by ``data-testid``.
        """
        self.toggle_eol()

    def save_editor(self) -> None:
        """Click the toolbar Save button (clears the dirty flag)."""
        self.driver.click(self.SAVE)

    # -- external change (#8663) ------------------------------------------------
    def wait_for_disk_changed_banner(self) -> str:
        """Wait for the "changed on disk" banner; return its text.

        The OS watcher (local files, #1620) fires on the outside write, the
        editor re-reads the file and, with unsaved edits in the buffer, raises
        this banner instead of reloading.
        """
        self.wait(
            lambda: self.driver.exists(self.DISK_CHANGED_BANNER),
            what="the changed-on-disk banner",
        )
        return self.driver.get_text(self.DISK_CHANGED_BANNER)

    def wait_for_disk_changed_banner_cleared(self) -> None:
        """Wait until the changed-on-disk banner is gone."""
        self.wait(
            lambda: not self.driver.exists(self.DISK_CHANGED_BANNER),
            what="the changed-on-disk banner to clear",
        )

    def wait_for_gone_banner(self) -> str:
        """Wait for the deleted-or-moved banner; return its text."""
        self.wait(
            lambda: self.driver.exists(self.GONE_BANNER), what="the deleted-or-moved banner"
        )
        return self.driver.get_text(self.GONE_BANNER)

    def wait_for_gone_banner_cleared(self) -> None:
        """Wait until the deleted-or-moved banner is gone."""
        self.wait(
            lambda: not self.driver.exists(self.GONE_BANNER),
            what="the deleted-or-moved banner to clear",
        )

    def save_expecting_conflict_question(self) -> None:
        """Click Save and wait for the Overwrite / Reload / Compare question."""
        self.save_editor()
        self.wait(
            lambda: self.driver.exists(self.CONFLICT_SAVE_DIALOG),
            what="the save conflict question",
        )

    def conflict_question_open(self) -> bool:
        """Whether the Overwrite / Reload / Compare question is showing."""
        return self.driver.exists(self.CONFLICT_SAVE_DIALOG)

    def answer_overwrite(self) -> None:
        """Answer the conflict question with **Overwrite**."""
        self.driver.click(self.CONFLICT_SAVE_OVERWRITE)

    def answer_reload(self) -> None:
        """Answer the conflict question with **Reload from disk**."""
        self.driver.click(self.CONFLICT_SAVE_RELOAD)

    def compare_from_banner(self) -> None:
        """Click **Compare** in the changed-on-disk banner; wait for the diff.

        The banner's button, not the Save question's: that one's id is built
        from a ``testIdSuffix`` the static testid catalog cannot see, so the
        harness could not bind it to the app.
        """
        self.driver.click(self.DISK_CHANGED_COMPARE)
        self.wait(lambda: self.driver.exists(self.COMPARE_DIALOG), what="the compare dialog")

    def keep_changes_in_compare(self) -> None:
        """Click **Keep my changes** in the Compare diff; wait for it to close."""
        self.driver.click(self.COMPARE_KEEP)
        self.wait(
            lambda: not self.driver.exists(self.COMPARE_DIALOG),
            what="the compare dialog to close",
        )

    def save_expecting_recreate_question(self) -> None:
        """Click Save and wait for the Re-create question of a deleted file."""
        self.save_editor()
        self.wait(
            lambda: self.driver.exists(self.GONE_SAVE_DIALOG), what="the re-create question"
        )

    def answer_recreate(self) -> None:
        """Answer the deleted-file question with **Re-create**."""
        self.driver.click(self.GONE_SAVE_RECREATE)

    def undo_via_keybinding(self) -> None:
        """Press Monaco's **Undo** chord (``Cmd+Z`` on macOS, else ``Ctrl+Z``).

        Like :meth:`save_via_keybinding`, the chord goes to the tagged hidden
        input; ``pressKey`` focuses it and dispatches the ``focus`` event that
        sets Monaco's text focus in the textarea input mode the bridge forces.
        """
        if sys.platform == "darwin":
            self.driver.press_key("z", self.INPUT, meta=True)
        else:
            self.driver.press_key("z", self.INPUT, ctrl=True)

    # -- remote permissions (read-only / sudo / SFTP-only fallback) -------------
    def wait_for_readonly(self) -> None:
        """Wait for the write probe to mark the open file read-only.

        The badge and the banner render together once ``checkWritable`` reports
        ``readOnly`` — the probe runs after the file loads, so this polls.
        """
        self.wait(
            lambda: self.driver.exists(self.READONLY_BADGE)
            and self.driver.exists(self.READONLY_BANNER),
            what="the read-only badge and banner",
        )

    def submit_sudo_password(self, password: str) -> None:
        """Type ``password`` into the open sudo prompt and click Authorize."""
        self.wait(lambda: self.driver.exists(self.SUDO_INPUT), what="the sudo prompt")
        self.driver.type(self.SUDO_INPUT, password)
        self.driver.click(self.SUDO_SUBMIT)

    # -- status-bar controls -----------------------------------------------------
    def set_indent(self, size: int, *, spaces: bool = True) -> None:
        """Open the indent menu and choose ``size`` spaces (or a tab size)."""
        self.driver.click(self.STATUS_TAB_SIZE)
        item = f"indent-spaces-{size}" if spaces else f"indent-tabs-{size}"
        self.wait(lambda: self.driver.exists(item), what=f"the {item} indent option")
        self.driver.click(item)

    def toggle_eol(self) -> str:
        """Pick the other line ending in the EOL menu (#8667); return the resulting EOL."""
        before = (self.editor_status() or {}).get("eol")
        self.driver.click(self.STATUS_EOL)
        item = self.EOL_LF if before == "CRLF" else self.EOL_CRLF
        self.wait(lambda: self.driver.exists(item), what=f"the {item} line-ending option")
        self.driver.click(item)
        return self.wait(
            lambda: (lambda eol: eol if eol and eol != before else None)(
                (self.editor_status() or {}).get("eol")
            ),
            what="the editor EOL to toggle",
        )

    def open_language_menu(self) -> None:
        """Open the language-mode dropdown and wait for its search field."""
        self.driver.click(self.STATUS_LANGUAGE)
        self.wait(lambda: self.driver.exists(self.LANG_SEARCH), what="the language menu")

    def filter_languages(self, text: str) -> None:
        """Type ``text`` into the open language-menu search field."""
        self.driver.type(self.LANG_SEARCH, text)

    def select_language(self, language_id: str) -> None:
        """Click the language-menu item for ``language_id`` (e.g. ``"javascript"``)."""
        item = f"lang-{language_id}"
        self.wait(lambda: self.driver.exists(item), what=f"the {item} language option")
        self.driver.click(item)

    # -- keyboard (drives Monaco via the tagged hidden input) --------------------
    def focus_editor(self) -> None:
        """Focus Monaco's hidden input so subsequent key presses reach the editor.

        The input is hidden under Monaco's rendered lines by design (a user clicks
        a line, which focuses it), so the click is forced past the bridge's cover
        check (#6149, #6256).
        """
        self.driver.click(self.INPUT, force=True)

    #: Arrow-key name → Monaco cursor direction for :meth:`move_cursor`.
    _ARROW_DIRECTION = {
        "ArrowUp": "up",
        "ArrowDown": "down",
        "ArrowLeft": "left",
        "ArrowRight": "right",
    }

    def move_cursor(self, key: str, *, times: int = 1) -> None:
        """Move the caret ``times`` steps for arrow ``key`` (e.g. ``"ArrowDown"``).

        Routes through the ``editorCursor`` bridge verb, which invokes Monaco's
        core cursor command (``cursorDown`` …) via the editor's command API rather
        than dispatching a synthetic arrow keydown at Monaco's hidden input. A
        keydown only moves the caret when Monaco's ``textInputFocus`` context key
        is set, which needs the hidden input genuinely focused; an occluded CI
        webview (headless ubuntu/macOS) cannot guarantee that focus, so the
        keydown fired but the caret never moved — the deterministic #2694 failure
        that survived three key/focus/input-mode fixes (#2685, #2692, #2696). The
        command API has no focus precondition and still fires
        ``onDidChangeCursorPosition`` → ``editorStatus`` (Ln/Col), the exact app
        wiring under test, so it is engine-independent.
        """
        direction = self._ARROW_DIRECTION.get(key)
        if direction is None:
            raise ValueError(f"unsupported cursor key {key!r}; expected an arrow key")
        self.driver.editor_cursor(direction, times=times)

    def save_via_keybinding(self) -> None:
        """Save through the editor's **Save** key (``Cmd+S`` on macOS, else ``Ctrl+S``).

        Save is the app action ``editor-save`` (#8666), whose default is the
        platform's primary modifier + S; the focused editor matches it before
        Monaco sees the key. This exercises the keybinding path the toolbar
        button bypasses.
        """
        if sys.platform == "darwin":
            self.driver.press_key("s", self.INPUT, meta=True)
        else:
            self.driver.press_key("s", self.INPUT, ctrl=True)
