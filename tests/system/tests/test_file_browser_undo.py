"""File browser: Undo after a move or a rename (#9600, #9633).

A rename, and a move within one disk or one server, raise a toast with
**Undo** (``file-move-undo``, its button ``file-move-undo-undo``); Cmd/Ctrl+Z
in the focused file list undoes the last one. Undo never replaces anything:
when an item's old place is taken it raises "Couldn't undo the …" and leaves
everything where it is. Vitest covers the undo util and the hooks with every
IPC mocked; this drives the real app and checks the result on disk:

- a local rename, then **Undo** in the toast, puts the old name back;
- a local **Cut** of two files and **Paste** into a folder, then Cmd/Ctrl+Z
  on a row of the focused list, puts both back in the source folder;
- a local rename, then a new file under the old name, then **Undo**, raises
  the "Couldn't undo the rename" failure and renames nothing;
- the same rename and **Undo** in the SFTP browser of a live SSH session,
  checked on the host (the Docker ``ssh-password`` fixture, or the native sshd
  fixture on macOS and Windows).

Every local file lives in a fresh temp folder, removed afterwards; nothing
touches ``$HOME``. Every remote path is a unique name in the test user's home,
removed afterwards.
"""

from __future__ import annotations

import shutil
import sys
import tempfile
from pathlib import Path

import pytest

from termihub_harness import (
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

#: The toast a move or rename raises (``FILE_MOVE_UNDO_TEST_ID``) and its Undo button.
UNDO_TOAST = "file-move-undo"
UNDO_BUTTON = f"{UNDO_TOAST}-undo"
#: The toast stack, read for the failure Undo raises when it refuses.
TOAST_REGION = "toast-region"
#: The title of that failure for a rename (``fileMoveUndo.ts``).
RENAME_UNDO_FAILED = "Couldn't undo the rename"
CTX_RENAME = "context-file-rename"
RENAME_INPUT = "file-row-rename-input"
MULTI_CUT = "multi-select-cut"


def undo_chord(platform: str) -> dict[str, bool]:
    """The modifiers of the default Undo key (``file-browser-undo``): Cmd on macOS, Ctrl elsewhere."""
    return {"meta": True} if platform == "darwin" else {"ctrl": True}


def test_undo_chord_is_cmd_on_macos_and_ctrl_elsewhere():
    assert undo_chord("darwin") == {"meta": True}
    assert undo_chord("linux") == {"ctrl": True}
    assert undo_chord("win32") == {"ctrl": True}


class _UndoSteps(FilesUi):
    """Rename through the browser and use the toast's Undo."""

    def _rename(self, old: str, new: str) -> None:
        """Rename row ``old`` to ``new`` through its menu and the inline field."""
        self.driver.context_menu(file_row_testid(old))
        self.wait(
            lambda: self.driver.exists(CTX_RENAME), what=f"the {old!r} row's menu"
        )
        self.driver.click(CTX_RENAME)
        self.wait(
            lambda: self.driver.exists(RENAME_INPUT), what="the inline rename field"
        )
        self.driver.type(RENAME_INPUT, new)
        self.driver.press_key("Enter", RENAME_INPUT)

    def _click_undo(self) -> None:
        self.wait(
            lambda: self.driver.exists(UNDO_BUTTON), what="the toast's Undo button"
        )
        self.driver.click(UNDO_BUTTON)

    def _toasts(self) -> str:
        return (
            self.driver.get_text(TOAST_REGION)
            if self.driver.exists(TOAST_REGION)
            else ""
        )


@pytest.fixture
def workspace(request):
    """A fresh temp folder per test, the browse target; removed afterwards."""
    folder = Path(tempfile.mkdtemp(prefix="e2e_fb_undo_"))
    request.instance._workspace = folder
    try:
        yield folder
    finally:
        shutil.rmtree(folder, ignore_errors=True)


@pytest.mark.usefixtures("workspace")
class TestFileBrowserUndoLocal(
    TerminalUi, TabsUi, SidebarUi, ConnectionsUi, _UndoSteps, SystemTest
):
    _workspace: Path

    def _browse_workspace(self, prefix: str, *names: str) -> None:
        """Point the local browser at the workspace and filter it to ``prefix``.

        The browser follows the terminal's folder, so the terminal ``cd``s
        there with the browser hidden (the recipe of ``test_file_browser_local``).
        """
        self.restart_app()
        self.open_cwd_following_terminal()
        self.switch_to_connections_sidebar()
        self.run_command(f'cd "{str(self._workspace).replace(chr(92), "/")}"')
        self.switch_to_files_sidebar()
        self.wait_for_path_contains(self._workspace.name)
        self.wait_for_file_row(names[0])
        self.filter_entries(prefix)
        self.wait(
            lambda: all(self.file_row_exists(n) for n in names),
            what=f"the rows {names!r}",
        )

    def test_undo_in_the_toast_puts_the_old_name_back(self):
        prefix = f"e2e_fb_{unique_name('ur')}_"
        old, new = (
            self._workspace / f"{prefix}old.txt",
            self._workspace / f"{prefix}new.txt",
        )
        old.write_text("keep me\n")
        self._browse_workspace(prefix, old.name)

        self._rename(old.name, new.name)
        self.wait(lambda: new.is_file() and not old.exists(), what="the rename on disk")
        self._click_undo()

        self.wait(
            lambda: old.is_file() and not new.exists(), what="the old name back on disk"
        )
        assert old.read_text() == "keep me\n"
        self.wait(
            lambda: (
                self.file_row_exists(old.name) and not self.file_row_exists(new.name)
            ),
            what="the listing to show the old name again",
        )
        self.switch_to_connections_sidebar()

    def test_cmd_or_ctrl_z_in_the_list_undoes_a_cut_and_paste(self):
        prefix = f"e2e_fb_{unique_name('um')}_"
        files = [self._workspace / f"{prefix}{n}.txt" for n in ("a", "b")]
        for f in files:
            f.write_text(f"{f.name}\n")
        # Named apart from the files, so the prefix filter selects only them.
        dest = self._workspace / f"e2e_fb_{unique_name('udest')}"
        dest.mkdir()
        self._browse_workspace(prefix, *(f.name for f in files))

        # Select both (the filtered listing), Cut, open the folder, Paste.
        first = file_row_testid(files[0].name)
        self.driver.press_key("a", first, ctrl=True)
        self.driver.context_menu(first)
        self.wait(
            lambda: self.driver.exists(MULTI_CUT), what="the multi-selection menu"
        )
        assert "2 items" in self.driver.get_text(MULTI_CUT)
        self.driver.click(MULTI_CUT)
        self.clear_entry_filter()
        self.enter_directory(dest.name)
        self.wait(
            lambda: self.driver.get_attribute(self.PASTE, "disabled") is None,
            what="Paste enabled",
        )
        self.driver.click(self.PASTE)
        moved = [dest / f.name for f in files]
        self.wait(
            lambda: (
                all(m.is_file() for m in moved) and not any(f.exists() for f in files)
            ),
            what="both files moved into the folder",
        )
        self.wait(lambda: self.driver.exists(UNDO_TOAST), what="the move's Undo toast")

        # The key, not the button, on a row of the focused list.
        self.wait_for_file_row(files[1].name)
        self.driver.press_key(
            "z", file_row_testid(files[1].name), **undo_chord(sys.platform)
        )

        self.wait(
            lambda: (
                all(f.is_file() for f in files) and not any(m.exists() for m in moved)
            ),
            what="both files back in the source folder",
        )
        assert [f.read_text() for f in files] == [f"{f.name}\n" for f in files]
        self.switch_to_connections_sidebar()

    def test_undo_refuses_when_the_old_name_is_taken(self):
        prefix = f"e2e_fb_{unique_name('ut')}_"
        old, new = (
            self._workspace / f"{prefix}old.txt",
            self._workspace / f"{prefix}new.txt",
        )
        old.write_text("renamed\n")
        self._browse_workspace(prefix, old.name)

        self._rename(old.name, new.name)
        self.wait(lambda: new.is_file() and not old.exists(), what="the rename on disk")
        # Something else takes the old name before Undo.
        old.write_text("newcomer\n")
        self._click_undo()

        self.wait(
            lambda: RENAME_UNDO_FAILED in self._toasts(),
            what="the 'Couldn't undo' failure",
        )
        assert new.read_text() == "renamed\n", "Undo moved the renamed file"
        assert old.read_text() == "newcomer\n", (
            "Undo replaced the file under the old name"
        )
        self.switch_to_connections_sidebar()


@pytest.mark.usefixtures("ssh_password_fixtures")
@pytest.mark.native_sshd
class TestFileBrowserUndoSftpLive(
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SshUi,
    SftpUi,
    _UndoSteps,
    SystemTest,
):
    @pytest.fixture(autouse=True)
    def _host(self):
        """Exec access to the fixture host; tabs + remote paths cleaned after."""
        self._server = ssh_server_control()
        if not self._server.available:
            pytest.skip("no container runtime to check the host side of the undo")
        self._home = self._server.home()
        self._remote_paths: list[str] = []
        try:
            yield
        finally:
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            for path in self._remote_paths:
                try:
                    self._server.remove_path(path)
                except (
                    ContainerRuntimeUnavailable,
                    ComposeFixtureFailed,
                    NativeSshExecError,
                ):
                    pass

    def test_undo_in_the_toast_renames_back_on_the_server(self):
        prefix = f"{unique_name('sftp-ur')}_"
        old_name, new_name = f"{prefix}old.txt", f"{prefix}new.txt"
        old, new = f"{self._home}/{old_name}", f"{self._home}/{new_name}"
        self._remote_paths += [old, new]

        self.connect_ssh_password(unique_name("sftp-ur-conn"))
        # The SSH shell logs into the home dir the SFTP browser then shows.
        self.run_command(f"printf 'keep me\\n' > {old_name}")
        self.wait(lambda: self._server.path_exists(old), what="the seeded remote file")

        self.connect_sftp_browser()
        self.wait_for_path_contains(self._home)
        self.wait_for_file_row(old_name)
        self.filter_entries(prefix)
        self.wait(lambda: self.file_row_exists(old_name), what="the remote file's row")

        self._rename(old_name, new_name)
        self.wait(
            lambda: self._server.path_exists(new) and not self._server.path_exists(old),
            what="the rename on the host",
        )
        self._click_undo()

        self.wait(
            lambda: self._server.path_exists(old) and not self._server.path_exists(new),
            what="the old name back on the host",
        )
        assert self._server.read_file(old) == "keep me\n"
