"""SFTP file browser: a name that is not valid UTF-8 (#7825, #7946).

The local twin is ``test_file_browser_undecodable_name.py``. Here the same two
files live on the Docker ``ssh-password`` fixture, in a fresh folder of the
test user's home, seeded through a container exec:

- ``caf\\xE9.txt`` (a Latin-1 name, not valid UTF-8), and
- a decoy whose name really is the lossy spelling ``caf\\uFFFD.txt``.

Both list under the same text, so they share a ``file-row-<name>`` testid; the
flagged row is told apart by its warning icon (``file-row-undecodable-<name>``),
which the test right-clicks (the event bubbles to the row's menu).

- The flagged row is marked, and only it.
- A download through the browser saves the Latin-1 file's bytes, not the decoy's.
- A rename acts on the Latin-1 file by its raw bytes; the decoy keeps its content.
- A delete removes the Latin-1 file and not the decoy.
- A copy from one SSH session pasted into another session's SFTP browser lands
  under the file's own bytes (#7946).

Every server-side check reads the container's filesystem by bytes.

Linux lanes only: there the SSH host is the Docker fixture (ext4/overlay holds
any byte string as a name). The macOS and Windows lanes use the native sshd,
whose filesystems (APFS, NTFS) cannot hold such a name.
"""

from __future__ import annotations

import shutil
import sys
import tempfile
from pathlib import Path

import pytest

from termihub_harness import (
    SSH_USERNAME,
    ComposeFixtureFailed,
    ConnectionsUi,
    ContainerRuntimeUnavailable,
    FilesUi,
    PasswordPromptUi,
    SftpUi,
    SidebarUi,
    SshUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    ssh_server_control,
    unique_name,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        not sys.platform.startswith("linux"),
        reason="only the Linux lanes' Docker SFTP server holds a name that is not valid UTF-8",
    ),
]

#: The Latin-1 name, as bytes.
RAW_NAME = b"caf\xe9.txt"
#: How the listing shows it, and the decoy's real name.
LOSSY = "caf�.txt"
#: The flagged row's warning icon: unique, unlike the shared row testid.
FLAGGED = f"file-row-undecodable-{LOSSY}"
CTX_RENAME = "context-file-rename"
CTX_DELETE = "context-file-delete"
CTX_COPY = "context-file-copy"
CTX_DOWNLOAD = "context-file-download"
RENAME_INPUT = "file-row-rename-input"

#: What each file holds; the decoy must keep its content through every step.
RAW_BYTES = b"latin-1"
DECOY_BYTES = b"decoy"


def _printf_escape(name: bytes) -> str:
    """``name`` as a ``printf`` format that prints exactly its bytes.

    Every byte outside printable ASCII (and ``%``, ``\\``) is an octal escape,
    so the script's arguments stay ASCII and the shell builds the raw name.
    """
    out = []
    for byte in name:
        if 0x20 <= byte < 0x7F and byte not in (ord("%"), ord("\\")):
            out.append(chr(byte))
        else:
            out.append(f"\\{byte:03o}")
    return "".join(out)


@pytest.mark.usefixtures("ssh_password_fixtures")
class TestSftpUndecodableName(
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SshUi,
    SftpUi,
    FilesUi,
    SystemTest,
):
    @pytest.fixture(autouse=True)
    def _workspace(self):
        """A fresh folder in the test user's home holding the two files."""
        self._server = ssh_server_control()
        if not self._server.available:
            pytest.skip("no container runtime to seed the raw-byte names")
        self._ws_name = unique_name("sftp-raw")
        self._ws = f"{self._server.home()}/{self._ws_name}"
        self._seed(self._ws, RAW_NAME, RAW_BYTES)
        self._seed(self._ws, LOSSY.encode(), DECOY_BYTES)
        try:
            yield
        finally:
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            try:
                self._server.remove_path(self._ws)
            except (ContainerRuntimeUnavailable, ComposeFixtureFailed):
                pass

    # -- server side (by bytes) --------------------------------------------------
    def _seed(self, folder: str, name: bytes, content: bytes) -> None:
        """Write ``content`` to ``folder/name`` as the test user."""
        self._server.run_sh(
            'mkdir -p "$1" && printf "$3" > "$1/$(printf "$2")"',
            folder,
            _printf_escape(name),
            _printf_escape(content),
            user=SSH_USERNAME,
        )

    def _names(self, folder: str) -> set[bytes]:
        """The entry names of ``folder`` on the server, as bytes."""
        out = self._server.run_sh(
            "find \"$1\" -mindepth 1 -maxdepth 1 -printf '%f\\0'", folder
        )
        return {name for name in out.split(b"\0") if name}

    def _read(self, folder: str, name: bytes) -> bytes:
        """The bytes of ``folder/name`` on the server."""
        return self._server.run_sh(
            'cat "$1/$(printf "$2")"', folder, _printf_escape(name)
        )

    def _decoy_untouched(self) -> None:
        assert self._read(self._ws, LOSSY.encode()) == DECOY_BYTES

    # -- UI ----------------------------------------------------------------------
    def _browse(self, folder: str, conn: str) -> None:
        """Connect an SSH session, ``cd`` into ``folder``, show its SFTP listing."""
        self.switch_to_connections_sidebar()
        self.connect_ssh_password(unique_name(conn))
        self.run_command(f'cd "{folder}"')
        self.connect_sftp_browser()
        self.wait_for_path_contains(folder.rsplit("/", 1)[-1])

    def _browse_workspace(self) -> None:
        """Browse the workspace and wait for the marked row, unfiltered."""
        self._browse(self._ws, "sftp-raw-conn")
        self.wait_for_file_row(LOSSY)
        self.wait(lambda: self.driver.exists(FLAGGED), what="the marked row")
        # wait_for_file_row leaves its filter on; the workspace is a handful
        # of entries, so the full listing mounts every row.
        self.clear_entry_filter()
        self.wait(lambda: self.driver.exists(FLAGGED), what="the marked row unfiltered")

    def _open_flagged_menu(self, item: str) -> None:
        self.driver.context_menu(FLAGGED)
        self.wait(
            lambda: self.driver.exists(item), what=f"{item} in the marked row's menu"
        )

    # -- tests -------------------------------------------------------------------
    def test_download_saves_the_files_bytes(self):
        self._browse_workspace()
        target_dir = Path(tempfile.mkdtemp(prefix="e2e_sftp_raw_dl_"))
        try:
            # One file asks for a folder, as several do (#9407).
            self._open_flagged_menu(CTX_DOWNLOAD)
            self.driver.stub_native_dialog("open", target_dir)
            self.driver.click(CTX_DOWNLOAD)
            self.wait(
                lambda: [p.read_bytes() for p in target_dir.iterdir() if p.is_file()]
                == [RAW_BYTES],
                what="the Latin-1 file's bytes downloaded",
            )
        finally:
            shutil.rmtree(target_dir, ignore_errors=True)
        assert self._names(self._ws) == {RAW_NAME, LOSSY.encode()}
        self._decoy_untouched()

    def test_rename_acts_on_the_file_by_its_bytes(self):
        self._browse_workspace()
        self._open_flagged_menu(CTX_RENAME)
        self.driver.click(CTX_RENAME)
        self.wait(
            lambda: self.driver.exists(RENAME_INPUT), what="the inline rename field"
        )
        self.driver.type(RENAME_INPUT, "cafe.txt")
        self.driver.press_key("Enter", RENAME_INPUT)
        self.wait(
            lambda: self._names(self._ws) == {b"cafe.txt", LOSSY.encode()},
            what="the Latin-1 file renamed to cafe.txt on the server",
        )
        assert self._read(self._ws, b"cafe.txt") == RAW_BYTES
        self._decoy_untouched()
        self.wait_for_file_row("cafe.txt")
        self.wait(lambda: not self.driver.exists(FLAGGED), what="no marked row left")

    def test_delete_removes_the_file_not_its_twin(self):
        self._browse_workspace()
        self._open_flagged_menu(CTX_DELETE)
        self.driver.click(CTX_DELETE)
        self.wait(
            lambda: self.driver.exists("confirm-delete-confirm"),
            what="the delete-confirm dialog",
        )
        self.driver.click("confirm-delete-confirm")
        self.wait(
            lambda: self._names(self._ws) == {LOSSY.encode()},
            what="only the Latin-1 file deleted on the server",
        )
        self._decoy_untouched()
        self.wait(lambda: not self.driver.exists(FLAGGED), what="the marked row gone")

    def test_a_copy_to_another_sftp_session_keeps_its_bytes(self):
        """#7946: copied in one session's browser, pasted in another's."""
        dest = f"{self._ws}/dest"
        self._server.run_sh('mkdir -p "$1"', dest, user=SSH_USERNAME)
        self._browse_workspace()
        self._open_flagged_menu(CTX_COPY)
        self.driver.click(CTX_COPY)

        # A second SSH session: its own tab, its own SFTP browser in ``dest``.
        before = self.tab_ids()
        self._browse(dest, "sftp-raw-dest")
        assert len(self.tab_ids()) == len(before) + 1, "a second SSH tab"
        self.wait(
            lambda: (
                self.driver.exists(self.PASTE)
                and self.driver.get_attribute(self.PASTE, "disabled") is None
            ),
            what="Paste enabled by the other session's clipboard",
        )
        self.driver.click(self.PASTE)
        self.wait(
            lambda: self._names(dest) == {RAW_NAME},
            what="the copy under its own bytes in the other session's folder",
        )
        assert self._read(dest, RAW_NAME) == RAW_BYTES
        # The source is a copy, not a move; the decoy is never touched.
        assert self._names(self._ws) == {RAW_NAME, LOSSY.encode(), b"dest"}
        self._decoy_untouched()
