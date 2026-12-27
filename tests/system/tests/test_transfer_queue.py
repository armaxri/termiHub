"""Transfer Queue panel integration tests (issue #1532).

The Vitest suite from #1337 (PR #1530) covers the mapper, the store slice and
every row/control permutation in isolation. What it cannot cover is the wiring:
that a **real backend transfer** reaches the panel at all — the
``transfer-progress`` event → ``onTransferProgress`` ``listen`` subscription →
``useTransferEvents`` → ``applyTransferProgressToQueue`` → ``TransferQueue``
render chain, running inside the real app. That is what this suite adds.

Two suites, split by what each can assert *deterministically*:

``TestTransferQueueLiveTransfer``
    Drives a **real SFTP transfer** over the Docker ``ssh-password`` fixture and
    asserts the panel populates from it. The entry point is the file browser's
    **copy → paste**: since the SFTP convergence (#2421) an SSH session→session
    copy flows through ``useSessionFileSystem.pasteEntry``, which — when both
    endpoints are SFTP-backed — routes the copy as "download to a local temp
    file, re-upload to the destination" over the dedicated transfer channel
    (#2469). A single paste therefore drives two real ``session_download`` /
    ``session_upload`` transfers and emits real ``transfer-progress`` events —
    including the remote ``path`` added by #1531 (PR #1543), which this suite
    asserts reaches the row.

    Copy/paste is used deliberately: it is the **only** transfer entry point the
    bridge can drive. Every other one (file-browser Download/Upload, the
    editor's "Download a copy") opens a native OS file dialog first, which the
    in-webview bridge cannot reach — the same constraint documented in
    ``test_sftp_infra.py``. (Since #4122 such a dialog can be stubbed with
    ``driver.stub_native_dialog``, as ``test_native_dialogs.py`` does.)

``TestTransferQueuePanel``
    Drives the panel through ``emitEvent`` (#1545, PR #1556), injecting
    ``transfer-progress`` on the real Tauri event bus. The app's own ``listen``
    subscription and store fold run untouched — only the byte-moving backend is
    substituted. This buys **determinism** for the states a real localhost
    transfer cannot be held in long enough to assert: rising percent, ``paused``,
    ``failed``, and the exact control set per state. It needs no container.

Together: the live suite proves the real pipeline carries a real transfer to the
panel; the injected suite pins the per-state behaviour the issue enumerates.
"""

from __future__ import annotations

import sys

import pytest

from termihub_harness import (
    LIVE_CONNECT_REQUEST_TIMEOUT,
    ConnectionsUi,
    FilesUi,
    PasswordPromptUi,
    ProjectionHarness,
    SidebarUi,
    SshUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)

pytestmark = pytest.mark.integration


# ── testids (tests/system/testid-catalog.md) ────────────────────────────────
QUEUE = "transfer-queue"
QUEUE_SUMMARY = "transfer-queue-summary"
QUEUE_INDICATOR = "transfer-queue-indicator"
# The file browser's one-line summary (#5625); while it covers every transfer
# the status-bar indicator stays away and the line reopens the panel (#5834).
FILE_BROWSER_SUMMARY = "file-browser-transfer-summary"
ROW = "transfer-row"
ROW_NAME = "transfer-row-name"
ROW_STATUS = "transfer-row-status"
PAUSE = "transfer-pause"
RESUME = "transfer-resume"
CANCEL = "transfer-cancel"
RETRY = "transfer-retry"
REMOVE = "transfer-remove"
CLEAR_FINISHED = "transfer-clear-finished"
CANCEL_ALL = "transfer-cancel-all"
CANCEL_ALL_CONFIRM = "transfer-cancel-all-dialog-confirm"
MINIMIZE = "transfer-minimize"


def progress(**overrides) -> dict:
    """A ``transfer-progress`` payload, keyed as the backend serializes it.

    ``TransferProgress`` is ``#[serde(rename_all = "camelCase")]``
    (``app/src-tauri/src/files/transfer/mod.rs``), so every key here is camelCase —
    copied from the emitter, as ``docs/testing/test-bridge.md`` requires for ``emitEvent``.
    """
    payload = {
        "transferId": "t-1",
        "sessionId": "s-1",
        "direction": "download",
        "fileName": "data.csv",
        "path": "/uploads/data.csv",
        "transferred": 0,
        "total": 1000,
        "phase": "transferring",
        "state": "active",
    }
    payload.update(overrides)
    return payload


class TransferQueueReads(ProjectionHarness):
    """Shared readers over the authoritative ``transfers`` projection region.

    Since #2229 the Transfer Queue panel is **region-authoritative**: the backend
    feeds the shared ``transfers`` region at the source (#2387) and ``appStore`` no
    longer holds the queue slice, so the panel state is read from the projection
    region (via a live ``ProjectionClient`` cache), not from ``get_state``.
    """

    _transfers_sub_id: str | None = None

    def _transfers_queue(self) -> dict:
        """The region's ``queue`` map, read live from the projection cache."""
        if self._transfers_sub_id is None:
            self._transfers_sub_id = self.projection_subscribe("transfers")["subscriptionId"]
        cache = self.driver.projection_state(self._transfers_sub_id).get("cache") or {}
        view = cache.get("view") or {}
        return view.get("queue") or {}

    def queue_entries(self) -> list[dict]:
        """The queue rows as a list (the panel renders its values)."""
        return list(self._transfers_queue().values())

    def entry_states(self) -> list[str]:
        return [e["state"] for e in self.queue_entries()]

    def restore_panel(self) -> None:
        """Un-minimize the panel via its indicator, or the file browser's summary
        line when that is the one summary on screen (#5834)."""
        if self.driver.exists(QUEUE_INDICATOR):
            self.driver.click(QUEUE_INDICATOR)
            self.wait(
                lambda: not self.driver.exists(QUEUE_INDICATOR),
                what="the panel to restore",
            )
        elif not self.driver.exists(QUEUE) and self.driver.exists(FILE_BROWSER_SUMMARY):
            self.driver.click(FILE_BROWSER_SUMMARY)
            self.wait(lambda: self.driver.exists(QUEUE), what="the panel to restore")

    def wait_for_queue(self, accept, *, what: str, timeout: float = 30.0) -> list[dict]:
        """Wait until ``accept(rows)``; a timeout ends with the rows as they were (#6046)."""
        rows: list[dict] = []

        def accepted() -> bool:  # not the rows: an empty queue can be what is waited for
            nonlocal rows
            rows = self.queue_entries()
            return bool(accept(rows))

        try:
            self.wait(accepted, what=what, timeout=timeout)
        except AssertionError as exc:
            shown = "\n".join(f"  | {row}" for row in rows) or "  | (no rows)"
            raise AssertionError(f"{exc}\nthe transfer queue holds:\n{shown}") from None
        return rows

    def wait_for_queue_size(self, size: int, *, timeout: float = 30.0) -> list[dict]:
        return self.wait_for_queue(
            lambda rows: len(rows) == size,
            what=f"the transfer queue to hold {size} row(s)",
            timeout=timeout,
        )


@pytest.mark.usefixtures("ssh_password_fixtures")
@pytest.mark.native_sshd
class TestTransferQueueLiveTransfer(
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
    """The panel populated by a **real** SFTP transfer over the SSH fixture.

    Password auth only (``ssh_password_fixtures``) — this suite never uses a key,
    so it does not pull in the ``ssh-keys`` image the broader ``ssh_fixtures``
    would build.
    """

    # Live SFTP connect + transfer: raise the command timeout so a WKWebView
    # JS thread starved by the always-on Docker/krunkit VMs still completes each
    # verb instead of tripping the default 10s mid-negotiation (#2460).
    request_timeout = LIVE_CONNECT_REQUEST_TIMEOUT

    # A size that is big enough for the 256 KiB chunk loop to emit several
    # throttled (~10 Hz) progress updates, but small enough that the paste
    # settles well inside the wait budget on a localhost container.
    FILE_MB = 8

    def open_sftp_browser(self) -> str:
        """Show the Files sidebar, clear any password prompt, await the listing.

        Readiness is gated on the file-browser path bar rendering a path, not on a
        ``sftpStatus`` store read: that top-level slice was retired when SFTP UI
        state moved onto the projected file-browser region (the render-cut /
        ``fileBrowser.*`` migration), so ``get_state("sftpStatus")`` no longer
        resolves and the wait timed out immediately (#2398). The shared
        ``SftpUi.connect_sftp_browser`` already gates on the same DOM signal — a
        rendered path is the region-fed "SFTP connected and listing" signal — so
        this mirrors it rather than reading a slice that no longer exists.
        """
        self.switch_to_files_sidebar()
        self.wait(
            lambda: self.driver.exists("password-prompt-input")
            or self.driver.exists(self.CURRENT_PATH),
            what="the SFTP browser or its password prompt",
        )
        # The SFTP session can auto-resolve the prompt from a cached credential, and
        # ``handle_password_prompt`` then tolerates it closing under us (#1593).
        if self.password_prompt_open():
            self.handle_password_prompt()
        return self.wait_file_browser_settled()

    @pytest.fixture(autouse=True)
    def _start_with_an_empty_queue(self):
        """The suite shares one app, and the queue keeps its rows: each test, and
        each rerun of one, starts without those of the attempt before (#6046)."""
        self.projection_dispatch_intent("transfer.replace", {"queue": {}, "minimized": False})
        self.wait_for_queue_size(0)

    def reset_before_rerun(self) -> None:
        self.reset_tabs()

    def paste_a_file(self) -> tuple[str, str, str]:
        """Copy a fresh remote file and paste it into a fresh folder beside it; wait
        for the copy to complete. Returns the file's name, the folder's name and the
        folder both were made in."""
        name = f"payload-{unique_name('tq')}.bin"
        dest = f"destdir-{unique_name('tq')}"

        self.connect_ssh_password(unique_name("transfer-queue"))
        self.open_sftp_browser()

        # Seed a source file and an empty destination directory, and wait until
        # the shell is done with them: `sync` waits for every volume of the host,
        # and what is typed after it only runs then.
        self.run_command(f"dd if=/dev/zero of={name} bs=1M count={self.FILE_MB} 2>/dev/null")
        self.run_command(f"mkdir -p {dest}")
        self.run_command("sync")
        self.run_command("echo TQ_SEEDED:$((40+2)):")
        self.wait_for_output("TQ_SEEDED:42:")
        self.wait_for_file_row(name)

        # Read the settled remote working directory only now, not from
        # open_sftp_browser's return: a freshly-connected SFTP browser first
        # renders the transient pre-cwd-follow root ("/") before it follows the
        # terminal into the login directory, so capturing the path up front yielded
        # "/" and every "<base>/<dest>" comparison below was built on the wrong base
        # (#2398). Listing `name` proves the browser has settled on the directory
        # that actually holds it, so the breadcrumb path is now the real base.
        source_dir = self.file_browser_path()

        # Copy the source file, then paste it inside the destination directory.
        # Paste is driven from the toolbar button rather than the row context
        # menu, so the destination does not need an entry to right-click.
        self.open_file_menu(name)
        self.driver.click("context-file-copy")

        self.wait_for_file_row(dest)
        self.driver.double_click(f"file-row-{dest}")
        self.wait(
            lambda: self.file_browser_path() == f"{source_dir.rstrip('/')}/{dest}",
            what=f"the browser to enter {dest!r}",
        )

        self.wait(
            # Paste is an inline button only once the clipboard holds entries (#5520).
            lambda: self.driver.exists("file-browser-paste")
            and self.driver.get_attribute("file-browser-paste", "disabled") is None,
            what="Paste to enable once the clipboard holds the copied file",
        )
        self.driver.click("file-browser-paste")

        # Synchronise on the store slice — the authoritative readiness signal —
        # not the panel DOM. `applyTransferProgressToQueue` folds the first
        # `transfer-progress` event into the `transferQueue` slice synchronously
        # in the event callback (`useTransferEvents`), and the panel is mounted
        # unconditionally, gated only by that slice being non-empty
        # (`TransferQueue` returns `null` while `entries.length === 0`). So "a
        # transfer has registered" is the real readiness condition; the panel's
        # `data-testid` only paints on the following React commit, which trails
        # the store, so waiting on the DOM here raced (#1619). The panel's own
        # rendering is still asserted below (the `transfer-row` / summary reads
        # after the two-row wait), so this only moves the *synchronisation* onto
        # the earlier, render-independent signal — it does not drop coverage.
        self.wait(
            lambda: self.queue_entries() or False,
            what="the transfer queue to register the first transfer",
        )

        # One remote-to-remote copy = one row, settling at `completed`.
        self.wait_for_queue(
            lambda rows: len(rows) == 1 and all(e["state"] == "completed" for e in rows),
            what="the paste transfer to complete",
            timeout=120.0,
        )
        return name, dest, source_dir

    def test_real_sftp_paste_populates_the_transfer_queue(self):
        """A real copy/paste drives its row to `completed`, carrying the remote path.

        A paste within one remote session is a single server-side remote-to-remote
        copy (``session_remote_to_remote_copy``): one backend transfer, so the
        queue ends with one row. It is registered under the destination session
        and named/pathed for the destination — the file the user pasted, never an
        internal temp copy (#1531, #1573). (The pre-#4116 paste was a download to a
        local temp file plus an upload, i.e. two rows.)
        """
        name, dest, source_dir = self.paste_a_file()
        entries = self.queue_entries()
        (entry,) = entries

        # The copy is registered as an upload into the destination session.
        assert entry["direction"] == "upload", entries
        assert entry["percent"] == 100

        # The row names the file the user knows (#1573) — the backend derives
        # `file_name` from the destination path — never an internal temp name.
        assert entry["name"] == name
        assert not entry["name"].startswith("termihub-paste-")

        # The remote path from #1531 (PR #1543) reaches the row: the destination
        # path the file landed at (`.get` so a missing path reads as an
        # assertion, not a KeyError).
        base = source_dir.rstrip("/")
        assert entry.get("path") == f"{base}/{dest}/{name}"

        # #5625: with every transfer completed, the panel gets out of the way — it
        # collapses into the status-bar indicator a moment later. Reopening it
        # from the indicator keeps it open (that finished set collapses once).
        # The collapsed queue is summarised by the status-bar indicator, or by
        # the file browser's line alone while that covers it (#5834).
        self.wait(
            lambda: not self.driver.exists(QUEUE)
            and (
                self.driver.exists(QUEUE_INDICATOR) or self.driver.exists(FILE_BROWSER_SUMMARY)
            ),
            what="the panel to collapse once the transfer completed",
        )
        self.restore_panel()

        # The panel renders the completed row and summarises it.
        assert self.driver.exists(ROW)
        assert self.driver.get_text(ROW_STATUS) == "done"
        assert "1 done" in self.driver.get_text(QUEUE_SUMMARY)

        # A completed row offers Remove only — no pause/cancel/retry.
        assert self.driver.exists(REMOVE)
        assert not self.driver.exists(PAUSE)
        assert not self.driver.exists(CANCEL)

        # The pasted file really landed in the destination directory at full
        # size: the transfer moved bytes, it did not merely emit events. The
        # browser lists it, and the remote shell (still in the source directory)
        # reports its byte size. The listing itself lives in the per-client
        # `file-browser@<clientId>` region now, not in an `appStore` slice, so the
        # size is read where it is authoritative: on the host. `wc -c`, not GNU
        # `stat -c`, so the check also runs on the macOS native sshd (#5421); the
        # arithmetic expansion drops the padding BSD `wc` puts before the count.
        self.wait_for_file_row(name)
        size = self.FILE_MB * 1024 * 1024
        # The queue panel's open/collapse/restore just resized the terminal. On
        # Windows the native sshd's shell is Git Bash (#5422), which loses the
        # first key after a resize (#6078): this line once ran as `cho …`
        # (#6361), so there it is typed again if its output does not show.
        self.run_command_for_output(
            f"echo TQ_SIZE:$(($(wc -c < {dest}/{name}))):",
            f"TQ_SIZE:{size}:",
            msys_after_resize=sys.platform.startswith("win"),
        )

    def test_clear_completed_empties_the_panel_after_a_real_transfer(self):
        """Clear finished drops the settled rows, and the panel unmounts."""
        self.paste_a_file()
        # With every transfer completed the panel collapses a moment later (#5625).
        self.wait(
            lambda: not self.driver.exists(QUEUE),
            what="the panel to collapse once the transfer completed",
        )
        self.restore_panel()

        self.driver.click(CLEAR_FINISHED)

        self.wait(
            lambda: self.queue_entries() == [],
            what="the queue to be cleared of completed rows",
        )
        # Empty queue ⇒ the panel renders nothing at all.
        self.wait(lambda: not self.driver.exists(QUEUE), what="the panel to unmount")


class TestTransferQueuePanel(TransferQueueReads, SystemTest):
    """Per-state panel behaviour, driven deterministically through ``emitEvent``.

    Every event here goes over the **real** Tauri bus, so the app's real
    ``listen`` subscription, ``useTransferEvents`` hook and store fold run — only
    the byte-moving backend is substituted (see the module docstring).
    """

    @pytest.fixture(autouse=True)
    def _clear_queue_between_tests(self):
        """Reset the panel to empty + expanded so each test starts clean.

        The suite shares one app across its tests, and the Transfer Queue
        deliberately *retains* terminal rows, so leftovers would leak between
        tests. `clearCompleted` only drops `completed` rows, so drive every
        leftover row to `completed` first, then clear them in one click.
        """
        yield
        self.restore_panel()
        for entry in self.queue_entries():
            self.emit_progress(
                transferId=entry["id"], phase="done", state="completed", transferred=1000
            )
        if self.queue_entries():
            self.wait(
                lambda: all(e["state"] == "completed" for e in self.queue_entries()),
                what="leftover rows to settle as completed",
            )
            # An all-completed queue auto-collapses the panel (#5625), so clear it
            # through the region rather than racing that collapse to the button.
            self.projection_dispatch_intent("transfer.clearCompleted", {})
            self.wait(lambda: self.queue_entries() == [], what="the queue to empty")
        # Start the next test expanded, even if the panel auto-collapsed.
        self.projection_dispatch_intent("transfer.setMinimized", {"minimized": False})

    # -- helpers ---------------------------------------------------------------
    def emit_progress(self, **overrides) -> None:
        """Fold one ``transfer-progress`` sample into the authoritative region.

        Since #2229 the Transfer Queue is region-authoritative and the backend
        folds the live progress stream at the source (#2387); a frontend
        ``emit_event`` no longer reaches the queue. To drive the panel states this
        suite pins, dispatch the ``transfer.progress`` intent (the same
        ``TransferProgress`` payload the backend fold parses) straight into the
        shared ``transfers`` region, which the region-authoritative panel renders.
        """
        self.projection_dispatch_intent("transfer.progress", {"progress": progress(**overrides)})


    def wait_for_row_state(self, state: str, *, transfer_id: str = "t-1") -> dict:
        return self.wait(
            lambda: next(
                (
                    e
                    for e in self.queue_entries()
                    if e["id"] == transfer_id and e["state"] == state
                ),
                False,
            ),
            what=f"transfer {transfer_id} to be {state}",
        )

    # -- tests -----------------------------------------------------------------
    def test_active_row_shows_rising_percent_and_active_controls(self):
        """A row appears with rising percent and offers Pause + Cancel."""
        assert not self.driver.exists(QUEUE), "suite must start with an empty queue"

        self.emit_progress(transferred=100)  # 10%
        self.wait(lambda: self.driver.exists(ROW), what="the transfer row")

        assert self.driver.exists(QUEUE)
        assert self.driver.get_text(ROW_NAME) == "data.csv"
        assert self.wait_for_row_state("active")["percent"] == 10

        # An active row offers Pause and Cancel — not Resume/Retry/Remove.
        assert self.driver.exists(PAUSE)
        assert self.driver.exists(CANCEL)
        assert not self.driver.exists(RESUME)
        assert not self.driver.exists(RETRY)
        assert not self.driver.exists(REMOVE)

        # Percent rises as the backend reports more bytes.
        self.emit_progress(transferred=550)
        assert self.wait_for_row_state("active")["percent"] == 55
        self.emit_progress(transferred=900)
        self.wait(
            lambda: self.queue_entries()[0]["percent"] == 90,
            what="the row to reach 90%",
        )
        assert "1 transferring" in self.driver.get_text(QUEUE_SUMMARY)

    def test_paused_row_swaps_pause_for_resume(self):
        """`paused` swaps Pause → Resume, keeps Cancel, and Resume goes back."""
        self.emit_progress(transferred=300)
        self.wait_for_row_state("active")

        self.emit_progress(transferred=300, state="paused")
        self.wait_for_row_state("paused")

        assert self.driver.exists(RESUME)
        assert self.driver.exists(CANCEL)
        assert not self.driver.exists(PAUSE)
        assert self.driver.get_text(ROW_STATUS) == "paused"

        # Resume clicks through to the backend (`transfer_resume`), which no-ops
        # for an id it never registered; the row follows the next event.
        self.driver.click(RESUME)
        self.emit_progress(transferred=400, state="active")
        self.wait_for_row_state("active")
        assert self.driver.exists(PAUSE)

    @pytest.mark.smoke
    def test_failed_row_offers_retry_and_remove(self):
        """A `failed` row surfaces its attempt counter, Retry and Remove."""
        self.emit_progress(
            phase="error",
            state="failed",
            message="connection reset",
            attempt=2,
            maxAttempts=3,
        )
        entry = self.wait_for_row_state("failed")

        assert entry["error"] == "connection reset"
        # Copy since #7100: "failed (n/m)" read like a part count.
        assert self.driver.get_text(ROW_STATUS) == "failed after 2 tries"
        assert self.driver.exists(RETRY)
        assert self.driver.exists(REMOVE)
        assert not self.driver.exists(PAUSE)
        assert not self.driver.exists(CANCEL)

    def test_cancel_removes_the_row_when_the_backend_confirms(self):
        """Cancel drives the backend; the row settles on the `cancelled` event."""
        self.emit_progress(transferred=200)
        self.wait_for_row_state("active")

        self.driver.click(CANCEL)

        # The click reaches `transfer_cancel`; the row's state change is owned by
        # the backend's terminal event, exactly as in a real transfer.
        self.emit_progress(transferred=200, phase="cancelled", state="cancelled")
        self.wait_for_row_state("cancelled")

        assert self.driver.get_text(ROW_STATUS) == "cancelled"
        assert self.driver.exists(RETRY)
        assert self.driver.exists(REMOVE)
        # A settled row is retained, not dropped — that is the panel's contract.
        assert self.driver.exists(QUEUE)

    def test_cancel_all_is_shown_only_while_a_row_is_pending(self):
        """Cancel All targets every non-terminal row and hides when none are (#5625)."""
        self.emit_progress(transferId="t-1", transferred=100)
        self.emit_progress(transferId="t-2", fileName="b.bin", transferred=200)
        self.wait_for_queue_size(2)

        # Two pending rows ⇒ Cancel All is shown and enabled.
        assert self.driver.exists(CANCEL_ALL)
        assert self.driver.get_attribute(CANCEL_ALL, "disabled") is None

        # Little copied: no confirm, the rows are cancelled at once (#9599, #9604).
        self.driver.click(CANCEL_ALL)
        assert not self.driver.exists(CANCEL_ALL_CONFIRM)
        for tid in ("t-1", "t-2"):
            self.emit_progress(transferId=tid, phase="cancelled", state="cancelled")
        self.wait(
            lambda: self.entry_states() == ["cancelled", "cancelled"],
            what="both rows to be cancelled",
        )

        # Nothing pending ⇒ Cancel All hides itself; the panel stays (cancelled
        # rows keep it open).
        self.wait(lambda: not self.driver.exists(CANCEL_ALL), what="Cancel All to hide")
        assert self.driver.exists(QUEUE)
        assert not self.driver.exists(CANCEL_ALL_CONFIRM)

    def test_clear_completed_keeps_unfinished_rows(self):
        """Clear finished drops done, failed and cancelled rows, keeps an active one (#8312)."""
        self.emit_progress(transferId="t-1", phase="done", state="completed", transferred=1000)
        self.emit_progress(transferId="t-2", fileName="b.bin", transferred=100)
        self.emit_progress(transferId="t-3", fileName="c.bin", phase="error", state="failed")
        self.emit_progress(transferId="t-4", fileName="d.bin", phase="cancelled", state="cancelled")
        self.wait_for_queue_size(4)

        self.driver.click(CLEAR_FINISHED)

        remaining = self.wait(
            lambda: self.queue_entries() if len(self.queue_entries()) == 1 else False,
            what="the completed row to be cleared",
        )
        assert remaining[0]["id"] == "t-2"
        assert remaining[0]["state"] == "active"
        assert self.driver.exists(QUEUE)

    def test_minimize_collapses_to_the_indicator_and_restores(self):
        """Minimize hides the panel behind the status-bar indicator, which restores it."""
        self.emit_progress(transferred=100)
        self.wait(lambda: self.driver.exists(QUEUE), what="the panel")
        assert not self.driver.exists(QUEUE_INDICATOR)

        self.driver.click(MINIMIZE)

        # Panel gone, indicator up and counting the in-progress transfer.
        self.wait(lambda: self.driver.exists(QUEUE_INDICATOR), what="the minimized indicator")
        assert not self.driver.exists(QUEUE)
        assert "1 transferring" in self.driver.get_text(QUEUE_INDICATOR)

        # The queue keeps folding events while minimized.
        self.emit_progress(phase="done", state="completed", transferred=1000)
        self.wait(
            lambda: "1 done" in self.driver.get_text(QUEUE_INDICATOR),
            what="the indicator to report the finished transfer",
        )

        # Clicking the indicator restores the panel.
        self.driver.click(QUEUE_INDICATOR)
        self.wait(lambda: self.driver.exists(QUEUE), what="the panel to restore")
        assert not self.driver.exists(QUEUE_INDICATOR)
        assert self.driver.get_text(ROW_STATUS) == "done"
