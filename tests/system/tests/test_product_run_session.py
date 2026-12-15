"""The product run's hands-on session preset without an app (#7639).

Runs in the normal (per-PR) lane: the session selection, the host check, the
``hands_on`` tags on the real suites (by collecting them) and the page prompter
that puts the guided-manual prompts on the progress page.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Optional

import pytest

from termihub_harness.product_run import Recorder
from termihub_harness.product_run.session import (
    GUIDED_PHASE,
    SESSION_ENV,
    PagePrompter,
    marker_sessions,
    parse_session,
    session_from_env,
    session_host_problem,
    session_selects,
)

SYSTEM_DIR = Path(__file__).resolve().parents[1]
SKIP_NOTE = "no second device"  # unbound: the note this test answers with, not app text


# ── parsing and the host check ───────────────────────────────────────────────
def test_parse_session_accepts_the_three_devices():
    assert [parse_session(s) for s in ("mac", " Windows ", "PI")] == ["mac", "windows", "pi"]
    with pytest.raises(ValueError, match="mac, windows, pi"):
        parse_session("linux")


def test_session_from_env():
    assert session_from_env({}) is None
    assert session_from_env({SESSION_ENV: ""}) is None
    assert session_from_env({SESSION_ENV: "pi"}) == "pi"
    with pytest.raises(ValueError):
        session_from_env({SESSION_ENV: "ipad"})


def test_marker_sessions_needs_known_names():
    assert marker_sessions(("mac", "pi")) == ("mac", "pi")
    with pytest.raises(ValueError, match="at least one"):
        marker_sessions(())
    with pytest.raises(ValueError):
        marker_sessions(("macos",))


@pytest.mark.parametrize(
    "session, platform, ok",
    [
        ("mac", "macos", True),
        ("mac", "windows", False),
        ("windows", "windows", True),
        ("windows", "linux", False),
        ("pi", "macos", True),
        ("pi", "linux", True),
        ("pi", "windows", False),
    ],
)
def test_session_host_problem(session, platform, ok):
    problem = session_host_problem(session, platform)
    assert (problem is None) is ok
    if problem:
        assert session in problem and platform in problem


# ── selection ────────────────────────────────────────────────────────────────
def test_a_hands_on_tag_decides():
    assert session_selects("mac", product_run=True, manual=False, hands_on=("mac",))
    assert not session_selects("pi", product_run=True, manual=False, hands_on=("mac",))
    # A tagged guided test runs only in the sessions it names, whatever its platform.
    assert session_selects("pi", product_run=False, manual=True, hands_on=("pi",))
    assert not session_selects(
        "mac", product_run=False, manual=True, hands_on=("pi",), manual_platforms=["macos"]
    )


def test_untagged_product_run_tests_are_automated_and_left_out():
    for session in ("mac", "windows", "pi"):
        assert not session_selects(session, product_run=True, manual=False, hands_on=None)


def test_untagged_guided_tests_follow_their_platform():
    def picks(session: str, platforms: Optional[list[str]]) -> bool:
        return session_selects(
            session, product_run=False, manual=True, hands_on=None, manual_platforms=platforms
        )

    assert picks("mac", ["macos"]) and not picks("windows", ["macos"])
    assert picks("windows", ["macos", "windows"])
    assert picks("mac", None) and picks("windows", ["all"])
    assert not picks("mac", ["linux"])
    # The Pi session has no platform of its own: only tagged tests.
    assert not picks("pi", None)


def test_ordinary_tests_are_never_selected():
    assert not session_selects("mac", product_run=False, manual=False, hands_on=None)


# ── the page prompter ────────────────────────────────────────────────────────
def _recorder(tmp_path: Path) -> Recorder:
    rec = Recorder(tmp_path / "run", clock=lambda: "2026-12-15T00:00:00Z")
    rec.start(run_id="run", inputs={}, profile={})
    return rec


def _answer_next(rec: Recorder, answer: dict) -> threading.Thread:
    """Answer the next open prompt like the page's buttons do."""

    def run() -> None:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            ask = rec.load().get("human") if rec.status_path.is_file() else None
            if ask:
                (rec.human_dir / f"{ask['token']}.json").write_text(
                    json.dumps(answer), encoding="utf-8"
                )
                return
            time.sleep(0.02)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


def _prompter(rec: Recorder, **kw) -> PagePrompter:
    return PagePrompter(rec, "tests/test_guided_x.py::TestX::test_y", timeout=5, **kw)


def _step(rec: Recorder, step_id: str) -> dict:
    return next(s for s in rec.load()["steps"] if s["id"] == step_id)


def test_done_passes_the_step_graded_by_the_human(tmp_path):
    rec = _recorder(tmp_path)
    prompter = _prompter(rec)
    _answer_next(rec, {"result": "done"})
    result = prompter.step("Press F5", "the key reaches the program")
    assert (result.status, result.note) == ("pass", None)
    step = _step(rec, "manual.TestX.test_y.1")
    assert step["phase"] == GUIDED_PHASE and step["title"] == "Press F5"
    assert step["expect"] == "the key reaches the program"
    assert step["node"] == "tests/test_guided_x.py::TestX::test_y"
    assert (step["status"], step["graded_by"]) == ("pass", "human")


def test_failed_and_skipped_answers_keep_the_note(tmp_path):
    rec = _recorder(tmp_path)
    prompter = _prompter(rec)
    _answer_next(rec, {"result": "failed", "note": "nothing happened"})
    assert prompter.step("a", "b").status == "fail"
    assert _step(rec, "manual.TestX.test_y.1")["reason"] == "nothing happened"
    _answer_next(rec, {"result": "skip", "note": SKIP_NOTE})
    result = prompter.step("c", "d")
    assert (result.status, result.note) == ("skip", SKIP_NOTE)
    assert _step(rec, "manual.TestX.test_y.2")["status"] == "not-tested"
    # manual_step_optional asks for the reason after a skip: the page note.
    assert prompter.reason("why not tested?", "default") == SKIP_NOTE


def test_confirm_is_yes_only_on_done(tmp_path):
    rec = _recorder(tmp_path)
    prompter = _prompter(rec)
    _answer_next(rec, {"result": "done"})
    assert prompter.confirm("Did the window open?") is True
    _answer_next(rec, {"result": "failed"})
    assert prompter.confirm("Did it close?") is False
    assert prompter.reason("why?", "fallback") == "fallback"


def test_no_answer_is_not_tested(tmp_path):
    rec = _recorder(tmp_path)
    prompter = PagePrompter(rec, "t.py::test_z", timeout=0.1)
    result = prompter.step("unplug", "it reconnects")
    assert result.status == "skip" and "no answer" in (result.note or "")
    assert _step(rec, "manual.test_z.1")["status"] == "not-tested"
    assert rec.load()["human"] is None


def test_unattended_never_asks(tmp_path):
    rec = _recorder(tmp_path)
    notified: list[str] = []
    prompter = _prompter(rec, unattended=True, notify=lambda t, m: notified.append(m))
    assert prompter.step("a", "b").status == "skip"
    assert not list(rec.human_dir.iterdir()) and not notified
    assert _step(rec, "manual.TestX.test_y.1")["reason"] == "needs a human; unattended run"


def test_the_prompter_starts_the_run_record_and_notifies(tmp_path):
    rec = Recorder(tmp_path / "fresh")
    started: list[bool] = []
    notified: list[str] = []

    def start() -> None:
        started.append(True)
        rec.start(run_id="fresh", inputs={}, profile={})

    prompter = _prompter(rec, start=start, notify=lambda t, m: notified.append(m))
    _answer_next(rec, {"result": "done"})
    assert prompter.step("Look", "it shows").status == "pass"
    assert started == [True] and notified == ["Look"]


# ── the tags on the real suites ──────────────────────────────────────────────
def _collect(session: str, platform: str) -> list[str]:
    """Node ids a ``--session`` run would select (collection only, no app)."""
    env = {**os.environ, SESSION_ENV: session}
    env.pop("PYTEST_CURRENT_TEST", None)
    env.pop("PYTEST_ADDOPTS", None)
    proc = subprocess.run(
        [
            sys.executable, "-m", "pytest", "--collect-only", "-q", "-p", "no:cacheprovider",
            "--product-run", "--manual-platform", platform, "-m", "product_run or manual",
        ],
        cwd=SYSTEM_DIR, env=env, capture_output=True, text=True, timeout=300,
    )
    if "runs on" in proc.stdout + proc.stderr:
        pytest.skip(f"the {session} session cannot be collected on this host")
    assert proc.returncode == 0, proc.stdout[-2000:] + proc.stderr[-2000:]
    return [line for line in proc.stdout.splitlines() if "::" in line]


@pytest.mark.skipif(sys.platform == "win32", reason="the mac/pi sessions run on macOS or Linux")
def test_the_pi_session_collects_only_pi_tests():
    nodes = _collect("pi", "linux" if sys.platform.startswith("linux") else "macos")
    assert any("test_product_run_raspberry_pi.py::" in n for n in nodes), nodes
    assert any(n.endswith("test_08_raspberry_pi") for n in nodes), nodes
    assert any("test_real_host_agent_deploy_shell_and_persistent_reattach" in n for n in nodes)
    assert not any("test_product_run_creds.py" in n for n in nodes), nodes
    assert not any("test_guided_" in n for n in nodes), nodes


@pytest.mark.skipif(sys.platform != "darwin", reason="the mac session runs on macOS")
def test_the_mac_session_collects_human_hardware_and_guided_tests():
    nodes = _collect("mac", "macos")
    names = "\n".join(nodes)
    for want in (
        "test_product_run_creds.py::",
        "test_product_run_touchid_note.py::TestProductRunTouchIdNote::test_20",
        "test_product_run_serial_telnet.py::TestProductRunSerial::test_20_physical_adapter",
        "test_product_run_desktop.py::TestProductRunRemoteDesktop::test_04_real_hosts",
        "test_product_run.py::TestProductRunChecklist::test_00_fresh_profile",
        "test_product_run.py::TestProductRunChecklist::test_02_credential_chooser",
        "test_guided_",
    ):
        assert want in names, want
    # Automated-only suites stay out; so do the Pi's and other platforms' tests.
    assert "test_product_run_files.py" not in names
    assert "test_product_run_raspberry_pi.py" not in names
    assert "test_windows_agent_docker_container_session" not in names
