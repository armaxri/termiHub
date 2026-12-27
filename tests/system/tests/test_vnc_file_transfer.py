"""VNC file transfer over the SSH-tunnel side channel, through the app (#4192, #4193).

Concept ``vnc-clipboard-file-transfer`` phase 2: a VNC connection that rides an
SSH tunnel and opts into **File Transfer** uploads local files over an SFTP
channel opened on the tunnel's own SSH session — no RFB extension involved.

The suite connects the app to the ``vnc-server`` fixture **through** the
``ssh-password`` fixture's tunnel (the VNC target is the compose service name,
as seen from the SSH host), opens the toolbar **Files** popover, checks its
route line names the SSH host the bytes land on, and uploads a file with
**Upload files…** (the native picker is stubbed through the bridge — an OS
drag-and-drop cannot be synthesised). The bytes are then read back inside the
SSH container, and a second upload of the same name proves the "keep both"
rule (``name (1).ext``, never an overwrite). An OS drop of two files and a
folder onto the screen (synthetic Tauri drag-drop events, #4936) uploads the
same way and retires the guided MT-RD-10.

Phase 3 (#4193): **Browse remote files** opens the ordinary File Browser on the
same side channel — its route line names the SSH host and carrier — and the
browser's own Download (Save dialog stubbed) brings a file seeded in the SSH
container back to the local disk through the Transfers queue.

Phase 4 (#4194, #4265): a **direct** VNC connection links a saved SSH
connection under *File transfer via*. :class:`TestVncLinkedSshFileRoute` grades
the editor's picker (preselects the SSH connection on the VNC host, warns
naming both hosts for another one), an OS drop over the linked route, the
route falling back to "unavailable" once the linked connection is deleted
(MT-RD-11), and a link without a saved password: nothing is asked at start,
the Files popover asks, a cancel keeps the reason, Retry with Save uploads and
stores the password (MT-RD-12). The Docker VNC and SSH fixtures both publish
on ``127.0.0.1``, which is what makes them "the same host" here.

Integration-only (``-m integration``): it needs the Docker ``vnc`` profile and
the SSH fixture, so it runs in the nightly lane and skips cleanly without a
container runtime.
"""

from __future__ import annotations

import time
import uuid
from pathlib import Path

import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    SSH_HOST,
    SSH_PASSWORD,
    SSH_PASSWORD_PORT,
    SSH_PASSWORD_SERVICE,
    SSH_USERNAME,
    VNC_HOST,
    VNC_PASSWORD,
    VNC_PORT,
    ConnectionsUi,
    ContainerControl,
    CredentialStoreUi,
    FilesUi,
    JumpHostUi,
    OsDropUi,
    PasswordPromptUi,
    RemoteDesktopUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)

pytestmark = pytest.mark.integration

#: The VNC server as seen from inside the SSH container (compose service name).
TUNNELLED_VNC_HOST = "vnc-server"
TUNNELLED_VNC_PORT = 5900
#: Upload folder on the SSH host: absolute, writable, and present in the image.
DEST_DIR = "/tmp"
#: Budget for the tunnelled session to connect and go Active.
CONNECT_TIMEOUT = 90.0
#: Budget for a small upload to finish and its summary toast to appear.
UPLOAD_TIMEOUT = 60.0

#: How the route line names the carrier: the jump host, not "SSH tunnel" (#9160).
ROUTE_CARRIER = "SFTP via jump host"

FILES_BTN = "remote-desktop-files-btn"
FILES_ROUTE = "remote-desktop-files-route"
FILES_UPLOAD = "remote-desktop-files-upload"
UPLOAD_TOAST = "remote-desktop-upload-toast"
SURFACE = "remote-desktop-tab"
DROP_OVERLAY = "remote-desktop-drop-overlay"
FILES_BROWSE = "remote-desktop-files-browse"
BROWSE_ROUTE = "remote-desktop-browse-route"
#: Budget for a small download to land on the local disk.
DOWNLOAD_TIMEOUT = 60.0


@pytest.mark.usefixtures("vnc_fixtures", "ssh_password_fixtures")
class TestVncFileTransferOverSshTunnel(
    JumpHostUi,
    OsDropUi,
    RemoteDesktopUi,
    PasswordPromptUi,
    SettingsUi,
    FilesUi,
    SidebarUi,
    TabsUi,
    ConnectionsUi,
    SystemTest,
):
    """VNC-FT-UI-01/02: upload to the SSH host (keep-both), browse and download back."""

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    def _create_tunnelled_vnc(self, name: str) -> None:
        """Fill the VNC editor with a jump host + File Transfer and connect."""
        self.open_new_connection_editor()
        self.driver.type("connection-editor-name-input", name)
        self.select_connection_type("vnc")
        self.wait(lambda: self.driver.exists("field-host"), what="the VNC connection fields")
        self.driver.type("field-host", TUNNELLED_VNC_HOST)
        self.driver.type("field-port", str(TUNNELLED_VNC_PORT))
        # #9101: the route is the shared Jump host section.
        self.fill_jump_host(
            host=SSH_HOST, port=SSH_PASSWORD_PORT, username=SSH_USERNAME, password=SSH_PASSWORD
        )
        self.driver.click("field-fileTransfer")
        self.wait(
            lambda: self.driver.exists("field-fileTransferDir"),
            what="the File Transfer default-folder field",
        )
        self.driver.type("field-fileTransferDir", DEST_DIR)
        self._click_editor_save(True)

    def _open_session(self) -> None:
        self.enable_experimental_features()
        self.close_all_tabs()
        name = unique_name("vnc-ft")
        self._create_tunnelled_vnc(name)
        self.handle_password_prompt(VNC_PASSWORD)
        self.accept_host_key_prompt()
        self.wait(
            lambda: self.remote_desktop_phase() == "active",
            timeout=CONNECT_TIMEOUT,
            what="the tunnelled VNC session to become active",
        )

    def _route_text(self) -> str:
        if not self.driver.exists(FILES_ROUTE):
            if self.driver.get_attribute(FILES_BTN, "aria-pressed") != "true":
                self.driver.click(FILES_BTN)
            return ""
        return self.driver.get_text(FILES_ROUTE)

    def _upload(self, local: Path) -> str:
        """Upload ``local`` with Upload files… and return the summary toast text."""
        self.driver.stub_native_dialog("open", local)
        self.driver.click(FILES_UPLOAD)
        return self.wait(
            lambda: (
                self.driver.exists(UPLOAD_TOAST)
                and "Uploaded" in (text := self.driver.get_text(UPLOAD_TOAST))
                and text
            ),
            timeout=UPLOAD_TIMEOUT,
            what="the upload summary toast",
        )

    def test_upload_lands_on_the_ssh_host_and_keeps_both(self, tmp_path: Path):
        self._open_session()
        self.wait(lambda: self.driver.exists(FILES_BTN), what="the toolbar Files button")
        route = self.wait(
            lambda: f"on {SSH_HOST}" in (text := self._route_text()) and text,
            timeout=CONNECT_TIMEOUT,
            what="the Files popover route line",
        )
        assert DEST_DIR in route and ROUTE_CARRIER in route, route

        stem = f"vnc-ft-{uuid.uuid4().hex[:8]}"
        local = tmp_path / f"{stem}.txt"
        local.write_text("first upload\n", encoding="utf-8")
        toast = self._upload(local)
        assert f"Uploaded 1 file to {DEST_DIR} on {SSH_HOST}" in toast, toast

        ssh = ContainerControl(SSH_PASSWORD_SERVICE)
        assert ssh.exec("cat", f"{DEST_DIR}/{stem}.txt") == "first upload\n"

        # Same name again: keep both, never overwrite.
        local.write_text("second upload\n", encoding="utf-8")
        self.driver.click("remote-desktop-files-close")
        self.wait(lambda: not self.driver.exists(UPLOAD_TOAST), what="the first toast to clear")
        self.wait(lambda: f"on {SSH_HOST}" in self._route_text(), what="the popover to reopen")
        self._upload(local)
        assert ssh.exec("cat", f"{DEST_DIR}/{stem}.txt") == "first upload\n"
        assert ssh.exec("cat", f"{DEST_DIR}/{stem} (1).txt") == "second upload\n"
        ssh.exec("rm", "-f", f"{DEST_DIR}/{stem}.txt", f"{DEST_DIR}/{stem} (1).txt")

    def test_browse_remote_files_downloads_from_the_ssh_host(self, tmp_path: Path):
        """VNC-FT-UI-02 (#4193): Browse remote files → File Browser → Download."""
        ssh = ContainerControl(SSH_PASSWORD_SERVICE)
        name = f"vnc-ft-dl-{uuid.uuid4().hex[:8]}.txt"
        ssh.exec("sh", "-c", f"printf 'from the desktop host\\n' > {DEST_DIR}/{name}")
        try:
            self._open_session()
            self.wait(lambda: self.driver.exists(FILES_BTN), what="the toolbar Files button")
            self.wait(
                lambda: f"on {SSH_HOST}" in self._route_text(),
                timeout=CONNECT_TIMEOUT,
                what="the Files popover route line",
            )
            self.driver.click(FILES_BROWSE)

            # The File Browser opens on the side channel, at the upload folder.
            route = self.wait(
                lambda: self.driver.exists(BROWSE_ROUTE) and self.driver.get_text(BROWSE_ROUTE),
                what="the File Browser's route line",
            )
            assert SSH_HOST in route and ROUTE_CARRIER in route, route
            self.wait_for_file_row(name)

            target = tmp_path / name
            self.open_file_menu(name)
            # One file asks for a folder, as several do (#9407).
            self.driver.stub_native_dialog("open", tmp_path)
            self.driver.click("context-file-download")
            text = self.wait(
                lambda: target.exists() and target.read_text(encoding="utf-8"),
                timeout=DOWNLOAD_TIMEOUT,
                what=f"the download to land at {target}",
            )
            assert text == "from the desktop host\n", text
        finally:
            ssh.exec("rm", "-f", f"{DEST_DIR}/{name}")

    def test_os_drop_uploads_files_and_a_folder_and_keeps_both(self, tmp_path: Path):
        """MT-RD-10: dragging two files and a folder over the tunnelled VNC screen
        shows the overlay naming the upload folder and the SSH host; dropping
        uploads them (the folder with its tree) and toasts; dropping one file
        again keeps both (``name (1).ext``)."""
        self._open_session()
        self.wait(lambda: self.driver.exists(FILES_BTN), what="the toolbar Files button")
        self.wait(
            lambda: f"on {SSH_HOST}" in self._route_text(),
            timeout=CONNECT_TIMEOUT,
            what="the file-transfer route to be ready",
        )
        self.driver.click("remote-desktop-files-close")
        stem = f"vnc-drop-{uuid.uuid4().hex[:8]}"
        first, second = tmp_path / f"{stem}-a.txt", tmp_path / f"{stem}-b.txt"
        first.write_text("first\n", encoding="utf-8")
        second.write_text("second\n", encoding="utf-8")
        tree = tmp_path / f"{stem}-dir"
        tree.mkdir()
        (tree / "inner.txt").write_text("inner\n", encoding="utf-8")
        dropped = [first, second, tree]
        ssh = ContainerControl(SSH_PASSWORD_SERVICE)
        try:
            self.os_drag_enter(SURFACE, dropped, fy=0.6)
            text = self.wait(
                lambda: self.driver.exists(DROP_OVERLAY) and self.driver.get_text(DROP_OVERLAY),
                what="the drop overlay",
            )
            assert DEST_DIR in text and SSH_HOST in text, text
            self.os_drop(SURFACE, dropped, fy=0.6)
            self.wait(lambda: not self.driver.exists(DROP_OVERLAY), what="the overlay to go")
            self.wait(
                lambda: self.driver.exists(UPLOAD_TOAST)
                and "Uploaded" in self.driver.get_text(UPLOAD_TOAST),
                timeout=UPLOAD_TIMEOUT,
                what="the upload summary toast",
            )
            remote = {
                f"{DEST_DIR}/{first.name}": "first\n",
                f"{DEST_DIR}/{second.name}": "second\n",
                f"{DEST_DIR}/{tree.name}/inner.txt": "inner\n",
            }
            for path, body in remote.items():
                self.wait(
                    lambda p=path, b=body: ssh.exec("sh", "-c", f"cat '{p}' 2>/dev/null || true")
                    == b,
                    timeout=UPLOAD_TIMEOUT,
                    what=f"{path} on the SSH host",
                )

            first.write_text("again\n", encoding="utf-8")
            self.os_drop(SURFACE, [first], fy=0.6)
            copy = f"{DEST_DIR}/{stem}-a (1).txt"
            self.wait(
                lambda: ssh.exec("sh", "-c", f"cat '{copy}' 2>/dev/null || true") == "again\n",
                timeout=UPLOAD_TIMEOUT,
                what="the second drop kept as name (1).ext",
            )
            assert ssh.exec("cat", f"{DEST_DIR}/{first.name}") == "first\n"
        finally:
            ssh.exec("sh", "-c", f"rm -rf {DEST_DIR}/{stem}*")


#: Master password of the credential store the linked-route suite saves into:
#: a saved SSH password needs an unlocked store.
LINKED_MASTER_PASSWORD = "harness-master-pw-4194"
#: A host that is not the VNC host, for the picker's mismatch warning. Never
#: connected (``.invalid`` never resolves).
OTHER_HOST = "other-host.invalid"
VIA_PICKER = "field-fileTransferVia"
VIA_WARNING = "field-fileTransferViaHostWarning"
FILES_RETRY = "remote-desktop-files-retry"
TOAST_REGION = "toast-region"
#: How long "nothing is asked at start" is watched for after the session is up.
QUIET_START_SECONDS = 5.0


@pytest.mark.usefixtures("vnc_fixtures", "ssh_password_fixtures")
class TestVncLinkedSshFileRoute(
    OsDropUi,
    RemoteDesktopUi,
    PasswordPromptUi,
    CredentialStoreUi,
    SettingsUi,
    SidebarUi,
    TabsUi,
    ConnectionsUi,
    SystemTest,
):
    """A direct VNC connection's linked SSH file route (#4194, #4265).

    Retires the guided MT-RD-11 and MT-RD-12. The VNC session goes straight to
    the ``vnc-server`` fixture; files go over a saved SSH connection to the
    ``ssh-password`` fixture, which the route treats as the same host because
    both publish on ``127.0.0.1``.
    """

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    # -- setup ---------------------------------------------------------------
    def _prepare(self) -> None:
        self.enable_experimental_features()
        self.close_all_tabs()
        # A saved SSH password (MT-RD-11) and the prompt's Save box (MT-RD-12)
        # both need an unlocked store.
        self.setup_master_password_store(LINKED_MASTER_PASSWORD)
        self.switch_to_connections_sidebar()

    def _save_ssh(self, name: str, *, host: str, port: int, password: str | None) -> str:
        """Save an SSH connection (never connected) and return its settled id."""
        self.create_ssh_connection(
            name,
            host=host,
            port=port,
            username=SSH_USERNAME,
            auth_method="password",
            password=password,
            save_password=password is not None,
        )
        conn = self.require_stable_connection(name)
        self.switch_to_connections_sidebar()
        return str(conn["id"])

    def _fill_direct_vnc(self, name: str) -> None:
        """Fill a direct VNC connection with File transfer on, without saving."""
        self.open_new_connection_editor()
        self.driver.type("connection-editor-name-input", name)
        self.select_connection_type("vnc")
        self.wait(lambda: self.driver.exists("field-host"), what="the VNC connection fields")
        self.driver.type("field-host", VNC_HOST)
        self.driver.type("field-port", str(VNC_PORT))
        self.driver.click("field-fileTransfer")
        self.wait(
            lambda: self.driver.exists("field-fileTransferDir"),
            what="the File Transfer default-folder field",
        )
        self.driver.type("field-fileTransferDir", DEST_DIR)
        self.wait(lambda: self.driver.exists(VIA_PICKER), what="the 'File transfer via' picker")

    def _pick_via(self, connection_id: str) -> None:
        self._select_when_available(
            VIA_PICKER, connection_id, what=f"the linked SSH connection {connection_id!r}"
        )
        self.wait(
            lambda: self.driver.get_attribute(VIA_PICKER, "data-value") == connection_id,
            what=f"the picker to hold {connection_id!r}",
        )

    def _until_active(self) -> None:
        """Answer the VNC password prompt if one comes, then wait for the session.

        The first connect asks; a later one may not, because the prompt's Save
        box (on by default) stored the VNC password once the connect succeeded.
        A failed connect fails at once with the overlay's error (#6566).
        """
        def settled(done: bool) -> bool:
            # A failed connect fails here at once, with its overlay text (#6566).
            if not done:
                self.raise_if_remote_desktop_failed()
            return done

        self.wait(
            lambda: settled(
                self.password_prompt_open() or self.remote_desktop_phase() == "active"
            ),
            timeout=CONNECT_TIMEOUT,
            what="the VNC password prompt or the session",
        )
        if self.password_prompt_open():
            self.handle_password_prompt(VNC_PASSWORD)
        self.wait(
            lambda: settled(self.remote_desktop_phase() == "active"),
            timeout=CONNECT_TIMEOUT,
            what="the direct VNC session to become active",
        )

    def _files_state(self) -> str:
        """The toolbar Files button's state: active / warning / disabled."""
        return self.driver.get_attribute(FILES_BTN, "data-state") or ""

    def _ready_route(self) -> str:
        """Open the Files popover and wait for a ready route line; return its text.

        The linked SSH connect is attended: a host key the instance does not
        trust yet is put to the user, so it is accepted here when it comes.
        """

        def ready() -> str | bool:
            if self._host_key_prompt_open():
                self.driver.click("ssh-hostkey-accept-remember")
                return False
            if not self.driver.exists(FILES_ROUTE):
                if self.driver.get_attribute(FILES_BTN, "aria-pressed") != "true":
                    self.driver.click(FILES_BTN)
                return False
            text = self.driver.get_text(FILES_ROUTE)
            return f"on {SSH_HOST}" in text and text

        return self.wait(ready, timeout=CONNECT_TIMEOUT, what="a ready linked file route")

    def _drop_and_read_back(self, tmp_path: Path, stem: str) -> None:
        """Drop one local file on the screen; assert it lands on the SSH host."""
        if self.driver.exists("remote-desktop-files-close"):
            self.driver.click("remote-desktop-files-close")
        local = tmp_path / f"{stem}.txt"
        local.write_text(f"{stem}\n", encoding="utf-8")
        ssh = ContainerControl(SSH_PASSWORD_SERVICE)
        remote = f"{DEST_DIR}/{local.name}"
        try:
            self.os_drop(SURFACE, [local], fy=0.6)
            toast = self.wait(
                lambda: (
                    self.driver.exists(UPLOAD_TOAST)
                    and "Uploaded" in (text := self.driver.get_text(UPLOAD_TOAST))
                    and text
                ),
                timeout=UPLOAD_TIMEOUT,
                what="the upload summary toast",
            )
            assert f"Uploaded 1 file to {DEST_DIR} on {SSH_HOST}" in toast, toast
            self.wait(
                lambda: ssh.exec("sh", "-c", f"cat '{remote}' 2>/dev/null || true")
                == f"{stem}\n",
                timeout=UPLOAD_TIMEOUT,
                what=f"{remote} on the SSH host",
            )
        finally:
            ssh.exec("rm", "-f", remote)

    # -- MT-RD-11 --------------------------------------------------------------
    def test_linked_ssh_route_preselects_warns_uploads_and_drops_on_delete(
        self, tmp_path: Path
    ):
        """MT-RD-11: a direct VNC connection uploads over a linked SSH connection.

        The picker preselects the saved SSH connection on the VNC host; picking
        another host's connection warns naming both hosts; the matching one
        uploads a dropped file to the SSH host; once the linked connection is
        deleted, a reconnect has no file route and nothing crashes.
        """
        self._prepare()
        other = unique_name("rd11-other")
        other_id = self._save_ssh(other, host=OTHER_HOST, port=22, password=None)
        linked = unique_name("rd11-linked")
        linked_id = self._save_ssh(
            linked, host=SSH_HOST, port=SSH_PASSWORD_PORT, password=SSH_PASSWORD
        )

        vnc = unique_name("rd11-vnc")
        self._fill_direct_vnc(vnc)
        self.wait(
            lambda: self.driver.get_attribute(VIA_PICKER, "data-value") == linked_id,
            what="the picker to preselect the SSH connection on the VNC host",
        )
        assert not self.driver.exists(VIA_WARNING), "a matching link must not warn"

        self._pick_via(other_id)
        warning = self.wait(
            lambda: self.driver.exists(VIA_WARNING) and self.driver.get_text(VIA_WARNING),
            what="the other-host warning",
        )
        assert OTHER_HOST in warning and VNC_HOST in warning, warning

        self._pick_via(linked_id)
        self.wait(lambda: not self.driver.exists(VIA_WARNING), what="the warning to clear")
        self._click_editor_save(True)
        self._until_active()

        route = self._ready_route()
        assert DEST_DIR in route, route
        assert f"linked SSH connection {linked}" in route, route
        assert "is not the desktop host" not in route, route
        self._drop_and_read_back(tmp_path, f"rd11-{uuid.uuid4().hex[:8]}")

        # Delete the linked connection; a reconnect then has no file route.
        self.close_all_tabs()
        self.connection_context_action(linked, self.CTX_DELETE)
        self.wait(lambda: self.find_connection(linked) is None, what="the SSH connection to go")
        self.connect_connection(vnc)
        self._until_active()
        self.wait(
            lambda: self._files_state() == "disabled",
            timeout=CONNECT_TIMEOUT,
            what="the Files button to report no file route",
        )
        # The unavailable button is off with a reason: described by it, and
        # the tooltip its hover or focus opens shows it (#7524, #7622, #9023).
        assert self.driver.get_attribute(FILES_BTN, "aria-disabled") == "true"
        assert self.driver.get_attribute(FILES_BTN, "aria-describedby")
        reason = self.driver.get_text(f"{FILES_BTN}-reason")
        assert "link a saved SSH connection" in reason, reason
        assert self.remote_desktop_phase() == "active", "the session survived the lost route"
        self.close_all_tabs()

    # -- MT-RD-12 --------------------------------------------------------------
    def test_linked_ssh_without_saved_password_asks_only_on_action(self, tmp_path: Path):
        """MT-RD-12: a linked SSH connection with no saved password.

        Nothing is asked when the session starts (the Files button shows a
        warning dot). Opening Files asks; a cancel keeps the reason with no
        error toast. Retry asks again; with Save on, the route becomes ready and
        names the host, a dropped file uploads without another prompt, and the
        password is saved: a later session opens the route without asking.
        """
        self._prepare()
        linked = unique_name("rd12-linked")
        linked_id = self._save_ssh(linked, host=SSH_HOST, port=SSH_PASSWORD_PORT, password=None)
        vnc = unique_name("rd12-vnc")
        self._fill_direct_vnc(vnc)
        self._pick_via(linked_id)
        self._click_editor_save(True)
        self._until_active()

        # Nothing is asked at start; the button carries the warning dot.
        self.wait(
            lambda: self._files_state() == "warning",
            timeout=CONNECT_TIMEOUT,
            what="the Files button's warning dot",
        )
        assert self.driver.exists("remote-desktop-files-warning")
        deadline = time.monotonic() + QUIET_START_SECONDS
        while time.monotonic() < deadline:
            assert not self.password_prompt_open(), "the linked password was asked at start"
            time.sleep(0.25)

        # Opening Files asks; a cancel keeps the reason and raises no error toast.
        self.driver.click(FILES_BTN)
        self.wait(self.password_prompt_open, what="the linked SSH password prompt")
        who = self.driver.get_text("password-prompt-connection")
        assert linked in who, who
        self.cancel_password_prompt()
        self.wait(lambda: not self.password_prompt_open(), what="the prompt to close")
        self.wait(lambda: self.driver.exists(FILES_RETRY), what="the route's reason and Retry")
        reason = self.driver.get_text(FILES_ROUTE)
        assert reason.strip(), "the cancel left no reason"
        toasts = self.driver.get_text(TOAST_REGION) if self.driver.exists(TOAST_REGION) else ""
        for word in ("error", "failed", "could not"):
            assert word not in toasts.lower(), f"the cancel raised an error toast: {toasts!r}"

        # Retry asks again; enter the password with Save on.
        self.driver.click(FILES_RETRY)
        self.wait(self.password_prompt_open, what="the prompt after Retry")
        self.driver.type("password-prompt-input", SSH_PASSWORD)
        box = "password-prompt-save-checkbox"
        self.wait(lambda: self.driver.exists(box), what="the Save password box")
        if self.driver.get_attribute(box, "aria-checked") != "true":
            self.driver.click(box)
        self.driver.click("password-prompt-connect")
        route = self._ready_route()
        assert f"linked SSH connection {linked}" in route, route

        # The drop uploads without another prompt.
        self._drop_and_read_back(tmp_path, f"rd12-{uuid.uuid4().hex[:8]}")
        assert not self.password_prompt_open(), "the upload asked again"

        # The password is now saved: a new session's route is ready unasked.
        self.close_all_tabs()
        self.connect_connection(vnc)
        self._until_active()
        self.wait(
            lambda: self._files_state() == "active",
            timeout=CONNECT_TIMEOUT,
            what="the saved password to open the route on its own",
        )
        assert not self.password_prompt_open(), "the saved password was asked for again"
        self.close_all_tabs()
