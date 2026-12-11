"""Product run: "Edit N connections…" (#7325, audit U-04).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Bulk edit (#7231) was in no step. Steps, each with a
window capture:

* ``sidebar.bulk-edit.mixed-fields``: the dialog on three SSH connections with
  different usernames and one local shell: Username is empty and marked
  (mixed), and a note names the connection the SSH fields skip;
* ``sidebar.bulk-edit.undo-toast``: after Save, one toast counts the changed
  connections, names the skipped one and offers Undo; Undo puts the stored
  usernames back.

No server is needed: the SSH connections are never connected. The
``test_grade_*`` functions grade fixed values without an app (normal lane).
"""

from __future__ import annotations

from typing import ClassVar

import pytest

from termihub_harness import (
    BulkEditUi,
    ConnectionsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.december_features import (
    MIXED,
    mixed_field_problems,
    skip_note_problems,
    undo_toast_problems,
)
from termihub_harness.ui.bulk_edit import (
    BULK_EDIT_CANCEL,
    BULK_EDIT_DIALOG,
    BULK_EDIT_SKIP_NOTE,
    BULK_EDIT_UNDO,
    BULK_EDIT_UNDO_TOAST,
    BULK_EDIT_USERNAME,
)

USERNAMES = ("root", "deploy", "admin")
NEW_USERNAME = "ops"


# ── app-free grade tests ──────────────────────────────────────────────────
def test_grade_a_mixed_field_is_empty_and_marked():
    labels = ["Username (mixed)", "Jump host", "Icon color"]
    assert mixed_field_problems(labels, "", MIXED) == []


def test_grade_a_mixed_field_showing_one_of_the_values_fails():
    problems = mixed_field_problems(["Username", "Jump host"], "root", "")
    assert len(problems) == 3
    assert any("label" in p for p in problems)
    assert any("'root'" in p for p in problems)
    assert any("placeholder" in p for p in problems)


def test_grade_the_skip_note_names_every_skipped_connection():
    note = "Username and jump host apply to the 3 SSH connections only. “sh” keeps its."
    assert skip_note_problems(note, ["sh"]) == []
    assert skip_note_problems(None, []) == []
    assert skip_note_problems(None, ["sh"]) == ["no note says that sh will be skipped"]
    assert any("'zsh'" in p for p in skip_note_problems(note, ["sh", "zsh"]))
    assert skip_note_problems(note, []) != [], "a note with nothing to skip is a problem"


def test_grade_the_result_toast_counts_names_and_offers_undo():
    text = "Changed 3 connections. “sh” has no username or jump host"
    assert undo_toast_problems(text, changed=3, skipped=["sh"], has_undo=True) == []
    assert undo_toast_problems(None, changed=3, skipped=[], has_undo=False) == [
        "the bulk edit showed no result toast"
    ]
    problems = undo_toast_problems("Saved", changed=3, skipped=["sh"], has_undo=False)
    assert len(problems) == 3


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
class TestProductRunBulkEdit(
    ProductRunUi, BulkEditUi, TabsUi, SidebarUi, ConnectionsUi, SystemTest
):
    phase = "Bulk edit"
    request_timeout = 90.0
    names: ClassVar[list[str]] = []
    shell: ClassVar[str] = ""

    def _labels(self) -> list[str]:
        items = self.driver.measure_element(BULK_EDIT_DIALOG, "text")["items"]
        return [str(item.get("text", "")).strip() for item in items if item.get("visible")]

    def test_10_mixed_fields_and_skip_note(self):
        with self.step(
            "sidebar.bulk-edit.mixed-fields",
            "The bulk edit dialog marks a differing field (mixed) and names what it skips (#7231)",
            expect="the 'Edit 4 connections' dialog: Username empty with a (mixed) "
            "placeholder, and a note that the local shell keeps its settings",
            expect_testid=BULK_EDIT_DIALOG,
        ):
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            names = [unique_name(f"pr-bulk-{i}") for i in range(3)]
            for name, username in zip(names, USERNAMES):
                self.create_ssh_connection(name, host="127.0.0.1", port=22, username=username)
                self.require_stable_connection(name)
            shell = unique_name("pr-bulk-shell")
            self.create_local_connection(shell)
            self.require_stable_connection(shell)
            type(self).names, type(self).shell = names, shell
            self.open_bulk_edit([*names, shell])
            labels = self._labels()
            value = self.driver.get_value(BULK_EDIT_USERNAME)
            placeholder = self.driver.get_attribute(BULK_EDIT_USERNAME, "placeholder")
            note = (
                self.driver.get_text(BULK_EDIT_SKIP_NOTE)
                if self.driver.exists(BULK_EDIT_SKIP_NOTE)
                else None
            )
            self.evidence(f"value {value!r}, placeholder {placeholder!r}; note: {note!r}")
            self.shot()
            problems = mixed_field_problems(labels, value, placeholder)
            problems += skip_note_problems(note, [shell])
            assert not problems, problems

    def test_20_undo_toast(self):
        with self.step(
            "sidebar.bulk-edit.undo-toast",
            "Save shows one toast that counts the change, names the skipped connection "
            "and offers Undo; Undo stores the old usernames again",
            expect="a toast reading 'Changed 3 connections' that names the local shell, "
            "with an Undo button",
            expect_testid=BULK_EDIT_UNDO_TOAST,
        ):
            self.require("sidebar.bulk-edit.mixed-fields")
            names, shell = self.names, self.shell
            if not self.driver.exists(BULK_EDIT_DIALOG):
                self.open_bulk_edit([*names, shell])
            self.driver.type(BULK_EDIT_USERNAME, NEW_USERNAME)
            self.save_bulk_edit()
            self.wait_usernames_on_disk(
                dict.fromkeys(names, NEW_USERNAME), what="the new username on disk"
            )
            self.wait(lambda: self.driver.exists(BULK_EDIT_UNDO_TOAST), what="the result toast")
            text = self.driver.get_text(BULK_EDIT_UNDO_TOAST)
            has_undo = self.driver.exists(BULK_EDIT_UNDO)
            self.evidence(f"toast: {text!r}; Undo: {has_undo}")
            self.shot()
            problems = undo_toast_problems(text, changed=3, skipped=[shell], has_undo=has_undo)
            self.undo_bulk_edit()
            self.wait_usernames_on_disk(
                dict(zip(names, USERNAMES)), what="Undo to store the old usernames"
            )
            self.evidence(f"after Undo, on disk: {self.usernames_on_disk(names)}")
            assert not problems, problems
        if self.driver.exists(BULK_EDIT_DIALOG):
            self.driver.click(BULK_EDIT_CANCEL)
