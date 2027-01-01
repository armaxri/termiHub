"""Connection-editor and connection-list flows (issues #807, #812 → #831).

``ConnectionsUi`` owns everything that drives the connection editor and the
connection-list sidebar: opening the editor, creating local/SSH connections, and
the list's find/duplicate/context-menu flows. It resolves a stable *name* to its
UUID-keyed sidebar element through the store lookups in
:mod:`~termihub_harness.ui.lookups`.

Methods reuse the base class's ``self.driver`` (the live bridge) and ``self.wait``
(poll-until-truthy, retrying on ``BridgeError``), so each flow waits out the async
sidebar/editor re-renders instead of sleeping.
"""

from __future__ import annotations

import sys
import uuid
from typing import Any, Callable, Optional

from ..bridge import BridgeError
from .base import HarnessMixin
from .lookups import (
    connection_item_testid,
    find_connection,
    find_folder,
    folder_toggle_testid,
)


class ConnectionsUi(HarnessMixin):
    """Connection-editor + connection-list interactions for ``SystemTest`` suites."""

    # Stable connection-list / editor testids (UUID-free).
    #: Entries of the Saved header's "New ▾" menu (#5848): mounted only while
    #: the menu is open.
    NEW_CONNECTION_FOLDER = "connection-list-new-folder"
    NEW_CONNECTION = "connection-list-new-connection"
    IMPORT_SETTINGS = "connection-list-open-import-settings"
    #: The Saved header's one "New ▾" trigger (#5848). It replaced the three
    #: header icons and their responsive "…" menu (#4824), so it is the menu
    #: :meth:`invoke_toolbar_action` opens to reach an entry. Not ``NEW_MENU``:
    #: that is ``FilesUi``'s, and a suite mixing both would drive that one.
    NEW_CONNECTION_MENU = "connection-list-new-menu"
    #: How long a click on the menu's "New connection" entry may take to open the
    #: editor before :meth:`open_new_connection_editor` clicks through again.
    EDITOR_FROM_MENU_TIMEOUT = 5.0
    #: How long a plain Save may take to close the saved editor (it awaits the
    #: persisted connection first) before the next step goes on regardless.
    EDITOR_CLOSE_AFTER_SAVE_TIMEOUT = 10.0
    #: How long the menu's "New folder" entry may take to show the inline input
    #: before :meth:`create_folder` opens it again, and how often it tries.
    FOLDER_INPUT_FROM_MENU_TIMEOUT = 5.0
    FOLDER_INPUT_ATTEMPTS = 4
    TOOLBAR_OVERFLOW = NEW_CONNECTION_MENU
    FOLDER_NAME_INPUT = "inline-folder-name-input"
    FOLDER_CONFIRM = "inline-folder-confirm"
    EDITOR_NAME = "connection-editor-name-input"
    EDITOR_TYPE = "connection-editor-type-select"
    EDITOR_SAVE = "connection-editor-save"
    EDITOR_SAVE_CONNECT = "connection-editor-save-connect"
    EDITOR_CANCEL = "connection-editor-cancel"
    EDITOR_NAME_ERROR = "connection-editor-name-error"

    # The SSH key-path field renders a KeyPathInput combobox (browse + key
    # autocomplete), so its input/browse testids carry the KeyPathInput suffix.
    KEY_PATH_INPUT = "field-keyPath-key-path-input"
    KEY_PATH_BROWSE = "field-keyPath-key-path-browse"

    # Connection context-menu item testids.
    CTX_EDIT = "context-connection-edit"
    CTX_DUPLICATE = "context-connection-duplicate"
    CTX_DELETE = "context-connection-delete"
    # "Network tools" submenu (#6833) and its Ping item.
    CTX_NETWORK_TOOLS = "context-connection-network-tools"
    CTX_PING = "context-connection-ping"

    # Confirm button of the connection-delete confirmation dialog. Deleting a
    # connection became guarded by a confirm dialog in #1343; it renders through
    # ``ConfirmDeleteDialog`` with ``testIdBase="confirm-delete"``, so the confirm
    # button is ``confirm-delete-confirm`` (not the default ``confirm-dialog-*``).
    CONFIRM_DELETE = "confirm-delete-confirm"

    # -- lookups -----------------------------------------------------------------
    def find_connection(self, name: str) -> Optional[dict[str, Any]]:
        return find_connection(self.driver, name)

    def find_folder(self, name: str) -> Optional[dict[str, Any]]:
        return find_folder(self.driver, name)

    def require_connection(self, name: str) -> dict[str, Any]:
        """Wait until a connection named ``name`` exists in the store, returning it."""
        return self.wait(lambda: self.find_connection(name), what=f"connection {name!r}")

    def require_stable_connection(self, name: str) -> dict[str, Any]:
        """Wait until a connection exists with its *settled* (persisted) id.

        The editor assigns an optimistic ``conn-<timestamp>`` id when it saves; the
        backend then reloads from disk and replaces it with the path-based persisted
        id (``compute_connection_id`` → the name for a top-level connection). A flow
        that keys something on the id — e.g. a saved credential, for a
        reuse-on-reconnect test — must wait for that swap, or it stores under the
        soon-to-be-replaced optimistic id and orphans it. Returns the connection
        once its id is no longer the ``conn-`` optimistic placeholder.
        """

        def settled() -> Optional[dict[str, Any]]:
            conn = self.find_connection(name)
            if conn is None or str(conn["id"]).startswith("conn-"):
                return None
            return conn

        return self.wait(settled, what=f"connection {name!r} id to settle")

    # -- editor ------------------------------------------------------------------
    def editor_open(self) -> bool:
        """Whether the connection editor name field is currently present."""
        return self.driver.exists(self.EDITOR_NAME)

    def field_visible(self, key: str) -> bool:
        """Whether the ``DynamicForm`` field with schema ``key`` is rendered.

        The editor renders type-specific fields as ``field-<schemaKey>`` from the
        backend schema, so this resolves a schema key to its presence in the DOM.
        """
        return self.driver.exists(f"field-{key}")

    def expand_form_group(self, group: str) -> None:
        """Open the editor's collapsed settings group ``group`` (e.g. ``advanced``).

        Fields of a collapsed group (SSH's Advanced: shell, X11, timeouts) are
        mounted but hidden; a bridge click or type refuses a hidden control
        (#6149), as a user could not reach it either. No-op when the group is
        open or absent.
        """
        toggle = f"form-group-{group}-toggle"
        if not self.driver.exists(toggle):
            return
        if self.driver.get_attribute(toggle, "aria-expanded") == "true":
            return
        self.driver.click(toggle)
        self.wait(
            lambda: self.driver.get_attribute(toggle, "aria-expanded") == "true",
            what=f"the {group} settings group to open",
        )

    def create_folder(self, name: str) -> dict[str, Any]:
        """Create a connection folder via the sidebar toolbar, returning it with a
        *settled* (persisted) id.

        The sidebar adds the folder with an optimistic ``folder-<timestamp>`` id
        (``ConnectionList.tsx``), but the backend persists the tree and reloads it
        with a **path-based** id (``compute_folder_id`` == the folder name for a
        top-level folder), so the region cache — and the ``folder-toggle-<id>``
        the tree renders — swap to that persisted id a moment later. Returning the
        transient optimistic id lets a caller key a folder-context gesture on an id
        the DOM has already re-rendered away from: :meth:`folder_context_action`
        then polls forever for ``folder-toggle-folder-<timestamp>`` and times out,
        the deterministic macOS+Windows nightly failure in #2703. So wait for the
        id to settle out of the ``folder-`` optimistic form before handing it back,
        mirroring :meth:`require_stable_connection` for the ``conn-`` placeholder.
        (Harness folder names never begin ``folder-``, so the prefix check cannot
        mistake a persisted id for the optimistic one.)
        """
        self._open_inline_folder_input(name)
        self.driver.click(self.FOLDER_CONFIRM)

        def settled() -> Optional[dict[str, Any]]:
            folder = self.find_folder(name)
            if folder is None or str(folder["id"]).startswith("folder-"):
                return None
            return folder

        return self.wait(settled, what=f"folder {name!r} id to settle")

    def _open_inline_folder_input(self, name: str) -> None:
        """Open the Saved section's inline folder input and type ``name`` into it.

        The input cancels itself when it loses the focus while still empty
        (``InlineFolderInput``'s blur, #6843). Right after the app starts, the
        window is still settling its focus, so an input opened in that moment
        can close again before the first poll sees it, and the wait times out on
        an input nobody will reopen (the Windows MobaXterm import, the suite's
        first step in a fresh app). So open it again when it is gone, the way
        :meth:`open_new_connection_editor` clicks through again. Idempotent: it
        only reopens while no input is open, and a typed name commits on blur.
        """
        for attempt in range(self.FOLDER_INPUT_ATTEMPTS):
            last = attempt == self.FOLDER_INPUT_ATTEMPTS - 1
            if attempt == 0 or not self.driver.exists(self.FOLDER_NAME_INPUT):
                self.invoke_toolbar_action(
                    self.NEW_CONNECTION_FOLDER, overflow=self.TOOLBAR_OVERFLOW
                )
            try:
                self.wait(
                    lambda: self.driver.exists(self.FOLDER_NAME_INPUT),
                    timeout=self.FOLDER_INPUT_FROM_MENU_TIMEOUT,
                    what="the folder name input",
                )
                self.driver.type(self.FOLDER_NAME_INPUT, name)
                return
            except AssertionError:
                if last:
                    raise
            except BridgeError as exc:
                # The input closed between the poll and the typing.
                if "no element" not in str(exc) or last:
                    raise

    def open_new_connection_editor(self) -> None:
        """Open a fresh connection editor and wait for its name field.

        Retries the click rather than firing once: right after a terminal
        connects/closes the connection list re-renders (the store reloads and the
        sidebar view can briefly change), so a single click can land while the
        New Connection button is absent. Clicking only while the editor isn't yet
        open keeps this idempotent (it never reopens an already-open editor).
        """

        def editor_open() -> bool:
            # The agent editor shares the name field's test id: only an editor
            # with the connection-type select is a connection editor.
            return self.driver.exists("connection-editor-name-input") and self.driver.exists(
                self.EDITOR_TYPE
            )

        def opened() -> bool:
            if editor_open():
                return True
            # The New Connection button lives only in the connections sidebar
            # view; an earlier file-browser step can leave the sidebar on
            # "files" (seen in the #957 operator run), where the button is
            # absent and the click can never land. Switch back first so this
            # works regardless of the incoming view.
            if not self._toolbar_entry_present():
                self._ensure_connections_sidebar()
            # New connection is an entry of the header's "New ▾" menu (#5848).
            # Opening the menu mounts the entry, so the next poll clicks it.
            if self.driver.exists(self.NEW_CONNECTION):
                self.driver.click(self.NEW_CONNECTION)
                # The entry closes the menu and the editor mounts a render later.
                # A poll in that gap would click "New ▾" again and leave the menu
                # open over the editor, holding the focus (#6353): wait for the
                # editor this click opens before trying again.
                try:
                    return self.wait(
                        editor_open,
                        timeout=self.EDITOR_FROM_MENU_TIMEOUT,
                        what="the editor the New connection entry opens",
                    )
                except AssertionError:
                    return False
            if self.driver.exists(self.NEW_CONNECTION_MENU):
                self.driver.click(self.NEW_CONNECTION_MENU)
            return editor_open()

        self.wait(opened, what="the connection editor")

    def _toolbar_entry_present(self) -> bool:
        """Whether the Saved header shows its "New ▾" menu (or the menu is open)."""
        return self.driver.exists(self.NEW_CONNECTION) or self.driver.exists(
            self.NEW_CONNECTION_MENU
        )

    def _ensure_connections_sidebar(self) -> None:
        """Show the connections sidebar view if it is not already active.

        Kept self-contained (rather than depending on ``SidebarUi``) so every
        suite that mixes in :class:`ConnectionsUi` gets the corrective switch.
        Only clicks when the view differs, so it never toggles an already-open
        connections sidebar shut.
        """
        try:
            on_connections = self.driver.get_state("sidebarView") == "connections"
        except BridgeError:
            on_connections = False
        if not on_connections and self.driver.exists("activity-bar-connections"):
            self.driver.click("activity-bar-connections")

    def _try_select(self, test_id: str, value: str) -> bool:
        """``driver.select`` that returns True, for use as a :meth:`wait` predicate.

        A native ``<select>`` whose options load asynchronously raises a
        ``BridgeError`` ("option … not found") until the option exists; wrapping
        the call lets :meth:`wait` retry until it succeeds.
        """
        self.driver.select(test_id, value)
        return True

    def select_connection_type(self, type_id: str) -> None:
        """Choose a connection type in an open editor, waiting for its options.

        The type ``<select>``'s options come from the async-loaded
        ``connectionTypes`` store, so they can lag the editor render — retry the
        select until the requested option exists (``self.wait`` swallows the
        ``BridgeError`` and retries).
        """
        self.wait(
            lambda: self._try_select("connection-editor-type-select", type_id),
            what=f"the {type_id!r} connection-type option to load",
        )

    def _select_when_available(self, test_id: str, value: str, *, what: str) -> None:
        """Select ``value`` in a select or combobox whose options load asynchronously.

        Editor dropdown options come from async-loaded backend state (detected
        shells, WSL distros), so the requested option can lag the field's render.
        Retry the select until the option exists (``self.wait`` swallows the
        ``BridgeError`` from a not-yet-present option and retries).
        """
        self.wait(lambda: self._try_select(test_id, value), what=what)

    def _fill_starting_directory(self, value: str) -> None:
        """Fill the editor's optional ``field-startingDirectory`` (awaiting it).

        Shared by the local and WSL editors, whose schemas both expose a
        ``startingDirectory`` field that the backend expands (``/tmp``, ``~/...``,
        ``${env:VAR}``).
        """
        self.wait(
            lambda: self.driver.exists("field-startingDirectory"),
            what="the starting-directory field",
        )
        self.driver.type("field-startingDirectory", value)

    def select_shell(self, shell: str) -> None:
        """Choose a shell in the open Local editor's ``field-shell`` picker.

        The picker (an editable combobox, #9582) lists the detected shells from
        the backend ``settings_schema`` (e.g. ``powershell``/``cmd``/``gitbash``
        on Windows); the bridge ``select`` verb opens its list and picks.
        """
        self._select_when_available(
            "field-shell", shell, what=f"the {shell!r} shell option to load"
        )

    def create_local_connection(
        self,
        name: str,
        *,
        shell: Optional[str] = None,
        starting_directory: Optional[str] = None,
        command_marks: Optional[bool] = None,
        connect: bool = False,
        description: Optional[str] = None,
    ) -> str:
        """Create a local-shell connection (the default editor type).

        ``description`` fills the optional one-line description (#5757).

        ``shell`` selects a specific entry in the ``field-shell`` dropdown (e.g.
        ``"powershell"``, ``"cmd"``, ``"gitbash"``); when omitted the platform
        default is kept. ``starting_directory`` fills the optional
        ``field-startingDirectory`` so the shell opens there (supports ``/tmp``,
        ``~/...`` and ``${env:VAR}``, which the backend expands). ``connect=True``
        clicks **Save and connect**, which saves then immediately opens the terminal
        — so the caller never needs a sidebar double-click. ``command_marks``
        sets the opt-in "Command Marks (Shell Hook)" toggle on (``True``) or off
        (``False``); ``None`` keeps the editor's default, which the app-level
        "Shell Integration by Default" setting still turns on (#5042).
        """
        self.open_new_connection_editor()
        self.driver.type(self.EDITOR_NAME, name)
        if description is not None:
            self.driver.type("connection-editor-description-input", description)
        if shell is not None:
            self.select_shell(shell)
        if starting_directory is not None:
            self._fill_starting_directory(starting_directory)
        if command_marks is not None:
            self.set_command_marks(command_marks)
        self._click_editor_save(connect)
        self.require_connection(name)
        return name

    def set_command_marks(self, on: bool) -> None:
        """Set the open editor's "Command Marks (Shell Hook)" toggle to ``on``.

        SSH keeps the toggle in its collapsed Advanced group, where it is mounted
        but hidden; open that group first (#6277).
        """
        self.wait(
            lambda: self.driver.exists("field-shellIntegration"),
            what="the Command Marks toggle",
        )
        self.expand_form_group("advanced")
        want = "true" if on else "false"

        def marks_set() -> bool:
            # Re-click until the switch reports the wanted state: a click
            # that lands while the form is still initialising is lost.
            if self.driver.get_attribute("field-shellIntegration", "aria-checked") == want:
                return True
            self.driver.click("field-shellIntegration")
            return False

        self.wait(marks_set, what=f"the Command Marks toggle to read {want}")

    def open_cwd_following_terminal(self) -> Optional[str]:
        """Make sure a local terminal is open whose ``cd`` the file browser follows.

        Off Windows every local shell is followed from its process directory
        (#5009), so any terminal will do (``ensure_terminal``) and this returns
        ``None``. On Windows the default shell is PowerShell, whose location is
        not its process directory: the browser follows its ``cd`` only with
        Command Marks on (#5017). So this opens and connects a local connection
        with them on, switches to its tab once its prompt is up, and returns the
        tab's id. Needs ``TerminalUi`` and ``TabsUi`` in the suite.
        """
        if not sys.platform.startswith("win"):
            self.ensure_terminal()  # type: ignore[attr-defined]  # TerminalUi
            return None
        name = f"sys-cwd-follow-{uuid.uuid4().hex[:8]}"
        self.create_local_connection(name, command_marks=True, connect=True)
        tab = self.wait(
            lambda: self.find_tab(name),  # type: ignore[attr-defined]  # TabsUi
            what=f"the {name!r} terminal tab",
        )
        self.switch_to_tab(tab["id"])  # type: ignore[attr-defined]  # TabsUi
        self.wait(
            lambda: self.driver.read_terminal(tab["id"]).strip() != "",
            what="the Command Marks PowerShell's prompt",
        )
        return tab["id"]

    def create_ssh_connection(
        self,
        name: str,
        *,
        host: str,
        port: int,
        username: str,
        auth_method: str = "password",
        key_path: Optional[str] = None,
        password: Optional[str] = None,
        save_password: bool = False,
        auto_reconnect: bool = True,
        connect: bool = False,
        before_save: Optional[Callable[[], None]] = None,
        x11_forwarding: bool = False,
    ) -> None:
        """Fill the editor for an SSH connection and save (or Save and connect).

        ``connect=True`` clicks **Save and connect**, which saves then immediately
        opens the session — raising the password prompt for password auth — so a
        test never needs a sidebar double-click. ``auth_method`` selects the
        native ``field-authMethod`` dropdown; pass ``key_path`` for key auth.
        ``save_password=True`` toggles the "Save credentials" switch — required to
        raise the key-passphrase prompt on the sidebar-connect path. That field is
        only present when the credential store is not in ``"none"`` mode (see
        :class:`~termihub_harness.ui.CredentialStoreUi`).
        ``password`` types the password into the form's own Password field. With
        ``save_password=True`` the save itself writes it to the credential store
        (``prepare_for_storage``), with no connect — the way to save a password
        for a connection that never connects. A password typed into the connect
        prompt is saved only once the connect succeeds (#5156, #5262).
        ``auto_reconnect=False`` flips the default-on "Auto-Reconnect" toggle off,
        for a test that exercises the manual disconnect overlay
        rather than the automatic reconnect loop.
        ``before_save`` runs after the SSH fields are filled and before the save
        click — the hook :class:`~termihub_harness.ui.JumpHostUi` uses to fill the
        Jump Host section of the same form.
        ``x11_forwarding=True`` turns the default-off X11 forwarding toggle on
        (#5555), for a test against the ``ssh-x11`` fixture.
        """
        self.fill_ssh_connection_form(
            name,
            host=host,
            port=port,
            username=username,
            auth_method=auth_method,
            key_path=key_path,
            password=password,
            save_password=save_password,
            auto_reconnect=auto_reconnect,
        )
        if x11_forwarding:
            self.wait(
                lambda: self.driver.exists("field-enableX11Forwarding"),
                what="the X11-forwarding toggle",
            )
            self.expand_form_group("advanced")  # X11 lives in the collapsed Advanced group
            self.driver.click("field-enableX11Forwarding")  # off → on
        if before_save is not None:
            before_save()
        self._click_editor_save(connect)

    def fill_ssh_connection_form(
        self,
        name: str,
        *,
        host: str,
        port: int,
        username: str,
        auth_method: str = "password",
        key_path: Optional[str] = None,
        password: Optional[str] = None,
        save_password: bool = False,
        auto_reconnect: bool = True,
    ) -> None:
        """Open a new connection editor and fill an SSH connection, without saving.

        The first half of :meth:`create_ssh_connection`, for a test that acts on
        the unsaved form itself — **Test** (``connection-editor-test``) or the
        Jump Host section — before (or instead of) saving (#4005).
        """
        self.open_new_connection_editor()
        self.driver.type("connection-editor-name-input", name)
        self.select_connection_type("ssh")
        self.wait(
            lambda: self.driver.exists("field-host"), what="the SSH connection fields"
        )
        self.driver.type("field-host", str(host))
        self.driver.type("field-port", str(port))
        self.driver.type("field-username", username)
        if auth_method:
            self.driver.select("field-authMethod", auth_method)
        if key_path is not None:
            # The keyPath field renders a KeyPathInput (with browse + key
            # autocomplete), so its input testid is the KeyPathInput one, not a
            # plain ``field-keyPath``.
            self.wait(
                lambda: self.driver.exists(self.KEY_PATH_INPUT),
                what="the SSH key-path field",
            )
            self.driver.type(self.KEY_PATH_INPUT, str(key_path))
        if password is not None:
            self._type_form_password(password)
        if save_password:
            # The "Save credentials" toggle is a checkbox; a click flips it on so
            # key auth prompts for (and would store) the key passphrase.
            self.wait(
                lambda: self.driver.exists("field-savePassword"),
                what="the Save credentials toggle",
            )
            if self.driver.get_attribute("field-savePassword", "aria-checked") != "true":
                self.driver.click("field-savePassword")
            self.wait(
                lambda: self.driver.get_attribute("field-savePassword", "aria-checked") == "true",
                what="the Save credentials toggle to be on",
            )
        if not auto_reconnect:
            self.wait(
                lambda: self.driver.exists("field-autoReconnect"),
                what="the Auto-Reconnect toggle",
            )
            # Auto-reconnect lives in SSH's collapsed Advanced group (#6256).
            self.expand_form_group("advanced")
            self.driver.click("field-autoReconnect")

    def _type_form_password(self, password: str) -> None:
        """Type ``password`` into the SSH form's Password field and wait until it holds it.

        The field is controlled by React; if a re-render resets it after the
        harness typed, it is typed again rather than saved empty (as for the
        connect prompt, #4995).
        """
        field = "field-password"
        self.wait(lambda: self.driver.exists(field), what="the SSH Password field")

        def holds_password() -> bool:
            if self.driver.get_value(field) == password:
                return True
            print(f"[connections] {field} does not hold the password; typing it (again)")
            self.driver.type(field, password)
            return False

        if self.driver.get_value(field) != password:
            self.driver.type(field, password)
        self.wait(holds_password, what=f"{field} to hold the typed password")

    def _click_editor_save(self, connect: bool) -> None:
        """Click Save / Save and connect once the form reports itself valid.

        Shared by every ``create_*_connection`` helper (SSH/local/telnet/serial/
        FTP/WSL), which all previously fired an immediate click.

        The editor gates both buttons on ``canSave``, which is recomputed
        asynchronously: the schema-driven form validates (react-hook-form + zod)
        and reports validity up through an effect, so it trails the last field we
        type by a render or two. The buttons are ``aria-disabled``/``data-invalid``
        rather than natively ``disabled``, so a bridge click still dispatches — but
        ``handleSaveAndConnect``/``handleSave`` early-return on ``!canSave`` (they
        just focus the first invalid field). A click that lands in that window is
        therefore a silent no-op: the editor stays open and — on the connect path —
        the session (and any password prompt) never opens. Gate on the button
        clearing its ``data-invalid`` flag (``data-invalid={!canSave || undefined}``,
        so absent once valid) before clicking, so the click is never swallowed.

        A plain Save closes the editor only once the connection is persisted
        (the save awaits the persisted id), so the saved editor lingers a moment
        after the click. Wait for it to go: otherwise the next
        :meth:`open_new_connection_editor` takes the closing editor for a fresh
        one and its name field vanishes under the typing (product run
        2026-12-09). Not fatal: a save that keeps the editor open (a rejected
        form, a confirm dialog) is for the caller to grade.
        """
        button = "connection-editor-save-connect" if connect else "connection-editor-save"
        self.wait(
            lambda: self.driver.get_attribute(button, "data-invalid") is None,
            what="the connection form to report itself valid",
        )
        self.driver.click(button)
        if not connect:
            try:
                self.wait(
                    lambda: not self.driver.exists(button),
                    timeout=self.EDITOR_CLOSE_AFTER_SAVE_TIMEOUT,
                    what="the saved editor to close",
                )
            except AssertionError:
                pass

    def create_telnet_connection(
        self,
        name: str,
        *,
        host: str,
        port: int,
        connect: bool = False,
        connect_timeout_secs: Optional[int] = None,
        before_save: Optional[Callable[[], None]] = None,
    ) -> None:
        """Fill the editor for a Telnet connection and save (or Save and connect).

        Telnet has no auth step in termiHub — login happens inside the session —
        so ``connect=True`` opens a live terminal directly with no password
        prompt. ``field-host`` / ``field-port`` are plain text inputs.
        ``connect_timeout_secs`` fills "Connect timeout (s)" (empty = the
        backend's default), for a grade that waits out a connect (#6268).
        ``before_save`` runs after those fields are filled and before the save
        click, e.g. to fill the shared Jump host section (#9190).
        """
        self.open_new_connection_editor()
        self.driver.type("connection-editor-name-input", name)
        self.select_connection_type("telnet")
        self.wait(
            lambda: self.driver.exists("field-host"),
            what="the Telnet connection fields",
        )
        self.driver.type("field-host", str(host))
        self.driver.type("field-port", str(port))
        if connect_timeout_secs is not None:
            # The connect timeout lives in the collapsed Advanced group (#9102).
            self.expand_form_group("advanced")
            self.driver.type("field-connectTimeoutSecs", str(connect_timeout_secs))
        if before_save is not None:
            before_save()
        self._click_editor_save(connect)

    def create_ftp_connection(
        self,
        name: str,
        *,
        host: str = "ftp.example.com",
        port: int = 21,
        tls_mode: str = "none",
        anonymous: bool = False,
        connect: bool = False,
    ) -> None:
        """Fill the editor for an FTP connection and save (or Save and connect).

        ``tls_mode`` selects the native ``field-tlsMode`` dropdown: ``"none"`` for
        plain FTP (the schema default), ``"explicit"`` / ``"implicit"`` for FTPS.
        Only host/port/tlsMode are required by the backend schema, so
        username/password are left empty — enough to save a connection and drive
        the pre-connect insecure-FTP warning flow (#1338). That warning modal is
        raised on the sidebar connect path (double-click) for plain FTP, so tests
        save here (``connect=False``) and connect via :meth:`connect_connection`.

        ``anonymous`` ticks **Use anonymous login** (``field-anonymous``, default
        off), so the saved connection can actually log in to a server that allows
        anonymous browsing — the ``ftp-server`` fixture does (#4006).
        """
        self.open_new_connection_editor()
        self.driver.type("connection-editor-name-input", name)
        self.select_connection_type("ftp")
        self.wait(
            lambda: self.driver.exists("field-host"), what="the FTP connection fields"
        )
        self.driver.type("field-host", str(host))
        self.driver.type("field-port", str(port))
        if tls_mode:
            self._select_when_available(
                "field-tlsMode", tls_mode, what=f"the {tls_mode!r} TLS-mode option"
            )
        if anonymous:
            self.wait(
                lambda: self.driver.exists("field-anonymous"),
                what="the FTP anonymous-login toggle",
            )
            self.driver.click("field-anonymous")
            # The username/password fields hide while anonymous is on.
            self.wait(
                lambda: not self.driver.exists("field-username"),
                what="the FTP credential fields to hide for anonymous login",
            )
        self._click_editor_save(connect)
        self.require_connection(name)

    def open_serial_editor(self) -> None:
        """Open the editor and switch it to the Serial type, awaiting its fields.

        The serial port field is an **editable combobox** (an ``<input>`` with a
        ``field-port-toggle`` chevron that opens the ``field-port-listbox`` of
        detected ports, #7455), so an arbitrary device path can be typed into
        ``field-port`` — see :meth:`create_serial_connection`.
        """
        self.open_new_connection_editor()
        self.select_connection_type("serial")
        self.wait(
            lambda: self.driver.exists("field-port"),
            what="the Serial connection fields",
        )

    def create_serial_connection(
        self,
        name: str,
        *,
        port: str,
        connect: bool = False,
        auto_reconnect: bool = True,
        flow_control: Optional[str] = None,
    ) -> None:
        """Fill the editor for a Serial connection and save (or Save and connect).

        ``port`` is typed directly into the ``field-port`` combobox, so a path the
        OS does not enumerate (a virtual/socat PTY) works — the field is no longer
        a detection-only ``<select>`` (#854). Auto-reconnect is on by default for
        serial (#5390); ``auto_reconnect=False`` switches it off. ``flow_control``
        picks the Flow control option (``"none"``, ``"hardware"``,
        ``"software"``); the form's default (none) is kept when it is ``None``.
        """
        self.open_serial_editor()
        self.driver.type("connection-editor-name-input", name)
        self.driver.type("field-port", port)
        if flow_control is not None:
            self.wait(
                lambda: self.driver.exists("field-flowControl"),
                what="the Flow control field",
            )
            # Framing and flow control live in the collapsed Line settings group (#9105).
            self.expand_form_group("lineSettings")
            self.driver.select("field-flowControl", flow_control)
        if not auto_reconnect:
            self.wait(
                lambda: self.driver.exists("field-autoReconnect"),
                what="the Auto-reconnect toggle",
            )
            # Auto-reconnect lives in the collapsed Advanced group (#9102).
            self.expand_form_group("advanced")
            if self.driver.get_attribute("field-autoReconnect", "aria-checked") != "false":
                self.driver.click("field-autoReconnect")
            self.wait(
                lambda: self.driver.get_attribute("field-autoReconnect", "aria-checked")
                == "false",
                what="the Auto-reconnect toggle to be off",
            )
        self._click_editor_save(connect)

    def open_wsl_editor(self) -> None:
        """Open the editor and switch it to the WSL type, awaiting its fields.

        WSL is a **dedicated Windows-only connection type** (not an entry in the
        Local shell dropdown), registered only when the backend is built for
        Windows — so this only succeeds on a Windows host. The distribution field
        (``field-distribution``) is the detected-target picker (an editable
        combobox, #9505) whose options come from ``wsl.exe --list``; the bridge
        ``select`` verb opens its list and picks. See :meth:`create_wsl_connection`.
        """
        self.open_new_connection_editor()
        self.select_connection_type("wsl")
        self.wait(
            lambda: self.driver.exists("field-distribution"),
            what="the WSL connection fields",
        )

    def create_wsl_connection(
        self,
        name: str,
        *,
        distribution: str,
        starting_directory: Optional[str] = None,
        connect: bool = False,
    ) -> str:
        """Fill the editor for a WSL connection and save (or Save and connect).

        ``distribution`` selects the ``field-distribution`` option (a distro name
        from ``wsl.exe --list``, e.g. ``"Ubuntu"``). WSL has no auth step, so
        ``connect=True`` opens a live terminal directly with no password prompt.
        ``starting_directory`` fills the optional ``field-startingDirectory``.
        """
        self.open_wsl_editor()
        self.driver.type(self.EDITOR_NAME, name)
        self._select_when_available(
            "field-distribution",
            distribution,
            what=f"the {distribution!r} WSL distribution option to load",
        )
        if starting_directory is not None:
            self._fill_starting_directory(starting_directory)
        self._click_editor_save(connect)
        self.require_connection(name)
        return name

    def create_docker_connection(
        self,
        name: str,
        *,
        existing_container: Optional[str] = None,
        image: Optional[str] = None,
        initial_command: Optional[str] = None,
        command_marks: Optional[bool] = None,
        connect: bool = False,
    ) -> str:
        """Fill the editor for a Docker connection and save (or Save and connect).

        Pass exactly one of ``existing_container`` (Existing container mode:
        the name or id typed into ``field-existingContainer``) and ``image``
        (New container mode: ``field-image``; pull it first, so the connect
        does not reach a registry). The Shell field stays Auto: bash when the
        container has it, else sh. ``initial_command`` and ``command_marks``
        fill the Docker options group's **Initial command** and **Command
        marks (shell hook)** (#9504). Docker has no auth step, so
        ``connect=True`` opens a live terminal directly.
        """
        if (existing_container is None) == (image is None):
            raise ValueError("pass exactly one of existing_container and image")
        self.open_new_connection_editor()
        self.select_connection_type("docker")
        self.wait(
            lambda: self.driver.exists("field-containerMode"),
            what="the Docker connection fields",
        )
        self.driver.type(self.EDITOR_NAME, name)
        if existing_container is not None:
            self.driver.select("field-containerMode", "existing")
            self.wait(
                lambda: self.driver.exists("field-existingContainer"),
                what="the Existing container field",
            )
            self.driver.type("field-existingContainer", existing_container)
        else:
            self.driver.select("field-containerMode", "new")
            self.wait(lambda: self.driver.exists("field-image"), what="the Image field")
            self.driver.type("field-image", str(image))
        if initial_command is not None:
            self.wait(
                lambda: self.driver.exists("field-initialCommand"),
                what="the Initial command field",
            )
            self.driver.type("field-initialCommand", initial_command)
        if command_marks is not None:
            self.set_command_marks(command_marks)
        self._click_editor_save(connect)
        self.require_connection(name)
        return name

    # -- connecting --------------------------------------------------------------
    def connect_connection(self, name: str) -> None:
        """Connect a saved connection via a sidebar double-click.

        This is the only connect path that raises the SSH key-passphrase prompt
        (``ConnectionList``'s ``onDoubleClick`` → ``requestPassword``), unlike the
        editor's Save and connect. Mirrors :meth:`open_connection_menu`'s resilience:
        a save reloads connections from disk a few times and a connection's id can
        change across that reload, so the id is re-resolved by name on every poll
        and the double-click is dispatched only once the current item is mounted.
        """

        def double_clicked() -> bool:
            conn = self.find_connection(name)
            if conn is None:
                return False
            item = connection_item_testid(conn["id"])
            if not self.driver.exists(item):
                return False
            self.driver.double_click(item)
            return True

        self.wait(double_clicked, what=f"the {name!r} connection to connect")

    # -- context menu ------------------------------------------------------------
    def open_connection_menu(self, name: str) -> None:
        """Right-click a connection by name and wait for its menu to mount.

        Delegates to :meth:`HarnessMixin.open_named_context_menu`: the connection
        id is re-resolved by name on every poll (a save reloads connections from
        disk a few times and an id can change across that reload), and the
        right-click is dispatched only once the *current* item is in the DOM —
        otherwise the gesture races a reload that replaced or unmounted it.
        """
        self.open_named_context_menu(
            resolve=lambda: self.find_connection(name),
            testid_for=connection_item_testid,
            sentinel=self.CTX_EDIT,
            what=f"the {name!r} connection context menu",
        )

    def connection_context_action(self, name: str, action_test_id: str) -> None:
        """Right-click a connection by name and click a context-menu action, robustly.

        The Radix connection menu auto-closes, so opening it (polling until its
        sentinel mounts) and then firing a *separate* ``click`` races that close —
        the menu can dismiss between the sentinel appearing and the click landing,
        so the click misses and the flow times out under CI load (#2670/#2674, the
        context-menu flake). This guards both ends in one poll, mirroring
        :meth:`folder_context_action`:

        - The connection id can change across the store's post-save disk reloads,
          so the item is re-resolved by name every poll and the right-click is
          aimed at the *current* trigger (never a cached, unmounted id).
        - When the action item is already in the DOM the menu is open — click it
          in the same step, leaving no polling gap for it to close in.
        - Otherwise press Escape first to dismiss any stale / half-open menu (its
          full-screen Radix overlay would make the trigger unhittable and hang the
          right-click), re-open on the freshly-resolved trigger, and click if the
          item mounted immediately (else retry on the next poll). Re-issuing the
          right-click only while no menu item is visible avoids firing
          ``context_menu`` into an already-open overlay.

        The Delete action (#1343) then answers its confirm dialog — otherwise the
        click only *arms* it and the connection is never removed, which read as a
        silent timeout on the now-live nightly lane (#2670). Edit / duplicate /
        ping act immediately and need no confirm, so only the delete path waits.
        """

        def opened_and_clicked() -> bool:
            # Menu already open (item mounted) — click now, no gap to close in.
            if self.driver.exists(action_test_id):
                self.driver.click(action_test_id)
                return True
            conn = self.find_connection(name)
            if conn is None:
                return False
            trigger = connection_item_testid(conn["id"])
            if not self.driver.exists(trigger):
                return False
            # Clear any stale/half-open menu so its overlay does not block the
            # right-click, re-open on the current trigger, and click if it mounted.
            # The Escape is aimed at the trigger, never the focused element: an
            # open connection editor autofocuses its name input, and a bare
            # Escape lands there and *cancels* (closes) that editor tab — which
            # read as "no second edit tab" on Windows, where WebView2 honours the
            # autofocus when the app is the foreground window (#4968). Radix's
            # dismiss layer listens on the document, so the bubbled Escape still
            # closes a stale menu.
            self.driver.press_key("Escape", trigger)
            self.driver.context_menu(trigger)
            if self.driver.exists(action_test_id):
                self.driver.click(action_test_id)
                return True
            return False

        self.wait(
            opened_and_clicked,
            what=f"the {name!r} connection menu action {action_test_id!r}",
        )
        if action_test_id == self.CTX_DELETE:
            self.wait(
                lambda: self.driver.exists(self.CONFIRM_DELETE),
                what="the delete-connection confirm dialog",
            )
            self.driver.click(self.CONFIRM_DELETE)

    def folder_context_action(self, folder_id: str, action_test_id: str) -> None:
        """Right-click a folder and click a context-menu action, robustly.

        The Radix folder menu auto-closes, so the old ``exists``-poll followed by
        a *separate* ``click`` races the close — the menu can dismiss between the
        poll succeeding and the click landing, so the click misses and the flow
        times out (#2670, B7). This guards both ends in one poll:

        - When the action item is **not** in the DOM the menu is closed (or closed
          under us), so re-open it — pressing Escape first to dismiss any stale /
          half-open menu, otherwise its full-screen Radix overlay makes the folder
          toggle unhittable and the right-click blocks. The click is deferred to
          the next poll, once the item is confirmed present.
        - When the action item **is** present, click it immediately in the same
          step — no polling gap for the menu to close in between.

        Re-issuing the right-click only while no menu item is visible avoids
        firing ``context_menu`` into an already-open overlay (which hangs the
        bridge command), the failure the naive "re-open every poll" form hit.
        """

        def opened_and_clicked() -> bool:
            # Menu already open (item in the DOM) — click it now, no polling gap
            # for it to close in.
            if self.driver.exists(action_test_id):
                self.driver.click(action_test_id)
                return True
            # Menu closed (or closed under us) — dismiss any stale/half-open menu
            # so its overlay does not make the toggle unhittable, re-open, and
            # click if the item mounted immediately (else retry on the next poll).
            # Aimed at the toggle, not the focused element, so it cannot cancel a
            # focused editor tab (see ``connection_context_action``, #4968).
            toggle = folder_toggle_testid(folder_id)
            self.driver.press_key("Escape", toggle)
            self.driver.context_menu(toggle)
            if self.driver.exists(action_test_id):
                self.driver.click(action_test_id)
                return True
            return False

        self.wait(opened_and_clicked, what=f"the folder menu action {action_test_id!r}")

    def dismiss_menu(self) -> None:
        """Close any open context menu / dialog via Escape.

        The Escape goes to the *focused* element, so with a connection editor
        focused it cancels (closes) that editor — use it only where that is
        harmless, never to tidy up between edits whose tabs must survive (#4968).
        """
        self.driver.press_key("Escape")
