"""The dual-pane transfer view against a live SSH host (#3558, #4007).

``TransferView.test.tsx`` covers the view with every IPC mocked. This drives the
real app against the Docker ``ssh-password`` fixture (on macOS and Windows, the
native sshd fixture, #5421, #5449) and checks the bytes, not just the listing:

- **upload via the arrow** — a local file selected in the left pane and copied
  with the → button lands on the host, byte for byte;
- **pane-to-pane drag of a nested folder** — a remote folder dragged onto the
  local pane is recreated locally with its whole tree;
- **cancel a large transfer** — a 2 GiB upload cancelled from its row settles on
  ``cancelled`` and never reaches the host at full size;
- **close the SSH tab, then re-pick a remote** — the view outlives its session,
  asks for a remote, and browses the one picked from the header;
- **pick a saved connection from the picker** (#9744, #9746) — typing part of a
  saved connection's name narrows the picker to it in the **Saved** group;
  picking it connects it and the pane pairs with the new session. A plain-FTP
  saved connection shows the insecure-FTP warning first: Cancel leaves the
  pairing as it was, and "Connect anyway" lets go of it and waits for the
  FTP connection.

The view is opened the way a user does: the SFTP browser's "Open dual-pane
transfer view" button. The local pane is pointed at a fresh temp dir (removed
afterwards) through its path field, so nothing lands in ``$HOME``; every remote
path is a unique name in the test user's home, removed afterwards.
"""

from __future__ import annotations

import shutil
import socket
import tempfile
from pathlib import Path

import pytest

from termihub_harness import (
    BridgeError,
    ConnectionsUi,
    ComposeFixtureFailed,
    ContainerRuntimeUnavailable,
    FilesUi,
    PasswordPromptUi,
    ProjectionHarness,
    SftpUi,
    SidebarUi,
    SSH_HOST,
    SSH_PASSWORD_PORT,
    SSH_USERNAME,
    SshUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    TransferPaneUi,
    ssh_server_control,
    transfer_pane_row_testid,
    unique_name,
)
from termihub_harness.native_ssh import NativeSshExecError

pytestmark = pytest.mark.integration

#: The upload the cancel test starts: big enough that a localhost SFTP upload is
#: still running when the cancel lands (a sparse local file, so it costs no disk).
LARGE_BYTES = 2 * 1024 * 1024 * 1024

OPEN_TRANSFER_VIEW = "file-browser-open-transfer-view"
VIEW = "transfer-view"
NO_REMOTE = "transfer-view-no-remote"
WAITING_REMOTE = "transfer-view-waiting-remote"
REMOTE_PICKER = "transfer-view-remote-picker"
COPY_TO_REMOTE = "transfer-view-copy-to-remote"
CANCEL = "transfer-cancel"
#: A cancel that discards 100 MB or more asks first (#9742).
CANCEL_CONFIRM = "transfer-cancel-dialog-confirm"
INSECURE_FTP_WARNING = "insecure-ftp-warning"
WARNING_CANCEL = "confirm-dialog-cancel"
WARNING_CONFIRM = "confirm-dialog-confirm"


def picker_tab_option(tab_id: str) -> str:
    """The remote picker's option value for an open tab (``TransferRemotePicker``)."""
    return f"tab:{tab_id}"


def picker_saved_option(connection_id: str) -> str:
    """The remote picker's option value for a saved connection (#9744)."""
    return f"saved:{connection_id}"


def closed_local_port() -> int:
    """A localhost TCP port nothing listens on: a connect to it is refused."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.mark.usefixtures("ssh_password_fixtures")
@pytest.mark.native_sshd
class TestTransferViewLive(
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SshUi,
    SftpUi,
    FilesUi,
    TransferPaneUi,
    ProjectionHarness,
    SystemTest,
):
    _transfers_sub_id: str | None = None

    @pytest.fixture(autouse=True)
    def _workspace(self):
        """A fresh local dir for the left pane; tabs + remote paths cleaned after."""
        self._host = ssh_server_control()
        if not self._host.available:
            pytest.skip("no container runtime to check the host side of a transfer")
        #: The test user's home on the host, where the SSH session and the SFTP
        #: browser start: ``/home/testuser`` in the container, the fixture
        #: user's home on the native sshd.
        self._home = self._host.home()
        self._local = Path(tempfile.mkdtemp(prefix="e2e_tv_"))
        self._remote_paths: list[str] = []
        try:
            yield
        finally:
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            shutil.rmtree(self._local, ignore_errors=True)
            for path in self._remote_paths:
                try:
                    self._host.remove_path(path)
                except (
                    ContainerRuntimeUnavailable,
                    ComposeFixtureFailed,
                    NativeSshExecError,
                ):
                    pass

    # -- helpers -----------------------------------------------------------------
    def _remote(self, name: str) -> str:
        """``name`` in the remote home, registered for cleanup."""
        path = f"{self._home}/{name}"
        self._remote_paths.append(path)
        return path

    def _connect(self) -> str:
        """Connect a password SSH session; return its terminal tab id."""
        before = set(self.tab_ids())
        self.connect_ssh_password(unique_name("tv-conn"))
        return self.wait(
            lambda: next((t for t in self.tab_ids() if t not in before), None),
            what="the new SSH tab",
        )

    def _view_tab_id(self) -> str:
        return self.wait(
            lambda: next(
                (
                    t["id"]
                    for t in self._all_tabs()
                    if t.get("contentType") == "transfer-view"
                ),
                None,
            ),
            what="the transfer-view tab",
        )

    def _open_view(self) -> str:
        """Connect, open the view from the SFTP browser, point the local pane.

        Returns the SSH terminal tab id. The remote pane starts in the folder the
        browser shows (the home dir the terminal logs into).
        """
        ssh_tab = self._connect()
        self.connect_sftp_browser()
        self.wait_for_path_contains(self._home)
        self.invoke_file_browser_action(OPEN_TRANSFER_VIEW)  # a "…" menu entry (#5520)
        self.wait(lambda: self.driver.exists(VIEW), what="the transfer view")
        self.wait(
            lambda: self._pane_path("remote") == self._home,
            what="the remote pane to list the home dir",
        )
        self._point_local_pane()
        return ssh_tab

    def _pane_path(self, side: str) -> str:
        """The path a pane shows: its breadcrumb bar's ``data-path`` (#5541, #9874)."""
        bar = f"transfer-pane-{side}-current-path"
        if not self.driver.exists(bar):
            return ""
        return self.driver.get_attribute(bar, "data-path") or ""

    def _point_local_pane(self) -> None:
        # Forward slashes: the local listing accepts them on Windows too (#2683).
        target = str(self._local).replace("\\", "/")

        # The bar is breadcrumbs until clicked: the current folder's crumb opens
        # the path editor (#5540, #5541), as does the empty space after the
        # segments. That space is 0px wide once the crumbs fill the bar (#7036),
        # which a Windows pane's "This PC" drive menu (#7185) makes the usual
        # case, so the leaf crumb comes first.
        #
        # The local pane lists its start folder on its own, after the view opens
        # (it shows no path until then), so wait for that folder's crumb rather
        # than read the bar once: a read before the listing found no crumb and
        # fell back to the 0px space (2026-12-13 Windows nightly).
        def leaf_crumb() -> str | None:
            raw = self._pane_path("local")
            if not raw:
                return None
            shown = raw.replace("\\", "/").rstrip("/")
            leaf = f"transfer-pane-local-crumb-{shown.rsplit('/', 1)[-1] or '/'}"
            return leaf if self.driver.exists(leaf) else None

        self.driver.click(
            self.wait(leaf_crumb, what="the local pane's current-folder crumb")
        )
        field = "transfer-pane-local-path-input"
        self.wait(
            lambda: self.driver.exists(field), what="the local pane's path editor"
        )
        self.driver.type(field, target)
        self.driver.press_key("Enter", field)
        self.wait(
            lambda: self._local.name in self._pane_path("local"),
            what="the local pane to enter the temp dir",
        )

    def _transfer_to(self, remote_path: str) -> dict | None:
        """The queue entry whose remote path is ``remote_path``, if registered.

        Read from the authoritative ``transfers`` projection region (#2229), not
        the DOM: the global Transfer Queue panel keeps earlier tests' rows, so a
        bare ``transfer-row-status`` read could hit another transfer's row.
        """
        if self._transfers_sub_id is None:
            self._transfers_sub_id = self.projection_subscribe("transfers")[
                "subscriptionId"
            ]
        cache = self.driver.projection_state(self._transfers_sub_id).get("cache") or {}
        queue = (cache.get("view") or {}).get("queue") or {}
        return next((e for e in queue.values() if e.get("path") == remote_path), None)

    def _paired_remote(self, view: str) -> str | None:
        """The tab the view's remote pane is paired with, from its tab meta."""
        try:
            content = self.driver.get_state("tabContent") or {}
        except BridgeError:
            return None
        meta = (content.get(view) or {}).get("transferViewMeta") or {}
        return meta.get("remoteTabId")

    def _picker_shows(self, query: str) -> list[str]:
        """Type ``query`` into the remote picker; return the options it then lists."""
        self.driver.type(REMOTE_PICKER, query)
        return self.wait(
            lambda: self.driver.select_options(REMOTE_PICKER) or None,
            what=f"the remote picker to list matches for {query!r}",
        )

    # -- tests -------------------------------------------------------------------
    def test_arrow_uploads_the_selected_local_file(self):
        name = f"{unique_name('tv-up')}.txt"
        content = "uploaded through the transfer view\n"
        (self._local / name).write_bytes(content.encode())
        remote_path = self._remote(name)

        self._open_view()
        self.wait_for_transfer_pane_row("local", name)
        self.driver.click(transfer_pane_row_testid("local", name))
        self.wait(
            # Off with a reason is aria-disabled, not disabled (#9023).
            lambda: self.driver.get_attribute(COPY_TO_REMOTE, "aria-disabled") is None,
            what="the → button to enable for the selection",
        )
        self.driver.click(COPY_TO_REMOTE)

        self.wait(
            lambda: (
                self._host.path_exists(remote_path)
                and self._host.read_file(remote_path) == content
            ),
            what="the file to land on the host byte for byte",
        )
        self.wait_for_transfer_pane_row("remote", name)

    def test_dragging_a_remote_folder_onto_the_local_pane_copies_its_tree(self):
        name = unique_name("tv-dir")
        remote_dir = self._remote(name)
        self._host.write_file(f"{remote_dir}/top.txt", "top\n", user=SSH_USERNAME)
        self._host.write_file(
            f"{remote_dir}/sub/nested.txt", "nested\n", user=SSH_USERNAME
        )

        self._open_view()
        self.wait_for_transfer_pane_row("remote", name)
        self.driver.drag_to(
            transfer_pane_row_testid("remote", name), "transfer-pane-local"
        )

        top = self._local / name / "top.txt"
        nested = self._local / name / "sub" / "nested.txt"
        self.wait(
            lambda: (
                top.is_file()
                and nested.is_file()
                and top.read_bytes() == b"top\n"
                and nested.read_bytes() == b"nested\n"
            ),
            what="the dragged folder's tree to land locally",
        )
        self.wait_for_transfer_pane_row("local", name)

    def test_cancelling_a_large_upload_stops_it_short_of_the_host(self):
        name = f"{unique_name('tv-big')}.bin"
        with open(self._local / name, "wb") as f:
            f.truncate(LARGE_BYTES)  # sparse: no disk cost locally
        remote_path = self._remote(name)

        self._open_view()
        self.wait_for_transfer_pane_row("local", name)
        self.driver.click(transfer_pane_row_testid("local", name))
        self.driver.click(COPY_TO_REMOTE)

        # Earlier rows are settled (no Cancel), so the only Cancel is this upload's.
        self.wait(
            lambda: (
                (self._transfer_to(remote_path) or {}).get("state")
                in ("queued", "active")
                and self.driver.exists(CANCEL)
            ),
            what="the running upload's Cancel",
        )
        self.driver.click(CANCEL)
        # Once 100 MB or more is copied, the row's Cancel asks first (#9742).
        self.wait(
            lambda: (
                self.driver.exists(CANCEL_CONFIRM)
                or (self._transfer_to(remote_path) or {}).get("state")
                not in ("queued", "active")
            ),
            what="the cancel to ask or to land",
        )
        if self.driver.exists(CANCEL_CONFIRM):
            self.driver.click(CANCEL_CONFIRM)
        entry = self.wait(
            lambda: (
                lambda e: (
                    e if e and e.get("state") not in ("queued", "active") else None
                )
            )(self._transfer_to(remote_path)),
            what="the upload to settle",
        )
        assert entry["state"] == "cancelled", (
            f"the upload settled as {entry['state']!r}"
        )
        # Settled, not finished: the host never holds the whole file.
        size = self._host.file_size(remote_path)
        assert size is None or size < LARGE_BYTES, (
            f"the cancelled upload completed ({size} B)"
        )

    def test_closing_the_ssh_tab_then_picking_another_remote(self):
        name = f"{unique_name('tv-repick')}.txt"
        self._host.write_file(self._remote(name), "pick me\n", user=SSH_USERNAME)

        first = self._open_view()
        view = self._view_tab_id()

        # The view outlives the session it was opened for and asks for a remote.
        self.close_tab(first)
        self.wait(lambda: first not in self.tab_ids(), what="the SSH tab to close")
        self.switch_to_tab(view)
        self.wait(
            lambda: self.driver.exists(NO_REMOTE), what="the view to ask for a remote"
        )

        # A new session becomes selectable; picking it browses its home.
        second = self._connect()
        self.switch_to_tab(view)
        self.wait(lambda: self.driver.exists(VIEW), what="the transfer view")
        self.driver.select(REMOTE_PICKER, picker_tab_option(second))
        self.wait(
            lambda: not self.driver.exists(NO_REMOTE),
            what="the picked remote to attach",
        )
        self.wait_for_transfer_pane_row("remote", name)

    def test_picking_a_saved_connection_connects_and_pairs_it(self):
        name = f"{unique_name('tv-pick')}.txt"
        self._host.write_file(self._remote(name), "picked\n", user=SSH_USERNAME)
        # Saved, not open: the picker lists both in its Saved group. The FTP
        # one points at a closed port, so its connect never pairs.
        saved_ssh = unique_name("tv-saved")
        self.create_ssh_connection(
            saved_ssh, host=SSH_HOST, port=SSH_PASSWORD_PORT, username=SSH_USERNAME
        )
        ssh_id = self.require_stable_connection(saved_ssh)["id"]
        saved_ftp = unique_name("tv-ftp")
        self.create_ftp_connection(
            saved_ftp, host="127.0.0.1", port=closed_local_port(), anonymous=True
        )
        ftp_id = self.require_stable_connection(saved_ftp)["id"]

        first = self._open_view()
        view = self._view_tab_id()
        self.wait(
            lambda: self._paired_remote(view) == first,
            what="the view to pair the SSH tab",
        )

        # Typing part of the saved name narrows the picker to it, in Saved.
        shown = self._picker_shows("tv-saved")
        assert picker_saved_option(ssh_id) in shown, (
            f"the saved SSH connection is missing: {shown}"
        )
        assert picker_tab_option(first) not in shown, (
            f"the open tab should not match: {shown}"
        )
        assert picker_saved_option(ftp_id) not in shown, (
            f"the FTP one should not match: {shown}"
        )

        # Picking it connects it (the sidebar's password prompt), then pairs.
        before = set(self.tab_ids())
        self.wait(
            lambda: self._try_select(REMOTE_PICKER, picker_saved_option(ssh_id)),
            what="the saved SSH connection to pick",
        )
        self.handle_password_prompt()
        second = self.wait(
            lambda: next((t for t in self.tab_ids() if t not in before), None),
            what="the picked connection's SSH tab",
        )
        self.switch_to_tab(view)
        self.wait(lambda: self.driver.exists(VIEW), what="the transfer view")
        self.wait(
            lambda: self._paired_remote(view) == second,
            what="the view to pair the new session",
        )
        self.wait(
            lambda: self.driver.get_value(REMOTE_PICKER) == saved_ssh,
            what="the picker to name the new session",
        )
        self.wait_for_transfer_pane_row("remote", name)

        # A plain-FTP pick asks first; Cancel leaves the pairing as it was.
        tabs = set(self.tab_ids())
        self._picker_shows("tv-ftp")
        self.wait(
            lambda: self._try_select(REMOTE_PICKER, picker_saved_option(ftp_id)),
            what="the saved FTP connection to pick",
        )
        self.wait(
            lambda: self.driver.exists(INSECURE_FTP_WARNING),
            what="the insecure-FTP warning",
        )
        assert set(self.tab_ids()) == tabs, (
            "the FTP connection opened before the warning"
        )
        self.driver.click(WARNING_CANCEL)
        self.wait(
            lambda: not self.driver.exists(INSECURE_FTP_WARNING),
            what="the warning to close",
        )
        assert set(self.tab_ids()) == tabs, "Cancel still opened the FTP connection"
        assert self._paired_remote(view) == second, "Cancel changed the pairing"
        assert self.driver.get_value(REMOTE_PICKER) == saved_ssh
        assert self.transfer_pane_row_exists("remote", name)

        # "Connect anyway" lets go of the paired session and waits for the FTP
        # connection, which never comes up (its port is closed).
        self.wait(
            lambda: self._try_select(REMOTE_PICKER, picker_saved_option(ftp_id)),
            what="the saved FTP connection to pick again",
        )
        self.wait(
            lambda: self.driver.exists(INSECURE_FTP_WARNING),
            what="the insecure-FTP warning",
        )
        self.driver.click(WARNING_CONFIRM)
        self.wait(
            lambda: next((t for t in self.tab_ids() if t not in tabs), None),
            what="the FTP connection's tab",
        )
        self.switch_to_tab(view)
        self.wait(
            lambda: (
                self.driver.exists(WAITING_REMOTE)
                and self.driver.get_text(WAITING_REMOTE)
                == f"Waiting for {saved_ftp} to connect."
            ),
            what="the pane to wait for the FTP connection",
        )
        assert self._paired_remote(view) is None, "the pane kept the SSH pairing"
