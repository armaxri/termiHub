"""Product run: the two-pane transfer view (#7325, audit U-04).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). The transfer view is the app's main two-pane transfer
surface and had never been in a run. Steps, each with a window capture:

* ``files.transfer-view.empty``: opened from the command palette with no
  remote session, the remote pane says how to get one and offers it, and the
  local pane already lists;
* ``files.transfer-view.paired``: opened for an SSH session on the run's
  native sshd, both panes list their folder side by side;
* ``files.transfer-view.conflict``: copying a file onto a name that exists on
  the remote asks the file browser's shared conflict question (#8039), naming
  the file, with Replace, Keep both and Skip; Skip leaves the remote file as
  it was (read back from the host's disk);
* ``files.transfer-view.narrow``: at 800x600 both panes stay inside the window
  and wide enough to read.

Nothing is written outside the run directory: the remote scratch folder lives
in the fixture's state dir, the local one in the run dir. The ``test_grade_*``
functions grade fixed values without an app (normal lane).
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import ClassVar, Optional

import pytest

from termihub_harness import (
    SSH_HOST,
    ConnectionsUi,
    FilesUi,
    PasswordPromptUi,
    SftpUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    TransferPaneUi,
    transfer_pane_row_testid,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.december_features import (
    NARROW_WINDOW,
    conflict_prompt_problems,
    empty_remote_problems,
    idle_copy_arrow_problems,
    pane_fit_problems,
)
from termihub_harness.product_run.ssh_steps import SshPhaseUi

VIEW = "transfer-view"
NO_REMOTE = "transfer-view-no-remote"
REMOTE_PICKER = "transfer-view-remote-picker"
CONNECT_REMOTE = "transfer-view-connect-remote"
CONNECT_LIST = "transfer-view-connect-list"
NEW_CONNECTION = "transfer-view-new-connection"
COPY_TO_REMOTE = "transfer-view-copy-to-remote"
COPY_TO_LOCAL = "transfer-view-copy-to-local"
# The file browser's shared conflict dialog (#8039).
REPLACE_DIALOG = "file-move-conflict-dialog"
REPLACE_CONFIRM = "file-move-conflict-confirm"
REPLACE_KEEP_BOTH = "file-move-conflict-alternate"
REPLACE_SKIP = "file-move-conflict-cancel"
OPEN_TRANSFER_VIEW = "file-browser-open-transfer-view"
PALETTE_INPUT = "command-palette-input"
PALETTE_ITEM = "command-palette-item-command:open-transfer-view"
NORMAL_WINDOW = (1280, 800)
CONFLICT_FILE = "report.txt"


# ── app-free grade tests ──────────────────────────────────────────────────
def _rect(x: float, width: float, y: float = 80.0, height: float = 400.0) -> dict[str, float]:
    return {"x": x, "y": y, "width": width, "height": height}


def test_grade_two_panes_side_by_side_in_the_window_pass():
    view = _rect(48.0, 752.0)
    assert pane_fit_problems(view, _rect(48.0, 360.0), _rect(440.0, 360.0), (800.0, 600.0)) == []


def test_grade_a_pane_pushed_out_of_a_narrow_window_fails():
    problems = pane_fit_problems(
        _rect(48.0, 900.0), _rect(48.0, 440.0), _rect(500.0, 440.0), (800.0, 600.0)
    )
    assert any("remote pane" in p and "leaves the 800px window" in p for p in problems)
    assert any("the view is 900px wide" in p for p in problems)


def test_grade_a_squeezed_or_overlapping_pane_fails():
    problems = pane_fit_problems(
        _rect(0.0, 800.0), _rect(0.0, 600.0), _rect(580.0, 120.0), (800.0, 600.0)
    )
    assert any("remote pane is 120px wide" in p for p in problems)
    assert any("overlap" in p for p in problems)


def test_grade_panes_stacked_below_each_other_do_not_count_as_overlapping():
    stacked = pane_fit_problems(
        _rect(0.0, 800.0), _rect(0.0, 780.0, 60.0, 200.0), _rect(0.0, 780.0, 270.0, 200.0),
        (800.0, 600.0),
    )
    assert stacked == []


def test_grade_a_pane_below_the_window_fails():
    problems = pane_fit_problems(
        _rect(0.0, 800.0), _rect(0.0, 380.0, 80.0, 700.0), _rect(400.0, 380.0), (800.0, 600.0)
    )
    assert any("below the window" in p for p in problems)


def test_grade_the_empty_remote_says_what_to_do():
    notice = "Open an SSH, SFTP, FTP, Docker or agent connection to browse it here."
    assert empty_remote_problems(notice, local_rows=4, has_action=True) == []
    problems = empty_remote_problems(None, local_rows=0, has_action=False)
    assert len(problems) == 3


def test_grade_idle_copy_arrows_are_off_and_say_why():
    assert idle_copy_arrow_problems({"→": (True, "reason-1")}) == []
    problems = idle_copy_arrow_problems({"→": (False, None), "←": (True, None)})
    assert problems == [
        "the → arrow is enabled with nothing to copy to",
        "the ← arrow is off but does not say why",
    ]


def test_grade_the_conflict_prompt_names_the_file_and_can_be_cancelled():
    message = '“report.txt” already exists in /home/u/pr-transfer. Replace it or keep both?'
    assert conflict_prompt_problems(message, "report.txt", has_replace=True, has_cancel=True) == []
    # The shared question also keeps both copies (#8039).
    assert conflict_prompt_problems(
        message, "report.txt", has_replace=True, has_cancel=True, has_keep_both=False
    ) == ["the prompt has no Keep both"]
    assert conflict_prompt_problems(None, "report.txt", has_replace=False, has_cancel=False) == [
        "copying 'report.txt' onto an existing file asked nothing"
    ]
    problems = conflict_prompt_problems("Replace?", "report.txt", has_replace=False, has_cancel=False)
    assert len(problems) == 3


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
@pytest.mark.skipif(sys.platform.startswith("win"), reason="the run's sshd is POSIX-only")
class TestProductRunTransferView(
    ProductRunUi,
    SshPhaseUi,
    TransferPaneUi,
    FilesUi,
    SftpUi,
    TerminalUi,
    TabsUi,
    SidebarUi,
    ConnectionsUi,
    PasswordPromptUi,
    SystemTest,
):
    phase = "Transfer view"
    request_timeout = 90.0
    remote_root: ClassVar[Path]
    local_root: ClassVar[Path]

    def reset_before_rerun(self) -> None:
        self.driver.resize_window(*NORMAL_WINDOW)

    def _pane_path(self, side: str) -> str:
        bar = f"transfer-pane-{side}-current-path"
        return (self.driver.get_attribute(bar, "data-path") or "") if self.driver.exists(bar) else ""

    def _pane_rect(self, side: str) -> dict:
        return self.driver.measure_element(f"transfer-pane-{side}")["rect"]

    def _local_rows(self) -> int:
        items = self.driver.measure_element("transfer-pane-local-list", "text")["items"]
        return len([i for i in items if i.get("visible")])

    def _point_pane(self, side: str, target: Path) -> None:
        """Type ``target`` into a pane's path editor (its current crumb opens it)."""
        # A pane lists its start folder on its own after the view opens, so wait
        # for that folder's crumb rather than read the bar once (a read before
        # the listing finds no crumb, and the space after the crumbs is 0px).

        def leaf_crumb() -> str | None:
            raw = self._pane_path(side)
            if not raw:
                return None
            shown = raw.replace("\\", "/").rstrip("/")
            leaf = f"transfer-pane-{side}-crumb-{shown.rsplit('/', 1)[-1] or '/'}"
            return leaf if self.driver.exists(leaf) else None

        self.driver.click(self.wait(leaf_crumb, what=f"the {side} pane's current-folder crumb"))
        field = f"transfer-pane-{side}-path-input"
        self.wait(lambda: self.driver.exists(field), what=f"the {side} pane's path editor")
        self.driver.type(field, str(target).replace("\\", "/"))
        self.driver.press_key("Enter", field)
        self.wait(
            lambda: target.name in self._pane_path(side),
            what=f"the {side} pane to enter {target.name}",
        )

    def _is_disabled(self, testid: str) -> bool:
        # Natively disabled, or off with a reason (aria-disabled, #9023).
        return (
            self.driver.get_attribute(testid, "disabled") is not None
            or self.driver.get_attribute(testid, "aria-disabled") == "true"
        )

    def _dialog_text(self) -> Optional[str]:
        if not self.driver.exists(REPLACE_DIALOG):
            return None
        items = self.driver.measure_element(REPLACE_DIALOG, "text")["items"]
        return " ".join(str(i.get("text", "")).strip() for i in items if i.get("visible"))

    def test_10_empty(self):
        with self.step(
            "files.transfer-view.empty",
            "Opened with no remote session, the transfer view says how to get one",
            expect="the two-pane view: the local pane listing a folder, the remote pane "
            "with one line of guidance and a control to pick or connect a remote",
            expect_testid=NO_REMOTE,
        ):
            self.close_all_tabs()
            local = self.recorder.run_dir / "transfer-view" / "local"
            local.mkdir(parents=True, exist_ok=True)
            (local / CONFLICT_FILE).write_text("the local copy\n", encoding="utf-8")
            (local / "notes.md").write_text("# notes\n", encoding="utf-8")
            type(self).local_root = local
            mac = sys.platform == "darwin"
            self.driver.press_key("p", meta=mac, ctrl=not mac, shift=not mac)
            self.wait(lambda: self.driver.exists(PALETTE_INPUT), what="the command palette")
            self.driver.type(PALETTE_INPUT, "Open transfer view")
            self.wait(lambda: self.driver.exists(PALETTE_ITEM), what="the palette entry")
            self.driver.click(PALETTE_ITEM)
            self.wait(lambda: self.driver.exists(VIEW), what="the transfer view")
            self.wait(lambda: self.driver.exists(NO_REMOTE), what="the empty remote pane")
            self._point_pane("local", local)
            self.wait_for_transfer_pane_row("local", CONFLICT_FILE)
            self.clear_transfer_pane_filter("local")
            notice = self.driver.get_text(NO_REMOTE)
            # A disabled picker offers nothing to click (#7547).
            actions = [
                t
                for t in (REMOTE_PICKER, CONNECT_REMOTE, CONNECT_LIST, NEW_CONNECTION)
                if self.driver.exists(t)
                and not (t == REMOTE_PICKER and self._is_disabled(REMOTE_PICKER))
            ]
            arrows = {
                name: (self._is_disabled(tid), self.driver.get_attribute(tid, "aria-describedby"))
                for name, tid in (("→", COPY_TO_REMOTE), ("←", COPY_TO_LOCAL))
            }
            rows = self._local_rows()
            self.evidence(
                f"notice: {notice!r}; actions: {actions}; arrows: {arrows}; local rows: {rows}"
            )
            problems = empty_remote_problems(notice, local_rows=rows, has_action=bool(actions))
            problems += idle_copy_arrow_problems(arrows)
            assert not problems, problems
        self.close_all_tabs()

    def test_20_paired(self):
        with self.step(
            "files.transfer-view.paired",
            "Opened for an SSH session, both panes list their folder side by side",
            expect="the transfer view with the run's local folder on the left and the "
            "remote scratch folder (report.txt, archive) on the right",
            expect_testid=VIEW,
        ):
            self.require("files.transfer-view.empty")
            native = self.need_native()
            root = (native.session_home or Path(native.target.state_dir)) / "pr-transfer"
            (root / "archive").mkdir(parents=True, exist_ok=True)
            (root / CONFLICT_FILE).write_text("the remote copy\n", encoding="utf-8")
            type(self).remote_root = root
            name = unique_name("pr-transfer")
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                name, host=SSH_HOST, port=native.target.port, username=native.target.username,
                auth_method="key", key_path=str(native.client_key), connect=True,
            )
            self.accept_all_hostkeys(timeout=15.0)
            tab_id = self.tab_id_of(name)
            self.wait_connected(tab_id)
            # Into the scratch folder before any browser opens: never list the real home.
            self.run_command(f"cd '{root}'")
            self.echo_round_trip(tab_id, "PR_TRANSFER_CD_OK")
            self.connect_sftp_browser()
            self.wait_for_path_contains("pr-transfer")
            self.invoke_file_browser_action(OPEN_TRANSFER_VIEW)
            self.wait(lambda: self.driver.exists(VIEW), what="the transfer view")
            self.wait(
                lambda: root.name in self._pane_path("remote"),
                what="the remote pane to list the scratch folder",
            )
            self._point_pane("local", self.local_root)
            self.wait_for_transfer_pane_row("local", CONFLICT_FILE)
            self.clear_transfer_pane_filter("local")
            self.wait_for_transfer_pane_row("remote", CONFLICT_FILE)
            self.clear_transfer_pane_filter("remote")
            size = self._view_size() or NORMAL_WINDOW
            local, remote = self._pane_rect("local"), self._pane_rect("remote")
            self.evidence(
                f"local {self._pane_path('local')} ({local['width']:.0f}px), "
                f"remote {self._pane_path('remote')} ({remote['width']:.0f}px)"
            )
            problems = pane_fit_problems(
                self.driver.measure_element(VIEW)["rect"], local, remote, size
            )
            assert not problems, problems

    def test_30_conflict(self):
        with self.step(
            "files.transfer-view.conflict",
            "Copying a file onto a name that exists on the remote asks first and names it",
            expect="a 'Copy and replace?' prompt naming report.txt and its whole folder "
            "(wrapped, no sideways scrollbar), with Skip, Keep both and Copy and replace",
            expect_testid=REPLACE_DIALOG,
        ):
            self.require("files.transfer-view.paired")
            self.driver.click(transfer_pane_row_testid("local", CONFLICT_FILE))
            self.wait(
                lambda: not self._is_disabled(COPY_TO_REMOTE),
                what="the → button to enable for the selection",
            )
            self.driver.click(COPY_TO_REMOTE)
            self.wait(lambda: self.driver.exists(REPLACE_CONFIRM), what="the replace prompt")
            message = self._dialog_text()
            self.evidence(f"prompt: {message!r}")
            self.shot()
            problems = conflict_prompt_problems(
                message,
                CONFLICT_FILE,
                has_replace=self.driver.exists(REPLACE_CONFIRM),
                has_cancel=self.driver.exists(REPLACE_SKIP),
                has_keep_both=self.driver.exists(REPLACE_KEEP_BOTH),
            )
            self.driver.click(REPLACE_SKIP)
            self.wait(lambda: not self.driver.exists(REPLACE_CONFIRM), what="the prompt to close")
            kept = (self.remote_root / CONFLICT_FILE).read_text(encoding="utf-8")
            self.evidence(f"remote file after Skip: {kept!r}")
            if kept != "the remote copy\n":
                problems.append(f"Skip still replaced the remote file: {kept!r}")
            assert not problems, problems

    def test_40_narrow(self):
        with self.step(
            "files.transfer-view.narrow",
            "At 800x600 both panes stay inside the window and wide enough to read",
            expect="the transfer view in an 800x600 window: both panes visible with "
            "their file names readable, nothing cut off at the right edge",
            expect_testid=VIEW,
        ):
            self.require("files.transfer-view.paired")
            self.driver.resize_window(*NARROW_WINDOW)
            try:
                size = self.wait(
                    lambda: (lambda s: s if s and s[0] <= NARROW_WINDOW[0] + 1 else None)(
                        self._view_size()
                    ),
                    what="the window to be 800 wide",
                )
                local, remote = self._pane_rect("local"), self._pane_rect("remote")
                self.evidence(
                    f"window {size[0]:.0f}x{size[1]:.0f}; local {local['width']:.0f}px at "
                    f"x={local['x']:.0f}, remote {remote['width']:.0f}px at x={remote['x']:.0f}"
                )
                self.shot()
                problems = pane_fit_problems(
                    self.driver.measure_element(VIEW)["rect"], local, remote, size
                )
            finally:
                self.driver.resize_window(*NORMAL_WINDOW)
            assert not problems, problems
        self.close_all_tabs()
