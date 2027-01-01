"""Local file-browser helpers (issue #809).

``FilesUi`` drives the **local** file browser the Files sidebar shows for a local
terminal: read the current path, list/enter directory rows, navigate up, refresh,
and create files/folders via the inline toolbar inputs. It builds on
:class:`~termihub_harness.ui.SidebarUi` (to show the Files view), so suites mix in
both alongside :class:`~termihub_harness.SystemTest`.

This is the local counterpart to :class:`~termihub_harness.ui.SftpUi` (remote SFTP
browsing): both read ``file-browser-current-path`` and ``file-row-<name>`` — via
the shared :class:`FileBrowserPathReads` — but a local browser needs no password
prompt and follows the terminal's CWD.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

from .. import deadlines, timing
from ..bridge import BridgeError
from ..systemtest import DEFAULT_WAIT_TIMEOUT
from .base import HarnessMixin

#: How long an opened "New" menu gets to show its item before the menus are
#: closed and the action is looked for again.
NEW_MENU_ITEM_TIMEOUT = 8.0


def history_chord(direction: str, platform: str) -> tuple[str, dict[str, bool]]:
    """The default Back / Forward shortcut of the file browser on ``platform`` (#7101).

    ``direction`` is ``"back"`` or ``"forward"``; ``platform`` a ``sys.platform``
    value. Returns ``(key, modifiers)`` for :meth:`Driver.press_key`: Cmd+[ /
    Cmd+] on macOS, Alt+Left / Alt+Right elsewhere.
    """
    if direction not in ("back", "forward"):
        raise ValueError(f"unknown history direction {direction!r}")
    back = direction == "back"
    if platform == "darwin":
        return ("[" if back else "]"), {"meta": True}
    return ("ArrowLeft" if back else "ArrowRight"), {"alt": True}


def drive_letter_of(path: str) -> str:
    """The drive letter of a Windows path (``C:\\Users`` → ``C``), or ``""``."""
    return path[0].upper() if len(path) >= 2 and path[1] == ":" and path[0].isalpha() else ""


def drive_item_testid(letter: str) -> str:
    """The "This PC" menu entry of drive ``letter`` (a bare letter, ``C``)."""
    return f"file-browser-drive-{letter}:"


def is_drive_root(path: str) -> bool:
    """Whether a displayed Windows path is a drive's root (``C:\\`` or ``C:/``)."""
    return bool(drive_letter_of(path)) and path[2:].strip("\\/") == ""


def _folder_key(path: str) -> str:
    """``path`` in one spelling: ``/`` separators, no trailing one, a drive root as ``c:/``."""
    p = path.replace("\\", "/")
    if drive_letter_of(p):
        p = p.casefold()  # Windows paths are case-insensitive
        return p[:2] + "/" if p[2:].strip("/") == "" else p.rstrip("/")
    return p if p == "/" else p.rstrip("/")


def same_local_folder(a: str, b: str) -> bool:
    """Whether two displayed local paths name the same folder.

    The path bar shows Windows paths with backslashes while the app and the
    environment may spell them with ``/``, any case, or a trailing separator.
    POSIX paths keep their case. An empty path matches nothing.
    """
    return bool(a) and bool(b) and _folder_key(a) == _folder_key(b)


def drive_switch_landed(path: str, letter: str, before: str) -> bool:
    """Whether a "This PC" pick of drive ``letter`` shows in ``path``.

    The drive's letter alone is not enough: picking the drive the browser is
    already on leaves the old path (same letter) in the bar until the root is
    listed. So the path must also have changed, unless it was the root already.
    """
    if drive_letter_of(path) != letter:
        return False
    return path != before or is_drive_root(before)


def file_row_testid(name: str) -> str:
    """The ``data-testid`` of the file-browser row for an entry ``name``.

    Present in the DOM only while the row is inside the virtualizer's mounted
    window — see :meth:`FilesUi.wait_for_file_row`, which filters to the entry
    rather than assuming every listed entry has a node.
    """
    return f"file-row-{name}"


class FileBrowserPathReads(HarnessMixin):
    """Read the path the file browser currently shows.

    Shared by :class:`FilesUi` (local) and :class:`~termihub_harness.ui.SftpUi`
    (remote): the two drive different backends but render the **same**
    ``FileBrowserPathBar``, so the read belongs in one place. It used to be
    copy-pasted into both, which is how it went stale in both at once (#1568).

    The bar is a breadcrumb: its text is the path *segmented* into per-crumb
    buttons, so ``get_text`` would yield the labels run together rather than a
    path. The nav's ``title`` — the tooltip the user sees — is the full path
    verbatim, so that is what these read.

    Deliberately **not** the store's ``currentPath``: that field is the SFTP
    browser's path only. ``useFileBrowser`` picks currentPath from one of three
    sub-hooks (local / sftp / session) by mode, so reading the store would
    silently return the wrong path for a local browser. The bar renders whichever
    mode is active, so reading the bar is correct for every mode.
    """

    CURRENT_PATH = "file-browser-current-path"
    #: The header's overflow "…" trigger (#5520): most actions are entries of its
    #: menu, and narrow widths move the inline icons there too.
    MORE_ACTIONS = "file-browser-more-actions"
    #: The toolbar Refresh button; its ``aria-busy`` mirrors the pane's loading flag.
    REFRESH_CONTROL = "file-browser-refresh"

    def file_browser_path(self) -> str:
        """The path currently shown in the file browser (empty if none)."""
        if not self.driver.exists(self.CURRENT_PATH):
            return ""
        return self.driver.get_attribute(self.CURRENT_PATH, "data-path") or ""

    def reveal_file_browser_action(self, action: str) -> bool:
        """Make header action ``action`` clickable, opening the "…" menu if needed.

        Returns whether the menu was opened (the caller closes it with Escape if
        it does not click an item). See :meth:`reveal_toolbar_action`.
        """
        return self.reveal_toolbar_action(action, overflow=self.MORE_ACTIONS)

    def invoke_file_browser_action(self, action: str) -> None:
        """Click header action ``action``, inline or from the "…" menu (#5520).

        New file / New folder are entries of the "New ▾" menu button (#5832):
        that button is opened first, inline or as its "New ▸" sub-menu of "…".
        """
        parent = self.FILE_BROWSER_MENU_BUTTON_OF.get(action)
        if parent is None:
            self.invoke_toolbar_action(action, overflow=self.MORE_ACTIONS)
            return
        for attempt in range(3):
            opened = self.reveal_toolbar_action(parent, overflow=self.MORE_ACTIONS)
            if not self.driver.exists(action):
                try:
                    self.driver.click(parent)
                except BridgeError as exc:
                    # The row is measured after its first paint: a "…" opened
                    # while it still showed no inline actions stays open once
                    # "New" moves inline beside it, and covers it. Close it and
                    # look again.
                    if not opened or "open menus" not in str(exc) or attempt == 2:
                        raise
                    self.driver.close_menus()
                    continue
            try:
                self.wait(
                    lambda: self.driver.exists(action),
                    timeout=NEW_MENU_ITEM_TIMEOUT,
                    what=f"{action!r} in the 'New' menu",
                )
            except AssertionError:
                # The row re-measured while a menu was open: "New" moved from
                # the "…" menu to inline, unmounting its sub-menu, and left "…"
                # open without it (nightly 48721981783, both attempts). Close
                # what is open and look again.
                if attempt == 2:
                    raise
                self.driver.close_menus()
                continue
            try:
                self.driver.click(action)
                return
            except BridgeError as exc:
                if "no element" not in str(exc) or attempt == 2:
                    raise

    def file_browser_busy(self) -> bool:
        """Whether a directory listing is in flight (the Refresh control's ``aria-busy``)."""
        return self.driver.get_attribute(self.REFRESH_CONTROL, "aria-busy") == "true"

    def wait_file_browser_settled(self, *, timeout: float = DEFAULT_WAIT_TIMEOUT) -> str:
        """Wait until the browser shows a path with no listing in flight; return it.

        A freshly shown browser can first render a path that is not its own — the
        pane's idle ``/`` or, right after the active session changed, the previous
        session's directory — before its first listing lands. So "a path is shown"
        is not a readiness signal: wait until no listing is in flight and the same
        path reads back on two polls ``0.5s`` apart (which spans the moment between
        the session switch rendering and its first listing starting).
        """
        last: dict[str, str] = {}

        def settled():
            if not self.driver.exists(self.REFRESH_CONTROL) or self.file_browser_busy():
                last.clear()
                return None
            path = self.file_browser_path()
            if path and last.get("path") == path:
                return path
            last["path"] = path
            return None

        return self.wait(
            settled, timeout=timeout, interval=0.5, what="the file browser to settle on a path"
        )

    #: The path bar's text field, shown while the path is being edited.
    PATH_INPUT = "file-browser-path-input"
    #: The empty space after the crumbs; a click there edits the path (#5540).
    #: It shrinks to nothing when the crumbs fill the bar.
    PATH_FILL = "file-browser-path-edit"

    def start_file_browser_path_edit(self) -> None:
        """Open the path bar's text field (#5540: no pencil any more).

        Clicks the current folder's crumb, which edits the path, and falls back
        to the empty space after the crumbs. The space alone is not enough: a
        long path fills the bar and leaves it 0px wide under the bar (#7036).
        """
        path = self.file_browser_path().rstrip("/")
        leaf = f"file-browser-crumb-{path.rsplit('/', 1)[-1] or '/'}"
        self.driver.click(leaf if self.driver.exists(leaf) else self.PATH_FILL)
        self.wait(lambda: self.driver.exists(self.PATH_INPUT), what="the path field")

    def wait_for_path_contains(self, needle: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT) -> str:
        """Poll until the displayed path contains ``needle``; return the full path."""
        return self.wait(
            lambda: (lambda p: p if needle in p else None)(self.file_browser_path()),
            timeout=timeout,
            what=f"{needle!r} in the file-browser path",
        )


class FilesUi(FileBrowserPathReads):
    """Drive and read the local file browser for the active terminal."""

    # Stable file-browser toolbar / inline-input testids (entry-name-free).
    UP = "file-browser-up"
    REFRESH = "file-browser-refresh"
    FILTER = "file-browser-filter"
    FILTER_CLEAR = "file-browser-filter-clear"
    NEW_FILE = "file-browser-new-file"
    NEW_FILE_INPUT = "file-browser-new-file-input"
    NEW_FOLDER = "file-browser-new-folder"
    NEW_FOLDER_INPUT = "file-browser-new-folder-input"
    #: The header's "New ▾" menu button (#5832): New file / New folder are its entries.
    NEW_MENU = "file-browser-new"
    FILE_BROWSER_MENU_BUTTON_OF = {NEW_FILE: NEW_MENU, NEW_FOLDER: NEW_MENU}
    #: Toolbar Paste: an inline button only while the file clipboard holds a
    #: copy/cut (#5520); a disabled entry of the "…" menu otherwise.
    PASTE = "file-browser-paste"
    #: Local-only toolbar actions that act on the current folder (#2656); entries
    #: of the "…" menu (#5520) — click them with :meth:`invoke_file_browser_action`.
    OPEN_IN_EXPLORER = "file-browser-open-in-explorer"
    OPEN_FOLDER_VSCODE = "file-browser-open-folder-vscode"

    #: Back / Forward through the folders the browser showed (#7101).
    HISTORY_BACK = "file-browser-back"
    HISTORY_FORWARD = "file-browser-forward"
    #: The "This PC" drive menu left of the path (#7185); Windows only.
    DRIVES = "file-browser-drives"
    DRIVES_MENU = "file-browser-drives-menu"

    if TYPE_CHECKING:  # provided by SidebarUi and SystemTest, with which suites combine this
        app: Any

        def switch_to_files_sidebar(self) -> None: ...

    # -- open / read -------------------------------------------------------------
    def open_file_browser(self) -> str:
        """Show the Files sidebar for the active local terminal; return its path.

        The local browser follows the terminal's CWD and needs no password, so it
        is ready once the path bar renders a non-empty path.
        """
        self.switch_to_files_sidebar()
        return self.wait(
            lambda: self.file_browser_path() or None,
            what="the local file-browser path",
        )

    def shell_home(self) -> str:
        """The app's home: where a local shell starts and the browser falls back to.

        Until a shell reports a folder the browser shows the app's home:
        ``USERPROFILE`` on Windows, ``HOME`` elsewhere (``home_directory`` in
        ``crates/core/src/config``), read from the environment the app was
        launched with. A new local shell starts there too.
        """
        env = self.app.launch_env()
        home = env.get("USERPROFILE" if sys.platform == "win32" else "HOME")
        return home or str(Path.home())

    def wait_for_file_browser_folder(
        self, folder: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT
    ) -> str:
        """Poll until the browser shows ``folder``; return the path as displayed.

        The local browser is one pane for every local tab. When a new local tab
        becomes active, the bar keeps the previous tab's folder until the new
        tab's folder is resolved and listed, so the first non-empty path
        :meth:`open_file_browser` returns can belong to a tab that is already
        closed (#6353). A test that keeps the start folder waits for the one it
        expects here.
        """
        return self.wait(
            lambda: (lambda p: p if same_local_folder(p, folder) else None)(
                self.file_browser_path()
            ),
            timeout=timeout,
            what=f"the file browser to show {folder!r}",
        )

    def wait_for_reported_folder(
        self, tab_id: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT
    ) -> str:
        """Wait for tab ``tab_id`` to report its folder and the browser to show it.

        Returns the path as displayed, once no listing is in flight. A local
        shell's first folder report comes late: the backend reads the shell's
        process directory once its first prompt has gone quiet and adds it to
        the output (#5009), even for a PowerShell without Command Marks. Until
        then the browser shows the app's home, and when the report lands it
        navigates to the reported folder. A drive picked before that is undone
        by the late navigation, though both paths name the same home folder
        (nightly 51328200025, #6353). So wait for the report itself, not for a
        path that merely looks right.
        """
        reported = self.wait(
            lambda: str((self.driver.get_state("tabCwds") or {}).get(tab_id) or "") or None,
            timeout=timeout,
            what=f"tab {tab_id} to report its folder",
        )
        self.wait_for_file_browser_folder(reported, timeout=timeout)
        return self.wait_file_browser_settled(timeout=timeout)

    # -- entries -----------------------------------------------------------------
    def file_row_exists(self, name: str) -> bool:
        """Whether a file-browser row for entry ``name`` is currently listed."""
        return self.driver.exists(file_row_testid(name))

    def wait_for_file_row(
        self, name: str, *, timeout: float = DEFAULT_WAIT_TIMEOUT, refresh_every: float = 2.0
    ) -> None:
        """Poll until entry ``name`` lists, filtering to it and refreshing as needed.

        Two app behaviors make the naive "refresh and look for the row" wait wrong,
        and this handles both:

        **The listing is virtualized** (``@tanstack/react-virtual``), so only the
        visible window of rows (+ ``ROW_OVERSCAN``) is ever mounted — roughly the
        first ~33 of them at the default sidebar height. An entry further down the
        sort order has **no DOM node at all**, so ``file-row-<name>`` would never
        appear no matter how long or how often we refreshed. A real home directory
        blows past that window easily (#1582: the sentinel sorted to index 80 of
        104), which is why every case that waits on a *newly created* entry failed
        while the ones that only read the path passed. So this types ``name`` into
        the browser's filter box — the same affordance a user reaches for — which
        narrows ``displayEntries`` until the row is inside the mounted window.

        **The directory is only re-read on navigation/refresh**, so a file created
        from the terminal (or while the Files sidebar was hidden) is not in the
        cached listing — and a terminal ``touch``/``printf`` runs async, so a
        single up-front refresh can fire before the file even exists. This
        refreshes every ``refresh_every`` seconds while polling, which reveals the
        entry without the per-tick refresh storm that overwhelmed the WebKit
        renderer. Set ``refresh_every`` to 0 to never refresh (the entry is
        expected to already be in the current listing).

        The filter is **left applied** on return: the row's DOM node exists only
        because of it, so clearing it here would unmount the very row the caller
        is about to click or assert on. Refreshing keeps the filter (only
        navigation resets it), so the two mechanisms compose. Call
        :meth:`clear_entry_filter` when a test needs the whole listing back.
        """
        # Its own UI poll loop (not SystemTest.wait), so it records its own
        # timing sample under a named op and takes that op's deadline (#4216).
        op = deadlines.FILE_ROW_OP
        budget = deadlines.ui_budget(timeout, op)
        started = time.monotonic()
        deadline = started + budget
        next_refresh = 0.0  # refresh immediately on the first tick
        while time.monotonic() < deadline:
            now = time.monotonic()
            # A listing still in flight (Refresh is off while its async re-list
            # runs, e.g. behind transfers on the same SFTP session) brings the
            # new entries itself: skip this tick rather than wait for it.
            if refresh_every and now >= next_refresh and self._refresh_ready():
                self.driver.click(self.REFRESH)
                next_refresh = now + refresh_every
            # Re-applied every tick, not once up front: navigating (which some
            # callers do between ticks) clears the filter, and re-typing the same
            # value is a no-op for React's controlled input.
            if self.driver.exists(self.FILTER):
                self.filter_entries(name)
            if self.file_row_exists(name):
                timing.record(op, time.monotonic() - started, budget)
                return
            time.sleep(0.5)  # the directory only changes on a refresh, so poll gently
        timing.record(op, time.monotonic() - started, budget, timed_out=True)
        raise AssertionError(f"timed out waiting for file row {name!r}")

    # -- filter ------------------------------------------------------------------
    def filter_entries(self, query: str) -> None:
        """Narrow the listing to entries whose name contains ``query``.

        Matching is case-insensitive and substring-based (``filterEntries`` in
        ``app/src/utils/fileBrowserNav.ts``). Passing ``""`` clears the filter.
        """
        self.driver.type(self.FILTER, query)

    def clear_entry_filter(self) -> None:
        """Drop any active filter so the full listing shows again.

        The search field is not rendered over an empty folder (``SidebarSearch``
        hides with no items, #6476/#8572) and it always shows while a query is
        set, so a missing field means there is no filter to clear.
        """
        if not self.driver.exists(self.FILTER):
            return
        self.filter_entries("")

    def _refresh_ready(self) -> bool:
        """Whether Refresh is shown and takes a click: not mid-listing."""
        return (
            self.driver.exists(self.REFRESH)
            and self.driver.get_attribute(self.REFRESH, "disabled") is None
            and self.driver.get_attribute(self.REFRESH, "aria-disabled") != "true"
        )

    def refresh_file_browser(self, timeout: float = 30.0) -> None:
        """Re-list the current directory via the toolbar refresh button.

        Refresh is ``disabled`` while its previous re-list is still running (the
        shared Button's async pending state): a slow listing, such as one queued
        behind transfers on the same SFTP session, outlasts the bridge click's
        2 s wait. Wait for it first, as a user waits for the spinner.
        """
        self.wait(self._refresh_ready, timeout=timeout, what="the file-browser Refresh")
        self.driver.click(self.REFRESH)

    # -- navigation --------------------------------------------------------------
    def enter_directory(self, name: str) -> str:
        """Double-click directory row ``name`` to enter it; return the new path."""
        self.wait_for_file_row(name)
        self.driver.double_click(file_row_testid(name))
        return self.wait_for_path_contains(name)

    def navigate_up(self) -> str:
        """Click the Up button and return the resulting (parent) path."""
        before = self.file_browser_path()
        self.driver.click(self.UP)
        return self.wait(
            lambda: (lambda p: p if p != before else None)(self.file_browser_path()),
            what="the file-browser path to change after Up",
        )

    def _history_control(self, direction: str) -> str:
        return self.HISTORY_BACK if direction == "back" else self.HISTORY_FORWARD

    def history_step_available(self, direction: str) -> bool:
        """Whether the Back / Forward button is enabled (it has a folder to open)."""
        control = self._history_control(direction)
        return (
            self.driver.exists(control)
            and self.driver.get_attribute(control, "disabled") is None
            and self.driver.get_attribute(control, "aria-disabled") != "true"
        )

    def _path_change(self, act: Callable[[], None], what: str) -> str:
        before = self.file_browser_path()
        act()
        return self.wait(
            lambda: (lambda p: p if p and p != before else None)(self.file_browser_path()),
            what=what,
        )

    def history_step(self, direction: str) -> str:
        """Click the header's Back / Forward button; return the path it opens."""
        control = self._history_control(direction)
        self.wait(
            lambda: self.history_step_available(direction), what=f"{direction} to be available"
        )
        return self._path_change(
            lambda: self.driver.click(control), f"the path to change after {direction}"
        )

    def history_step_by_key(self, direction: str, row: str) -> str:
        """Press the Back / Forward shortcut on file row ``row``; return the new path."""
        key, modifiers = history_chord(direction, sys.platform)
        self.wait_for_file_row(row)
        return self._path_change(
            lambda: self.driver.press_key(key, file_row_testid(row), **modifiers),
            f"the path to change after the {direction} shortcut",
        )

    # -- drives (Windows) ----------------------------------------------------------
    def open_drive_menu(self) -> list[str]:
        """Open the "This PC" menu; return the drive letters it lists."""
        self.driver.click(self.DRIVES)
        self.wait(lambda: self.driver.exists(self.DRIVES_MENU), what="the This PC menu")
        self.wait(
            lambda: not self.driver.exists(f"{self.DRIVES}-loading"),
            what="the drives to be read",
        )
        return [
            letter
            for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
            if self.driver.exists(drive_item_testid(letter))
        ]

    def switch_drive(self, letter: str) -> str:
        """Pick drive ``letter`` in the open "This PC" menu; return the path shown."""
        before = self.file_browser_path()
        self.driver.click(drive_item_testid(letter))
        return self.wait(
            lambda: (lambda p: p if drive_switch_landed(p, letter, before) else None)(
                self.file_browser_path()
            ),
            what=f"the browser to show drive {letter}:",
        )

    # -- create ------------------------------------------------------------------
    def open_new_file_input(self) -> bool:
        """Click New File and return whether its inline input appeared."""
        self.invoke_file_browser_action(self.NEW_FILE)
        return self.wait(
            lambda: self.driver.exists(self.NEW_FILE_INPUT), what="the new-file input"
        )

    def open_new_folder_input(self) -> bool:
        """Click New Folder and return whether its inline input appeared."""
        self.invoke_file_browser_action(self.NEW_FOLDER)
        return self.wait(
            lambda: self.driver.exists(self.NEW_FOLDER_INPUT), what="the new-folder input"
        )

    def create_file_via_browser(self, name: str) -> None:
        """Create a file through the New File inline input and wait for its row."""
        self.open_new_file_input()
        self.driver.type(self.NEW_FILE_INPUT, name)
        # The inline row's field (#8803): Enter creates.
        self.driver.press_key("Enter", self.NEW_FILE_INPUT)
        self.wait_for_file_row(name)

    def create_folder_via_browser(self, name: str) -> None:
        """Create a folder through the New Folder inline input and wait for its row."""
        self.open_new_folder_input()
        self.driver.type(self.NEW_FOLDER_INPUT, name)
        self.driver.press_key("Enter", self.NEW_FOLDER_INPUT)
        self.wait_for_file_row(name)

    # -- context menu ------------------------------------------------------------
    def open_file_menu(self, name: str) -> None:
        """Right-click the row for entry ``name`` and wait for its context menu."""
        self.wait_for_file_row(name)
        self.driver.context_menu(file_row_testid(name))
        self.wait(
            lambda: self.driver.exists("context-file-delete"),
            what=f"the {name!r} file context menu",
        )

    def delete_entry(self, name: str) -> None:
        """Delete entry ``name`` permanently via its context menu, confirming the dialog.

        A local entry is deleted with "Delete permanently…" so a test never
        fills the real Trash (#8802); a remote one has only "Delete…". Both
        prompt a :class:`ConfirmDeleteDialog`; this confirms it and waits for
        the row to disappear (the listing refreshes after the delete).
        """
        self.open_file_menu(name)
        permanent = "context-file-delete-permanently"
        self.driver.click(permanent if self.driver.exists(permanent) else "context-file-delete")
        self.wait(
            lambda: self.driver.exists("confirm-delete-confirm"),
            what="the delete-confirm dialog",
        )
        self.driver.click("confirm-delete-confirm")
        self.wait(lambda: not self.file_row_exists(name), what=f"{name!r} to be deleted")

    def cancel_inline_input(self) -> None:
        """Dismiss an open inline new-file / new-folder input via Escape."""
        try:
            self.driver.press_key("Escape")
        except BridgeError:
            pass
