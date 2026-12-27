"""The Transfers panel's Pause all, Resume all and Cancel all confirm in the real app (#9604).

#9599 put **Pause all** and **Resume all** into the panel footer's
``transfer-queue-bulk`` group, beside a danger **Cancel all** that asks first
(the shared ConfirmDialog, ``transfer-cancel-all-dialog-*``) when it would
discard 100 MB or more already copied. Vitest pins the rules
(``TransferQueue.bulk.test.tsx``); this suite drives them in the real app.

``TestTransferBulkControlsLive``
    Real SFTP downloads over the ``ssh-password`` fixture (the native sshd on
    macOS and Windows), connected through a
    :class:`~termihub_harness.throttle_proxy.ThrottleProxy` so the transfers stay
    in flight long enough to act on. The backend runs two transfers per session
    at once (``DEFAULT_MAX_CONCURRENT`` in ``crates/core/src/files/transfer/scheduler.rs``),
    so four downloads give running and queued rows; a row's own Pause adds a
    paused one. Every assertion reads the states the backend reports back into
    the ``transfers`` region, so a click that never reached
    ``transfer_pause`` / ``transfer_resume`` / ``transfer_cancel`` fails the test.

``TestTransferBulkControlsPanel``
    The Cancel all confirm on rows injected through the ``transfer.progress``
    intent, as ``test_transfer_queue.TestTransferQueuePanel`` does: the dialog's
    wording and both buttons, with no container.
"""

from __future__ import annotations

import shutil
import tempfile
from pathlib import Path
from typing import Any

import pytest
from test_transfer_queue import TransferQueueReads, progress

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    SSH_HOST,
    SSH_PASSWORD_PORT,
    SSH_USERNAME,
    ConnectionsUi,
    FilesUi,
    PasswordPromptUi,
    SidebarUi,
    SshUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    ssh_server_control,
    unique_name,
)
from termihub_harness.throttle_proxy import ThrottleProxy

pytestmark = pytest.mark.integration

# ── testids (#9599) ─────────────────────────────────────────────────────────
QUEUE = "transfer-queue"
BULK = "transfer-queue-bulk"
PAUSE = "transfer-pause"
RESUME = "transfer-resume"
PAUSE_ALL = "transfer-pause-all"
RESUME_ALL = "transfer-resume-all"
CANCEL_ALL = "transfer-cancel-all"
CONFIRM = "transfer-cancel-all-dialog-confirm"
KEEP = "transfer-cancel-all-dialog-cancel"
CTX_FILE_DOWNLOAD = "context-file-download"

#: Mirrors ``LARGE_PARTIAL_BYTES`` in ``app/src/components/TransferQueue/transferLeftover.ts``:
#: Cancel all asks first once the unfinished transfers copied this much.
LARGE_PARTIAL_BYTES = 100 * 1024 * 1024
MIB = 1024 * 1024
#: Transfers a session runs at once; the rest queue (``DEFAULT_MAX_CONCURRENT``).
MAX_CONCURRENT = 2


def copied(rows: list[dict]) -> int:
    """What Cancel all would discard: the bytes of the started, unfinished rows."""
    return sum(int(r.get("transferred") or 0) for r in rows if r["state"] in ("active", "paused"))


def counts(rows: list[dict]) -> dict[str, int]:
    """How many rows are in each state."""
    out: dict[str, int] = {}
    for row in rows:
        out[row["state"]] = out.get(row["state"], 0) + 1
    return out


@pytest.mark.category("sftp")
@pytest.mark.usefixtures("ssh_password_fixtures")
@pytest.mark.native_sshd
class TestTransferBulkControlsLive(
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SshUi,
    FilesUi,
    TransferQueueReads,
    SystemTest,
):
    """Pause all, Resume all and Cancel all over real, throttled SFTP downloads."""

    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    proxy: ThrottleProxy
    #: :class:`~termihub_harness.SshServerControl` or its native twin.
    server: Any

    @pytest.fixture(scope="class", autouse=True)
    @classmethod
    def _throttle_proxy(cls, request: pytest.FixtureRequest):
        server = ssh_server_control()
        if not server.available:
            pytest.skip("SSH container fixtures unavailable: no container runtime available")
        request.cls.server = server
        with ThrottleProxy(SSH_HOST, SSH_PASSWORD_PORT) as proxy:
            request.cls.proxy = proxy
            yield

    @pytest.fixture(autouse=True)
    def _scratch(self):
        """An empty queue and a scratch download folder per test; afterwards the
        cap is lifted, leftover transfers are cancelled and the files removed."""
        self.projection_dispatch_intent("transfer.replace", {"queue": {}, "minimized": False})
        self.wait_for_queue_size(0)
        self.workdir = Path(tempfile.mkdtemp(prefix="thub-bulk-"))
        self.remote_files: list[str] = []
        try:
            yield
        finally:
            self.proxy.set_rate(None)
            self._cancel_leftovers()
            for remote in self.remote_files:
                self.server.remove_path(remote)
            shutil.rmtree(self.workdir, ignore_errors=True)

    def reset_before_rerun(self) -> None:
        self.reset_tabs()

    # -- flow ------------------------------------------------------------------
    def _cancel_leftovers(self) -> None:
        """Best effort: stop what a failed test left running, through the panel."""
        try:
            self.show_panel()
            if self.driver.exists(CANCEL_ALL):
                self.driver.click(CANCEL_ALL)
                if self.driver.exists(CONFIRM):
                    self.driver.click(CONFIRM)
        except Exception:  # noqa: BLE001 — teardown must not mask the test's failure
            pass

    def show_panel(self) -> None:
        """Expand the panel, whichever summary it collapsed into."""
        self.projection_dispatch_intent("transfer.setMinimized", {"minimized": False})
        self.restore_panel()
        self.wait(lambda: self.driver.exists(QUEUE), what="the Transfers panel")

    def connect_and_open_files(self) -> str:
        """Save a connection through the proxy, open it, return the browser's path."""
        conn = unique_name("bulk")
        self.create_ssh_connection(
            conn, host=SSH_HOST, port=self.proxy.port, username=SSH_USERNAME
        )
        self.switch_to_connections_sidebar()
        self.connect_connection(conn)
        self.handle_password_prompt()
        self.accept_host_key_prompt()
        self.wait(self.has_terminal, what=f"the {conn!r} SSH session")
        self.switch_to_files_sidebar()
        self.wait(
            lambda: self.driver.exists("password-prompt-input")
            or self.driver.exists(self.CURRENT_PATH),
            what="the SFTP browser or its password prompt",
        )
        if self.password_prompt_open():
            self.handle_password_prompt()
        return self.wait_file_browser_settled()

    def start_downloads(self, count: int, size: int, rate: int) -> list[str]:
        """Seed ``count`` remote files of ``size`` bytes and download each, capped
        at ``rate`` bytes per second per connection. Returns their names."""
        home = self.connect_and_open_files().rstrip("/")
        names = [f"{unique_name('bulk')}.bin" for _ in range(count)]
        for name in names:
            remote = f"{home}/{name}"
            self.remote_files.append(remote)
            self.server.write_random_file(remote, size, user=SSH_USERNAME)
        self.proxy.set_rate(rate)
        for name in names:
            self.wait_for_file_row(name)
            self.open_file_menu(name)
            self.wait(lambda: self.driver.exists(CTX_FILE_DOWNLOAD), what="the Download item")
            # One file asks for a folder, as several do (#9407).
            self.driver.stub_native_dialog("open", self.workdir)
            self.driver.click(CTX_FILE_DOWNLOAD)
        self.wait_for_queue_size(count, timeout=60.0)
        self.show_panel()
        return names

    def wait_for_counts(self, expected: dict[str, int], *, timeout: float = 60.0) -> list[dict]:
        return self.wait_for_queue(
            lambda rows: counts(rows) == expected,
            what=f"the rows to be {expected}",
            timeout=timeout,
        )

    def wait_for_more_copied(self, than: int) -> None:
        """The transfers are moving bytes: the copied total rises past ``than``."""
        self.wait_for_queue(
            lambda rows: copied(rows) > than,
            what=f"the transfers to copy more than {than} bytes",
            timeout=60.0,
        )

    # -- tests -----------------------------------------------------------------
    def test_pause_all_and_resume_all_drive_real_transfers(self):
        """Pause all stops the running and queued rows, Resume all only the paused
        ones; a queue that copied little is cancelled without a question."""
        # 4 × 16 MiB at 256 KiB/s: minutes of work, never near 100 MB copied.
        self.start_downloads(4, 16 * MIB, 256 * 1024)
        self.wait_for_counts({"active": MAX_CONCURRENT, "queued": 2})
        assert self.driver.exists(BULK)
        assert self.driver.exists(PAUSE_ALL)
        assert not self.driver.exists(RESUME_ALL)  # nothing is paused yet

        # One row paused by hand frees its slot: a queued row starts in its place.
        self.driver.click(PAUSE)
        rows = self.wait_for_counts({"paused": 1, "active": MAX_CONCURRENT, "queued": 1})
        (hand_paused,) = [r["id"] for r in rows if r["state"] == "paused"]
        assert self.driver.exists(RESUME_ALL)

        # Pause all, with a running, a queued and a paused row: every row ends
        # paused, the queued one too (it pauses the moment its slot comes up).
        self.driver.click(PAUSE_ALL)
        rows = self.wait_for_counts({"paused": 4})
        assert hand_paused in {r["id"] for r in rows}
        self.wait(lambda: not self.driver.exists(PAUSE_ALL), what="Pause all to hide")
        assert self.driver.exists(RESUME_ALL)
        assert self.driver.exists(CANCEL_ALL)  # paused rows can still be cancelled

        # One row resumed by hand runs again; Resume all then resumes only the
        # three still paused, and leaves the running one running.
        self.driver.click(RESUME)
        rows = self.wait_for_counts({"active": 1, "paused": 3})
        (hand_resumed,) = [r["id"] for r in rows if r["state"] == "active"]
        self.driver.click(RESUME_ALL)
        rows = self.wait_for_counts({"active": MAX_CONCURRENT, "queued": 2})
        assert hand_resumed in {r["id"] for r in rows if r["state"] == "active"}
        self.wait(lambda: not self.driver.exists(RESUME_ALL), what="Resume all to hide")
        assert self.driver.exists(PAUSE_ALL)
        self.wait_for_more_copied(copied(rows))

        # Little copied: Cancel all cancels at once, with no dialog.
        assert copied(self.queue_entries()) < LARGE_PARTIAL_BYTES
        self.driver.click(CANCEL_ALL)
        assert not self.driver.exists(CONFIRM)
        self.wait_for_counts({"cancelled": 4})
        assert not self.driver.exists(CONFIRM)
        self.wait(lambda: not self.driver.exists(BULK), what="the bulk controls to hide")

    def test_cancel_all_asks_before_discarding_100_mb_of_real_work(self):
        """With 100 MB or more copied, Cancel all asks; Keep transferring keeps
        every row running, Cancel transfers cancels them all."""
        # 2 × 128 MiB at 8 MiB/s per connection: 100 MiB copied after roughly
        # 6–12 s, both files at least ~8 s from done. Then the cap drops to a
        # trickle that holds them in flight while the dialog is driven.
        self.start_downloads(2, 128 * MIB, 8 * MIB)
        self.wait_for_queue(
            lambda rows: copied(rows) >= LARGE_PARTIAL_BYTES + 4 * MIB,
            what="the downloads to copy more than 100 MB",
            timeout=120.0,
        )
        self.proxy.set_rate(128 * 1024)
        rows = self.wait_for_counts({"active": 2}, timeout=10.0)

        self.driver.click(CANCEL_ALL)
        self.wait(lambda: self.driver.exists(CONFIRM), what="the Cancel all confirm")
        assert self.driver.get_text(CONFIRM) == "Cancel transfers"
        assert self.driver.get_text(KEEP) == "Keep transferring"

        # Keep transferring: the dialog closes, nothing is cancelled, bytes move.
        self.driver.click(KEEP)
        self.wait(lambda: not self.driver.exists(CONFIRM), what="the confirm to close")
        assert counts(self.queue_entries()) == {"active": 2}
        self.wait_for_more_copied(copied(rows))
        assert counts(self.queue_entries()) == {"active": 2}

        # Cancel transfers: every row is cancelled.
        self.driver.click(CANCEL_ALL)
        self.wait(lambda: self.driver.exists(CONFIRM), what="the Cancel all confirm again")
        self.driver.click(CONFIRM)
        self.wait(lambda: not self.driver.exists(CONFIRM), what="the confirm to close")
        self.wait_for_counts({"cancelled": 2})


class TestTransferBulkControlsPanel(TransferQueueReads, SystemTest):
    """The Cancel all confirm on injected rows: no container needed."""

    @pytest.fixture(autouse=True)
    def _empty_queue(self):
        self.projection_dispatch_intent("transfer.replace", {"queue": {}, "minimized": False})
        self.wait_for_queue_size(0)
        yield
        self.projection_dispatch_intent("transfer.replace", {"queue": {}, "minimized": False})

    def emit(self, **overrides) -> None:
        self.projection_dispatch_intent("transfer.progress", {"progress": progress(**overrides)})

    def test_cancel_all_confirm_names_the_loss_and_keep_backs_out(self):
        """150 MiB copied over two rows: Cancel all asks; Keep transferring backs
        out and leaves both rows as they were."""
        total = 200 * MIB
        self.emit(transferId="t-1", transferred=90 * MIB, total=total)
        self.emit(transferId="t-2", fileName="b.bin", transferred=60 * MIB, total=total)
        self.wait_for_queue(
            lambda rows: counts(rows) == {"active": 2},
            what="two running rows",
        )

        self.driver.click(CANCEL_ALL)
        self.wait(lambda: self.driver.exists(CONFIRM), what="the Cancel all confirm")
        assert self.driver.get_text(CONFIRM) == "Cancel transfers"
        assert self.driver.get_text(KEEP) == "Keep transferring"

        self.driver.click(KEEP)
        self.wait(lambda: not self.driver.exists(CONFIRM), what="the confirm to close")
        assert counts(self.queue_entries()) == {"active": 2}
        assert self.driver.exists(CANCEL_ALL)
