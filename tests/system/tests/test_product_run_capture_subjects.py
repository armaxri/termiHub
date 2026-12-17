"""Every new product-run step names the element its capture shows (#8059), without an app.

Runs in the normal (per-PR) lane. Run ``20261217T111746Z`` sent the UI reviewers
theme contrast captures of Settings > Appearance (no status chip, warning callout
or link on screen) and run-picker captures taken after the picker had closed.
None of those steps named its subject, so the wrong-screen guard (#5857) had
nothing to check. A step names it with ``expect_testid=`` or takes its main
capture with ``self.shot(expect=...)``; the steps written before that are a
per-file baseline (``capture-subject-baseline.json``) that may only shrink.
"""

from __future__ import annotations

import json
from pathlib import Path

from termihub_harness.product_run.capture_guard import subjectless_steps

SYSTEM = Path(__file__).resolve().parents[1]
BASELINE = SYSTEM / "capture-subject-baseline.json"


def _sources() -> list[Path]:
    return sorted(
        [
            *SYSTEM.glob("tests/test_product_run_*.py"),
            *SYSTEM.glob("termihub_harness/product_run/*.py"),
        ]
    )


def _counts() -> dict[str, list[int]]:
    found = {}
    for path in _sources():
        lines = subjectless_steps(path.read_text(encoding="utf-8"))
        if lines:
            found[path.relative_to(SYSTEM).as_posix()] = lines
    return found


# ── the scanner ──────────────────────────────────────────────────────────────
def test_a_step_without_a_subject_is_found():
    source = """
def test_x(self):
    with self.step("themes.dark.status-tint", "Tint", expect="chips"):
        self.set_theme("dark")
"""
    assert subjectless_steps(source) == [3]


def test_expect_testid_names_the_subject():
    source = """
def test_x(self):
    with self.step("a", "A", expect_testid="log-viewer-level-warn"):
        pass
"""
    assert subjectless_steps(source) == []


def test_a_main_capture_with_expect_names_the_subject():
    source = """
def test_x(self):
    with self.step("picker.remembered", "Picker"):
        self.shot(expect="run-targets-dialog")
        self.driver.click("run-targets-cancel")
"""
    assert subjectless_steps(source) == []


def test_a_labelled_capture_does_not_name_the_step_subject():
    # The end capture still runs after the body and shows whatever is left.
    source = """
def test_x(self):
    with self.step("picker.badges", "Badges"):
        self.shot(label="badges", expect="tab-automation-badge-a")
"""
    assert subjectless_steps(source) == [3]


def test_a_step_without_a_capture_needs_no_subject():
    source = """
def test_x(self):
    with self.step("a", "A", screenshot=False):
        pass
"""
    assert subjectless_steps(source) == []


# ── the ratchet ──────────────────────────────────────────────────────────────
def test_no_product_run_step_is_added_without_a_subject():
    baseline: dict[str, int] = json.loads(BASELINE.read_text(encoding="utf-8"))
    over = {
        name: f"{len(lines)} > {baseline.get(name, 0)} (lines {lines})"
        for name, lines in _counts().items()
        if len(lines) > baseline.get(name, 0)
    }
    assert not over, (
        "product-run steps whose capture names no subject: give each new step "
        "expect_testid=<the element its screenshot is about> (or take its main "
        f"capture with self.shot(expect=...)): {over}"
    )


def test_the_baseline_only_shrinks():
    baseline: dict[str, int] = json.loads(BASELINE.read_text(encoding="utf-8"))
    counts = {name: len(lines) for name, lines in _counts().items()}
    stale = {
        name: f"baseline {allowed}, now {counts.get(name, 0)}"
        for name, allowed in baseline.items()
        if counts.get(name, 0) < allowed
    }
    assert not stale, f"lower these entries in {BASELINE.name} (delete a 0): {stale}"
