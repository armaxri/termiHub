"""Folder downloads, the one-picker multi-download and Upload folder… (#8801, #8853).

The vitest suites (``FileBrowser.multidownload``, ``FileBrowser.multi-upload``,
``useSessionFileSystem``) cover the file browser's transfers with every IPC
mocked. This drives the real app against the Docker ``ssh-password`` fixture
(on macOS and Windows, the native sshd fixture, #5421) and checks the bytes on
both ends:

- **folder Download…** — a remote folder's row menu ▸ **Download…** asks for a
  folder on this computer (the native folder picker, stubbed with
  ``driver.stub_native_dialog("open", …)``, #4122) and the folder's whole tree
  lands inside it;
- **Download… (3 items)** — two files and a folder selected together ask for
  the target folder once: one stubbed folder pick serves all three, and the
  Save as stub armed beside it is never consumed (no Save dialog per file);
- **a name the folder already holds** — the one batch question
  (``file-move-conflict-dialog``) lists it; **Skip them** leaves the local
  file untouched while the other two items still land;
- **Upload folder…** — the header action (``file-browser-upload-folder``) with
  a stubbed folder pick recreates the local tree in the remote folder shown.

Every local file lives in a fresh temp dir, removed afterwards, so nothing
lands in ``$HOME``; every remote path is a unique name in the test user's
home, removed afterwards.
"""

from __future__ import annotations

import shutil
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
    file_row_testid,
    ssh_server_control,
    unique_name,
)
from termihub_harness.native_ssh import NativeSshExecError

pytestmark = pytest.mark.integration

#: A row's context-menu Download… (a file: Save as; a folder: a folder picker).
CTX_FILE_DOWNLOAD = "context-file-download"
#: The multi-selection menu's "Download… (N items)" (#8801: one folder picker).
MULTI_SELECT_DOWNLOAD = "multi-select-download"
#: The header's Upload folder… action (#8801), inline or in the "…" menu.
FILE_BROWSER_UPLOAD_FOLDER = "file-browser-upload-folder"
#: The one batch question for names the target folder already holds (#6521).
CONFLICT_DIALOG = "file-move-conflict-dialog"
CONFLICT_CONFIRM = "file-move-conflict-confirm"
BATCH_SKIP = "file-batch-conflict-skip"
#: Skip on the per-file prompt, which a lone conflict goes straight to.
ITEM_SKIP = "file-move-conflict-skip"

#: The files of the nested tree each journey moves: relative path → contents.
TREE = {"top.txt": "top\n", "sub/nested.txt": "nested\n"}


@pytest.mark.usefixtures("ssh_password_fixtures")
@pytest.mark.native_sshd
class TestFileBrowserFolderTransfersLive(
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
        """A fresh local dir; tabs and every registered remote path cleaned after."""
        self._host = ssh_server_control()
        if not self._host.available:
            pytest.skip("no server-side access to seed and read the remote files")
        #: The test user's home on the host, where the SSH session and the SFTP
        #: browser start.
        self._home = self._host.home()
        self._local = Path(tempfile.mkdtemp(prefix="e2e_fxfer_"))
        self._remote_paths: list[str] = []
        try:
            yield
        finally:
            try:
                # A failed test can leave the conflict question open over the
                # tabs; close it so the failure does not cascade.
                self.dismiss_modals(CONFLICT_DIALOG)
            finally:
                self.close_all_tabs()
                self.switch_to_connections_sidebar()
                shutil.rmtree(self._local, ignore_errors=True)
            for path in self._remote_paths:
                try:
                    self._host.remove_path(path)
                except (ContainerRuntimeUnavailable, ComposeFixtureFailed, NativeSshExecError):
                    pass

    # -- helpers -----------------------------------------------------------------
    def _remote(self, name: str) -> str:
        """``name`` in the remote home, registered for cleanup."""
        path = f"{self._home}/{name}"
        self._remote_paths.append(path)
        return path

    def _seed_remote_tree(self, name: str) -> None:
        """Build folder ``name`` in the remote home holding :data:`TREE`."""
        root = self._remote(name)
        for rel, text in TREE.items():
            self._host.write_file(f"{root}/{rel}", text, user=SSH_USERNAME)

    def _seed_remote_file(self, name: str, text: str) -> None:
        self._host.write_file(self._remote(name), text, user=SSH_USERNAME)

    def _open_browser(self) -> None:
        """Connect a password SSH session and show its SFTP browser at the home dir."""
        self.connect_ssh_password(unique_name("fxfer-conn"))
        self.connect_sftp_browser()
        self.wait_for_path_contains(self._home)

    def _wait_local_tree(self, root: Path) -> None:
        """Wait until :data:`TREE` has landed below local ``root``, byte for byte."""

        def landed() -> bool:
            try:
                return all((root / rel).read_bytes() == text.encode() for rel, text in TREE.items())
            except OSError:
                return False

        self.wait(landed, what=f"the folder's tree to land in {root}")

    def _select_all(self, prefix: str, names: list[str]) -> None:
        """Filter the listing to ``prefix`` and select its rows (Ctrl/Cmd+A)."""
        for name in names:
            self.wait_for_file_row(name)
        self.filter_entries(prefix)  # exactly the entries under test
        self.wait(
            lambda: all(self.file_row_exists(n) for n in names),
            what="the entries under test",
        )
        self.driver.press_key("a", file_row_testid(names[0]), ctrl=True)
        self.driver.context_menu(file_row_testid(names[0]))
        self.wait(
            lambda: self.driver.exists(MULTI_SELECT_DOWNLOAD),
            what="the multi-selection menu",
        )

    # -- tests -------------------------------------------------------------------
    def test_folder_download_copies_the_tree_into_the_picked_folder(self):
        name = unique_name("fxfer-dir")
        self._seed_remote_tree(name)

        self._open_browser()
        self.open_file_menu(name)
        self.wait(lambda: self.driver.exists(CTX_FILE_DOWNLOAD), what="the Download… menu item")
        self.driver.stub_native_dialog("open", self._local)
        self.driver.click(CTX_FILE_DOWNLOAD)

        # Inside the picked folder, under the folder's own name.
        self._wait_local_tree(self._local / name)

    def test_multi_download_asks_once_for_the_target_folder(self):
        prefix = f"{unique_name('fxfer-multi')}_"
        file_a, file_b, tree = f"{prefix}a.txt", f"{prefix}b.txt", f"{prefix}tree"
        self._seed_remote_file(file_a, "a\n")
        self._seed_remote_file(file_b, "b\n")
        self._seed_remote_tree(tree)

        self._open_browser()
        self._select_all(prefix, [file_a, file_b, tree])
        assert "3 items" in self.driver.get_text(MULTI_SELECT_DOWNLOAD)

        # One folder pick for all three. A Save as stub is armed beside it: a
        # per-file Save dialog would consume it and write the sentinel.
        sentinel = self._local.parent / f"{self._local.name}-save-as-sentinel.txt"
        self.driver.stub_native_dialog("save", sentinel)
        self.driver.stub_native_dialog("open", self._local)
        self.driver.click(MULTI_SELECT_DOWNLOAD)

        self._wait_local_tree(self._local / tree)
        self.wait(
            lambda: (self._local / file_a).is_file()
            and (self._local / file_b).is_file()
            and (self._local / file_a).read_bytes() == b"a\n"
            and (self._local / file_b).read_bytes() == b"b\n",
            what="both files to land in the picked folder",
        )
        assert not sentinel.exists(), "no Save as dialog may open for a multi-item download"
        assert not self.driver.exists(CONFLICT_DIALOG), "an empty folder holds no conflicts"

    def test_multi_download_skips_a_name_the_folder_already_holds(self):
        prefix = f"{unique_name('fxfer-clash')}_"
        file_a, file_b, tree = f"{prefix}a.txt", f"{prefix}b.txt", f"{prefix}tree"
        self._seed_remote_file(file_a, "remote a\n")
        self._seed_remote_file(file_b, "b\n")
        self._seed_remote_tree(tree)
        existing = self._local / file_a
        existing.write_bytes(b"local original\n")

        self._open_browser()
        self._select_all(prefix, [file_a, file_b, tree])
        self.driver.stub_native_dialog("open", self._local)
        self.driver.click(MULTI_SELECT_DOWNLOAD)

        # A lone clash goes straight to its per-file prompt, naming it.
        self.wait(lambda: self.driver.exists(CONFLICT_DIALOG), what="the per-file conflict prompt")
        assert file_a in self.driver.get_text(CONFLICT_DIALOG)
        assert not self.driver.exists(BATCH_SKIP), "one clash asks no batch question"
        self.driver.click(ITEM_SKIP)
        self.wait(lambda: not self.driver.exists(CONFLICT_DIALOG), what="the question to close")

        # The others still land; the existing file is left as it was.
        self._wait_local_tree(self._local / tree)
        self.wait(
            lambda: (self._local / file_b).is_file()
            and (self._local / file_b).read_bytes() == b"b\n",
            what="the file without a clash to land",
        )
        assert existing.read_bytes() == b"local original\n", "Skip leaves the local file untouched"

    def test_multi_download_asks_one_question_for_several_clashes(self):
        prefix = f"{unique_name('fxfer-clashes')}_"
        file_a, file_b, tree = f"{prefix}a.txt", f"{prefix}b.txt", f"{prefix}tree"
        self._seed_remote_file(file_a, "remote a\n")
        self._seed_remote_file(file_b, "remote b\n")
        self._seed_remote_tree(tree)
        existing_a, existing_b = self._local / file_a, self._local / file_b
        existing_a.write_bytes(b"local a\n")
        existing_b.write_bytes(b"local b\n")

        self._open_browser()
        self._select_all(prefix, [file_a, file_b, tree])
        self.driver.stub_native_dialog("open", self._local)
        self.driver.click(MULTI_SELECT_DOWNLOAD)

        # Two clashes: one question for the batch, naming both.
        self.wait(lambda: self.driver.exists(BATCH_SKIP), what="the batch conflict question")
        text = self.driver.get_text(CONFLICT_DIALOG)
        assert file_a in text and file_b in text
        self.driver.click(BATCH_SKIP)
        self.driver.click(CONFLICT_CONFIRM)
        self.wait(lambda: not self.driver.exists(CONFLICT_DIALOG), what="the question to close")

        # The tree still lands; both existing files are left as they were.
        self._wait_local_tree(self._local / tree)
        assert existing_a.read_bytes() == b"local a\n", "Skip leaves the local file untouched"
        assert existing_b.read_bytes() == b"local b\n", "Skip leaves the local file untouched"

    def test_upload_folder_recreates_the_tree_on_the_host(self):
        name = unique_name("fxfer-up")
        source = self._local / name
        for rel, text in TREE.items():
            (source / rel).parent.mkdir(parents=True, exist_ok=True)
            (source / rel).write_bytes(text.encode())
        remote_root = self._remote(name)

        self._open_browser()
        self.driver.stub_native_dialog("open", source)
        self.invoke_file_browser_action(FILE_BROWSER_UPLOAD_FOLDER)

        def landed() -> bool:
            for rel, text in TREE.items():
                path = f"{remote_root}/{rel}"
                if not self._host.path_exists(path) or self._host.read_file(path) != text:
                    return False
            return True

        self.wait(landed, what="the local tree to land in the remote folder")
        self.wait_for_file_row(name)
