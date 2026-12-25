"""Local file browser: a name that is not valid UTF-8 (#7735, #7824, #7842).

The folder holds ``caf\\xE9.txt`` (a Latin-1 name, not valid UTF-8) and a decoy
whose name really is the lossy spelling ``caf\\uFFFD.txt``. Both list under the
same text, so they share a ``file-row-<name>`` testid; the flagged row is told
apart by its warning icon (``file-row-undecodable-<name>``), which the test
right-clicks (the event bubbles to the row's menu).

- The flagged row is marked, and only it.
- A rename through the browser acts on the Latin-1 file by its raw bytes and
  gives it a valid name; the decoy keeps its content.
- A delete through the browser removes the Latin-1 file and not the decoy.
- A copy and paste of the Latin-1 file lands under its own bytes in another
  folder (#7842).
- The Latin-1 folder ``caf\\xE9/`` opens (not its lossy twin ``caf\\uFFFD/``),
  and a file copied out of it is that folder's, not the twin's (#7842).
- A large copy of the Latin-1 file runs as a Transfer Queue row and lands
  under its own bytes (#7853).

Linux only: ext4 and tmpfs hold any byte string as a name, while APFS refuses
a name that is not valid UTF-8 and Windows names are UTF-16. Everything is
asserted on the real filesystem, by bytes.
"""

import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest

from termihub_harness import (
    ConnectionsUi,
    FilesUi,
    ProjectionHarness,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        not sys.platform.startswith("linux"),
        reason="only Linux filesystems hold a name that is not valid UTF-8",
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
#: Local deletes skip the Trash in tests, so the real Trash stays untouched (#8802).
CTX_DELETE_PERMANENTLY = "context-file-delete-permanently"
CTX_COPY = "context-file-copy"
CTX_OPEN = "context-file-open"
#: The Latin-1 folder, as bytes, and how the listing shows it.
RAW_FOLDER = b"caf\xe9"
LOSSY_FOLDER = "caf�"
FLAGGED_FOLDER = f"file-row-undecodable-{LOSSY_FOLDER}"
RENAME_INPUT = "file-row-rename-input"


def _names(folder: Path) -> set[bytes]:
    return set(os.listdir(os.fsencode(folder)))


@pytest.fixture(autouse=True)
def workspace(request):
    """A temp folder holding the Latin-1 file and its lossy-named decoy."""
    folder = Path(tempfile.mkdtemp(prefix="e2e_fb_raw_"))
    with open(os.path.join(os.fsencode(folder), RAW_NAME), "wb") as f:
        f.write(b"latin-1")
    (folder / LOSSY).write_bytes(b"decoy")
    request.instance._workspace = folder
    try:
        yield folder
    finally:
        shutil.rmtree(os.fsencode(folder), ignore_errors=True)


class _UndecodableWorkspace(
    TerminalUi, TabsUi, SidebarUi, FilesUi, ConnectionsUi, SystemTest
):
    """Shared steps: browse the workspace and open the marked file's menu."""

    def _browse_workspace(self) -> None:
        """Point the local browser at the workspace and wait for the marked row."""
        self.restart_app()
        self.open_cwd_following_terminal()
        self.switch_to_connections_sidebar()
        self.run_command(f'cd "{self._workspace}"')
        self.switch_to_files_sidebar()
        self.wait_for_path_contains(self._workspace.name)
        self.wait_for_file_row(LOSSY)
        self.wait(lambda: self.driver.exists(FLAGGED), what="the marked row")
        # wait_for_file_row leaves its filter on, which hides the folders and
        # ``dest``. The workspace is a handful of entries, so the full listing
        # mounts every row.
        self.clear_entry_filter()
        self.wait(lambda: self.driver.exists(FLAGGED), what="the marked row unfiltered")

    def _open_flagged_menu(self) -> None:
        self.driver.context_menu(FLAGGED)
        self.wait(lambda: self.driver.exists(CTX_DELETE), what="the marked row's menu")


class TestFileBrowserUndecodableName(_UndecodableWorkspace):
    def test_rename_acts_on_the_file_by_its_bytes(self):
        self._browse_workspace()
        self._open_flagged_menu()
        self.driver.click(CTX_RENAME)
        self.wait(
            lambda: self.driver.exists(RENAME_INPUT), what="the inline rename field"
        )
        self.driver.type(RENAME_INPUT, "cafe.txt")
        self.driver.press_key("Enter", RENAME_INPUT)
        self.wait(
            lambda: _names(self._workspace) == {b"cafe.txt", LOSSY.encode()},
            what="the Latin-1 file renamed to cafe.txt",
        )
        assert (self._workspace / "cafe.txt").read_bytes() == b"latin-1"
        assert (self._workspace / LOSSY).read_bytes() == b"decoy"
        self.wait_for_file_row("cafe.txt")
        self.wait(lambda: not self.driver.exists(FLAGGED), what="no marked row left")

    def test_delete_removes_the_file_not_its_twin(self):
        self._browse_workspace()
        self._open_flagged_menu()
        self.driver.click(CTX_DELETE_PERMANENTLY)
        self.wait(
            lambda: self.driver.exists("confirm-delete-confirm"),
            what="the delete-confirm dialog",
        )
        self.driver.click("confirm-delete-confirm")
        self.wait(
            lambda: _names(self._workspace) == {LOSSY.encode()},
            what="only the Latin-1 file deleted",
        )
        assert (self._workspace / LOSSY).read_bytes() == b"decoy"
        self.wait(lambda: not self.driver.exists(FLAGGED), what="the marked row gone")


class TestFileBrowserUndecodableFolder(_UndecodableWorkspace):
    """Open, browse into and copy by raw address (#7842)."""

    @pytest.fixture(autouse=True)
    def folders(self, workspace):
        """Add the Latin-1 folder, its lossy twin and an empty ``dest``."""
        raw = os.path.join(os.fsencode(workspace), RAW_FOLDER)
        os.mkdir(raw)
        with open(os.path.join(raw, b"notes.txt"), "wb") as f:
            f.write(b"real")
        (workspace / LOSSY_FOLDER).mkdir()
        (workspace / LOSSY_FOLDER / "notes.txt").write_bytes(b"decoy")
        (workspace / "dest").mkdir()

    def _paste_here(self) -> None:
        self.wait(
            lambda: self.driver.get_attribute(self.PASTE, "disabled") is None,
            what="Paste enabled",
        )
        self.driver.click(self.PASTE)

    def test_a_copied_file_keeps_its_bytes(self):
        self._browse_workspace()
        self._open_flagged_menu()
        self.driver.click(CTX_COPY)
        self.driver.context_menu("file-row-dest")
        self.wait(lambda: self.driver.exists(CTX_OPEN), what="the dest row's menu")
        self.driver.click(CTX_OPEN)
        self.wait_for_path_contains("dest")
        self._paste_here()
        dest = self._workspace / "dest"
        self.wait(
            lambda: _names(dest) == {RAW_NAME}, what="the copy under its own bytes"
        )
        with open(os.path.join(os.fsencode(dest), RAW_NAME), "rb") as f:
            assert f.read() == b"latin-1"
        assert (self._workspace / LOSSY).read_bytes() == b"decoy"

    def test_a_raw_folder_opens_and_its_file_copies_out(self):
        self._browse_workspace()
        self.wait(lambda: self.driver.exists(FLAGGED_FOLDER), what="the marked folder")
        self.driver.context_menu(FLAGGED_FOLDER)
        self.wait(lambda: self.driver.exists(CTX_OPEN), what="the folder's menu")
        self.driver.click(CTX_OPEN)
        self.wait_for_path_contains(LOSSY_FOLDER)
        self.wait_for_file_row("notes.txt")
        self.driver.context_menu("file-row-notes.txt")
        self.wait(lambda: self.driver.exists(CTX_COPY), what="the notes.txt menu")
        self.driver.click(CTX_COPY)
        self.driver.click(self.UP)
        self.wait_for_file_row("dest")
        self._paste_here()
        self.wait(
            lambda: (self._workspace / "notes.txt").exists(),
            what="notes.txt pasted into the workspace",
        )
        # The Latin-1 folder's file, never the twin's.
        assert (self._workspace / "notes.txt").read_bytes() == b"real"
        assert (self._workspace / LOSSY_FOLDER / "notes.txt").read_bytes() == b"decoy"


#: A size past the 8 MiB direct-copy threshold, so the copy is queued.
LARGE_BYTES = 9 * 1024 * 1024


class TestFileBrowserUndecodableLargeCopy(ProjectionHarness, _UndecodableWorkspace):
    """A large file of such a name goes through the Transfer Queue (#7853)."""

    @pytest.fixture(autouse=True)
    def large(self, workspace):
        """Make the Latin-1 file large (sparse) and add an empty ``dest``."""
        with open(os.path.join(os.fsencode(workspace), RAW_NAME), "r+b") as f:
            f.truncate(LARGE_BYTES)
        (workspace / "dest").mkdir()

    def _queue_rows(self) -> list[dict]:
        """The Transfer Queue rows, read from the ``transfers`` region."""
        if getattr(self, "_transfers_sub", None) is None:
            self._transfers_sub = self.projection_subscribe("transfers")[
                "subscriptionId"
            ]
        cache = self.driver.projection_state(self._transfers_sub).get("cache") or {}
        return list(((cache.get("view") or {}).get("queue") or {}).values())

    def test_a_large_copy_is_queued_and_keeps_its_bytes(self):
        self._browse_workspace()
        self._open_flagged_menu()
        self.driver.click(CTX_COPY)
        self.driver.context_menu("file-row-dest")
        self.wait(lambda: self.driver.exists(CTX_OPEN), what="the dest row's menu")
        self.driver.click(CTX_OPEN)
        self.wait_for_path_contains("dest")
        self.wait(
            lambda: self.driver.get_attribute(self.PASTE, "disabled") is None,
            what="Paste enabled",
        )
        self.driver.click(self.PASTE)
        dest = self._workspace / "dest"
        self.wait(
            lambda: (
                _names(dest) == {RAW_NAME}
                and os.path.getsize(os.path.join(os.fsencode(dest), RAW_NAME))
                == LARGE_BYTES
            ),
            what="the large copy under its own bytes",
            timeout=60.0,
        )
        # It ran as a queue row, named by its lossy text, that completed.
        self.wait(
            lambda: any(
                row.get("name") == LOSSY and row.get("state") == "completed"
                for row in self._queue_rows()
            ),
            what="a completed Transfer Queue row for the copy",
        )
        assert (self._workspace / LOSSY).read_bytes() == b"decoy"
