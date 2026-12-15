"""Machinery tests for the crash guard (#6370). No app, no real crash reports.

The scans run against fake crash-report directories, fake exit codes and fake
app logs in ``tmp_path``; one end-to-end check runs a throwaway pytest session
(with ``--reruns``) in a subprocess to prove the conftest wiring fails a run
whose crash a rerun then hid.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import textwrap
from pathlib import Path
from types import SimpleNamespace

import pytest

from termihub_harness import crash_guard as cg
from termihub_harness import rerun_budget as rb
from termihub_harness import skip_guard as sg
from termihub_harness.artifacts import ARTIFACT_ROOT_ENV
from termihub_harness.crash_evidence import (
    RENDERER_GONE_MARKER,
    classify_exit,
    panic_lines,
    renderer_gone_lines,
    report_pids,
)
from termihub_harness.orchestrator import AppInstance

APP_PID = 4711
NODE = "tests/test_multi_window.py::TestMultiWindow::test_close_policy"
OTHER = "tests/test_multi_window.py::TestMultiWindow::test_other"

#: The POSIX signal numbers below are the host's; a Windows host lacks most of them.
posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX signal numbers")
SIGKILL = 9


# ── Exit codes ───────────────────────────────────────────────────────────────


@posix_only
@pytest.mark.parametrize("system", ["Darwin", "Linux"])
@pytest.mark.parametrize("sig", ["SIGSEGV", "SIGBUS", "SIGABRT", "SIGILL", "SIGFPE", "SIGTRAP"])
def test_a_crash_signal_is_a_crash_on_posix(system, sig):
    code = -int(getattr(signal, sig))
    assert classify_exit(code, system) == f"killed by {sig}"


@pytest.mark.parametrize("system", ["Darwin", "Linux"])
@pytest.mark.parametrize("code", [0, 1, 2, -15, -SIGKILL, None])
def test_a_stop_or_a_plain_exit_is_not_a_crash_on_posix(system, code):
    assert classify_exit(code, system) is None


def test_a_wrapper_reported_signal_is_a_crash():
    assert classify_exit(128 + int(signal.SIGSEGV), "Linux") == "exit code 139 (SIGSEGV)"


@pytest.mark.parametrize("system", ["Darwin", "Linux", "Windows"])
def test_a_rust_panic_exit_is_a_crash_everywhere(system):
    assert classify_exit(101, system) == "exit code 101 (Rust panic)"


@pytest.mark.parametrize(
    "code, expected",
    [
        (0xC0000005, "exit code 0xC0000005 (STATUS_ACCESS_VIOLATION)"),
        (-1073741819, "exit code 0xC0000005 (STATUS_ACCESS_VIOLATION)"),  # signed form
        (0xC0000409, "exit code 0xC0000409 (STATUS_STACK_BUFFER_OVERRUN (fail-fast / abort))"),
        (0xC00000FD, "exit code 0xC00000FD (STATUS_STACK_OVERFLOW)"),
        (0xC0001234, "exit code 0xC0001234 (NTSTATUS error)"),
        (0x80000003, "exit code 0x80000003 (STATUS_BREAKPOINT)"),
        (3, "exit code 3 (abort)"),
    ],
)
def test_windows_crash_codes(code, expected):
    assert classify_exit(code, "Windows") == expected


@pytest.mark.parametrize("code", [0, 1, 2, 0x40010004])
def test_windows_normal_or_terminated_exits_are_not_crashes(code):
    # 1 is what TerminateProcess (the harness's stop) leaves behind.
    assert classify_exit(code, "Windows") is None


# ── Report and log parsing ───────────────────────────────────────────────────


def _ips(path: Path, *, pid: int, responsible: int | None = None, name="termihub") -> Path:
    header = {"app_name": name, "timestamp": "2026-12-04 01:56:10.00 +0000", "bug_type": "309"}
    body = {
        "procName": name,
        "pid": pid,
        "parentPid": 1,
        "responsiblePid": responsible if responsible is not None else pid,
        "exception": {"type": "EXC_BAD_ACCESS", "signal": "SIGSEGV"},
    }
    path.write_text(json.dumps(header) + "\n" + json.dumps(body, indent=2), encoding="utf-8")
    return path


def test_report_pids_reads_an_ips_report(tmp_path):
    report = _ips(tmp_path / "com.apple.WebKit.WebContent-x.ips", pid=5555, responsible=APP_PID)
    assert report_pids(report) == {5555, 1, APP_PID}


def test_report_pids_reads_a_legacy_crash_report(tmp_path):
    report = tmp_path / "termihub_2026.crash"
    report.write_text(
        "Process:               termihub [4711]\n"
        "Path:                  /x/termihub\n"
        "Parent Process:        launchd [1]\n"
        "Responsible:           termihub [4711]\n",
        encoding="utf-8",
    )
    assert report_pids(report) == {APP_PID, 1}


def test_report_pids_of_a_half_written_or_missing_report_is_empty(tmp_path):
    partial = tmp_path / "termihub.ips"
    partial.write_text('{"app_name":"termihub"}\n{"proc', encoding="utf-8")
    assert report_pids(partial) == set()
    assert report_pids(tmp_path / "gone.ips") == set()


def test_panic_lines_find_the_std_and_the_app_hook_lines():
    text = (
        "INFO starting\n"
        "thread 'main' panicked at src/lib.rs:10:5:\n"
        "ERROR termihub_lib::panic: panic at src/x.rs:3: boom\n"
        "INFO a word panic alone is not one\n"
    )
    assert panic_lines(text) == [
        "thread 'main' panicked at src/lib.rs:10:5:",
        "ERROR termihub_lib::panic: panic at src/x.rs:3: boom",
    ]


def test_renderer_gone_lines_find_the_apps_marker_on_every_platform():
    text = (
        "2026-12-04T01:00:00Z ERROR renderer-watch: renderer-process-gone "
        "kind=webview2-render-process-exited window=main reason=crashed exit_code=-1073741819\n"
        "ERROR renderer-watch: renderer-process-gone kind=webkitgtk-web-process-crashed "
        "window=window-2\n"
        "renderer-process-gone kind=wkwebview-web-content-terminated window=main\n"
        "INFO web process terminated on request\n"
        "INFO a renderer-process-gone mention without a kind is not one\n"
    )
    assert renderer_gone_lines(text) == [
        "renderer-process-gone kind=webview2-render-process-exited window=main "
        "reason=crashed exit_code=-1073741819",
        "renderer-process-gone kind=webkitgtk-web-process-crashed window=window-2",
        "renderer-process-gone kind=wkwebview-web-content-terminated window=main",
    ]


def test_the_renderer_gone_marker_matches_the_app():
    # The app writes it in app/src-tauri/src/window/web_content.rs; keep both in step.
    source = Path(__file__).resolve().parents[3] / "app/src-tauri/src/window/web_content.rs"
    assert f'RENDERER_GONE_MARKER: &str = "{RENDERER_GONE_MARKER}";' in source.read_text(
        encoding="utf-8"
    )


# ── The watch ────────────────────────────────────────────────────────────────


class Clock:
    def __init__(self, now: float = 1_000_000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


def _watch(tmp_path, *, system="Darwin", settle=0.0, clock=None) -> cg.Watch:
    clock = clock or Clock()
    reports = tmp_path / "DiagnosticReports"
    reports.mkdir(exist_ok=True)
    return cg.Watch(
        system=system,
        report_dirs=[reports],
        settle=settle,
        artifact_root=tmp_path / "artifacts",
        clock=clock,
        sleep=clock.sleep,
        monotonic=clock,
    )


def _touch(path: Path, when: float) -> None:
    os.utime(path, (when, when))


def _launch(watch: cg.Watch, tmp_path, *, pid=APP_PID, code=None, started=None):
    state = {"code": code}
    log = tmp_path / f"app-{pid}.log"
    log.touch()
    watch.launched(
        pid,
        started=watch.clock() if started is None else started,
        log_path=log,
        crash_dir=tmp_path / f"crash-reports-{pid}",
        poll=lambda: state["code"],
    )
    return state, log


def test_a_crash_exit_during_an_attempt_is_recorded_for_it(tmp_path):
    watch = _watch(tmp_path, system="Linux")
    state, _ = _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    state["code"] = -int(signal.SIGSEGV)
    found = watch.end(NODE, 1)
    assert [(c.nodeid, c.attempt, c.kind, c.pid) for c in found] == [(NODE, 1, "exit", APP_PID)]
    assert "SIGSEGV" in found[0].detail
    # Seen once: a later attempt does not record the same exit again.
    watch.begin(NODE, 2)
    assert watch.end(NODE, 2) == []


def test_a_harness_stop_and_a_deliberate_kill_are_not_crashes(tmp_path):
    watch = _watch(tmp_path, system="Linux")
    _launch(watch, tmp_path, pid=1)
    _launch(watch, tmp_path, pid=2)
    watch.begin(NODE, 1)
    watch.stopping(1, None, intentional=False)  # still running: the harness stops it
    watch.stopping(2, -SIGKILL, intentional=True)  # kill_hard
    assert watch.end(NODE, 1) == []


def test_an_app_that_crashed_before_stop_is_recorded_at_stop(tmp_path):
    watch = _watch(tmp_path, system="Windows")
    _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    watch.stopping(APP_PID, 0xC0000005, intentional=False)
    assert [c.kind for c in watch.end(NODE, 1)] == ["exit"]


def test_panics_in_the_app_log_are_recorded_once(tmp_path):
    watch = _watch(tmp_path, system="Linux")
    _, log = _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    log.write_text("ok\nthread 'tokio-1' panicked at crates/core/src/x.rs:1:1:\nhalf a li", "utf-8")
    first = watch.end(NODE, 1)
    assert [(c.kind, c.detail) for c in first] == [
        ("panic", "thread 'tokio-1' panicked at crates/core/src/x.rs:1:1:")
    ]
    with open(log, "a", encoding="utf-8") as fh:
        fh.write("ne panicked at src/y.rs\n")
    watch.begin(OTHER, 1)
    second = watch.end(OTHER, 1)
    # The line finished later is read whole, once, and owned by the new attempt.
    assert [(c.nodeid, c.detail) for c in second] == [(OTHER, "half a line panicked at src/y.rs")]


def test_a_panic_flood_is_capped(tmp_path):
    watch = _watch(tmp_path, system="Linux")
    _, log = _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    log.write_text("".join(f"thread 'w{i}' panicked at a.rs\n" for i in range(9)), "utf-8")
    found = watch.end(NODE, 1)
    assert len(found) == cg.MAX_PANIC_LINES + 1
    assert found[-1].detail == "4 more panic line(s)"


@pytest.mark.parametrize("system", ["Windows", "Linux", "Darwin"])
def test_a_dead_renderer_in_the_app_log_is_a_crash_of_the_attempt(tmp_path, system):
    watch = _watch(tmp_path, system=system)
    _, log = _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    log.write_text(
        "INFO page loaded\n"
        "ERROR renderer-watch: renderer-process-gone kind=webview2-render-process-exited "
        "window=main reason=crashed\n",
        "utf-8",
    )
    found = watch.end(NODE, 1)
    assert [(c.nodeid, c.attempt, c.kind, c.detail, c.pid) for c in found] == [
        (
            NODE,
            1,
            "renderer-gone",
            "renderer-process-gone kind=webview2-render-process-exited window=main reason=crashed",
            APP_PID,
        )
    ]
    # Read once: the next attempt does not inherit it.
    watch.begin(NODE, 2)
    assert watch.end(NODE, 2) == []


def test_a_renderer_gone_flood_is_capped(tmp_path):
    watch = _watch(tmp_path, system="Linux")
    _, log = _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    log.write_text(
        "".join(
            f"renderer-process-gone kind=webkitgtk-web-process-crashed window=w{i}\n"
            for i in range(7)
        ),
        "utf-8",
    )
    found = watch.end(NODE, 1)
    assert [c.kind for c in found] == ["renderer-gone"] * (cg.MAX_PANIC_LINES + 1)
    assert found[-1].detail == "2 more renderer-gone line(s)"


def test_the_apps_own_crash_report_counts_only_for_its_pid(tmp_path):
    clock = Clock()
    watch = _watch(tmp_path, system="Windows", clock=clock)
    _launch(watch, tmp_path)
    crash_dir = tmp_path / f"crash-reports-{APP_PID}"
    crash_dir.mkdir()
    mine = crash_dir / f"crash-20261204T015610Z-{APP_PID}.txt"
    seeded = crash_dir / "crash-20261204T015610Z-4242.txt"  # a crash-notice grade seeds these
    for path in (mine, seeded):
        path.write_text("termiHub crash report\n", encoding="utf-8")
        _touch(path, clock.now + 1)
    watch.begin(NODE, 1)
    clock.now += 5
    found = watch.end(NODE, 1)
    assert [(c.kind, c.report) for c in found] == [("app-report", str(mine))]
    copy = Path(found[0].copy)
    assert copy.is_file() and copy.parent.name == "attempt-1"


def test_macos_reports_of_the_app_and_its_webcontent_count(tmp_path):
    clock = Clock()
    watch = _watch(tmp_path, clock=clock)
    reports = watch.report_dirs[0]
    _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    clock.now += 10
    app = _ips(reports / "termihub-2026-12-04-015610.ips", pid=APP_PID)
    web = _ips(
        reports / "com.apple.WebKit.WebContent-2026-12-04-015611.ips",
        pid=5555,
        responsible=APP_PID,
        name="com.apple.WebKit.WebContent",
    )
    for path in (app, web):
        _touch(path, clock.now)
    found = watch.end(NODE, 1)
    assert sorted(Path(c.report).name for c in found) == sorted([app.name, web.name])
    assert all(c.kind == "os-report" and c.pid == APP_PID for c in found)
    for crash in found:
        assert Path(crash.copy).read_text(encoding="utf-8") == Path(crash.report).read_text(
            encoding="utf-8"
        )


def test_macos_reports_of_other_processes_or_from_before_launch_are_ignored(tmp_path):
    clock = Clock()
    watch = _watch(tmp_path, clock=clock)
    reports = watch.report_dirs[0]
    _launch(watch, tmp_path)
    other_app = _ips(reports / "termihub-other.ips", pid=9999)  # e.g. a developer's own app
    _touch(other_app, clock.now + 1)
    old = _ips(reports / "termihub-old.ips", pid=APP_PID)
    _touch(old, clock.now - 3600)
    unrelated = _ips(reports / "Safari-x.ips", pid=APP_PID, name="Safari")
    _touch(unrelated, clock.now + 1)
    watch.begin(NODE, 1)
    clock.now += 5
    assert watch.end(NODE, 1) == []
    assert not (tmp_path / "artifacts").exists()  # nothing copied


def test_a_late_macos_report_goes_to_the_attempt_it_happened_in(tmp_path):
    clock = Clock()
    watch = _watch(tmp_path, clock=clock)
    reports = watch.report_dirs[0]
    _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    clock.now += 10
    crashed_at = clock.now
    watch.end(NODE, 1)
    clock.now += 10
    watch.begin(NODE, 2)
    clock.now += 10
    report = _ips(reports / "termihub-late.ips", pid=APP_PID)
    _touch(report, crashed_at)
    found = watch.end(NODE, 2)
    assert [(c.nodeid, c.attempt) for c in found] == [(NODE, 1)]


def test_a_crashed_app_waits_for_its_macos_report(tmp_path):
    clock = Clock()
    watch = _watch(tmp_path, settle=10.0, clock=clock)
    reports = watch.report_dirs[0]
    state, _ = _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    clock.now += 5
    state["code"] = -int(signal.SIGSEGV)
    report = reports / "termihub-settle.ips"
    original_sleep = watch.sleep

    def sleep(seconds):
        original_sleep(seconds)
        if clock.now >= 1_000_000.0 + 7 and not report.exists():
            _ips(report, pid=APP_PID)  # ReportCrash lands it a moment later
            _touch(report, clock.now)

    watch.sleep = sleep
    found = watch.end(NODE, 1)
    assert sorted(c.kind for c in found) == ["exit", "os-report"]


def test_the_settle_wait_is_bounded(tmp_path):
    clock = Clock()
    watch = _watch(tmp_path, settle=10.0, clock=clock)
    state, _ = _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    state["code"] = -int(signal.SIGABRT)
    start = clock.now
    assert [c.kind for c in watch.end(NODE, 1)] == ["exit"]
    assert 10.0 <= clock.now - start <= 11.0


def test_finish_attributes_leftovers_and_returns_everything(tmp_path):
    watch = _watch(tmp_path, system="Linux")
    state, _ = _launch(watch, tmp_path)
    assert watch.finish() == []
    state["code"] = 101
    records = watch.finish()
    assert [(c.nodeid, c.attempt) for c in records] == [(cg.SESSION, 0)]


def test_app_instance_reports_its_own_exit_before_the_harness_kills_it(monkeypatch, tmp_path):
    watch = _watch(tmp_path, system="Linux")
    monkeypatch.setattr(cg, "_WATCH", watch)
    _launch(watch, tmp_path)
    app = object.__new__(AppInstance)
    app._relaunched = None
    app._process = SimpleNamespace(pid=APP_PID, poll=lambda: -int(signal.SIGSEGV))
    app._killed_on_purpose = False
    watch.begin(NODE, 1)
    app._report_stop_to_crash_guard()
    assert [c.kind for c in watch.end(NODE, 1)] == ["exit"]
    _launch(watch, tmp_path, pid=APP_PID + 1)
    app._process = SimpleNamespace(pid=APP_PID + 1, poll=lambda: -SIGKILL)
    app._killed_on_purpose = True
    watch.begin(OTHER, 1)
    app._report_stop_to_crash_guard()
    assert watch.end(OTHER, 1) == []


# ── Verdict and reports ──────────────────────────────────────────────────────


def _crash(nodeid=NODE, attempt=2, **kw):
    fields = {"kind": "os-report", "detail": "crash report termihub-x.ips", "pid": APP_PID}
    fields.update(kw)
    return cg.Crash(nodeid, attempt, **fields)


def test_no_crash_is_ok_and_any_crash_fails_without_an_allowlist():
    assert cg.evaluate("bulk-macos", []).ok
    verdict = cg.evaluate("bulk-macos", [_crash()])
    assert not verdict.ok and verdict.attempts == [(NODE, 2)]


def test_the_summary_names_test_attempt_and_report():
    crash = _crash(report="/r/termihub-x.ips", copy="/a/crashes/t/attempt-2/termihub-x.ips")
    lines = cg.format_summary(cg.evaluate("bulk-macos", [crash]))
    assert lines[0].startswith("crash guard (bulk-macos): FAILED — 1 crash record(s)")
    assert f"- {NODE}  [attempt 2]" in lines
    assert any(
        "/a/crashes/t/attempt-2/termihub-x.ips (from /r/termihub-x.ips)" in line for line in lines
    )
    assert cg.format_summary(cg.evaluate(None, [])) == [
        "crash guard (local): OK — no crash of the app under test"
    ]


def test_crash_records_round_trip_through_json():
    crash = _crash(report="/r", copy="/c")
    assert cg.Crash.from_json(json.loads(json.dumps(crash.to_json()))) == crash


def test_the_gate_reports_in_a_lane_and_stays_quiet_outside_one(tmp_path):
    summary = tmp_path / "summary.md"
    gate = cg.Gate("bulk-macos")
    gate.extend([_crash().to_json()])
    assert not gate.finish().ok
    lines: list[str] = []
    assert gate.report(lines.append, env={"GITHUB_STEP_SUMMARY": str(summary)})
    assert "| Test | Attempt | Evidence | Report |" in summary.read_text(encoding="utf-8")
    quiet = cg.Gate(None)
    quiet.finish()
    assert quiet.report(lines.append, env={}) is False


def test_the_rerun_record_lists_crashes(tmp_path):
    recorder = rb.Recorder()
    rerun = SimpleNamespace(
        nodeid=NODE, outcome="rerun", when="call", longrepr="E x", failed=False, skipped=False
    )
    passed = SimpleNamespace(
        nodeid=NODE, outcome="passed", when="call", longrepr=None, failed=False, skipped=False
    )
    recorder.add_report(rerun)
    recorder.add_report(passed)
    crash = _crash(attempt=1)
    path = rb.write_report(tmp_path / "r.json", "bulk-macos", recorder.sorted(), None, [crash])
    payload = json.loads(path.read_text(encoding="utf-8"))
    assert payload["crashes"] == [crash.to_json()]
    assert payload["tests"][0]["crashes"] == [crash.to_json()]
    lines = rb.format_summary(recorder.sorted(), None, [crash])
    assert f"- {NODE}  [2 attempts, passed, 1 crash record(s)]" in lines


# ── End to end through conftest.py ────────────────────────────────────────────


@pytest.mark.parametrize("crash", [True, False], ids=["crashed-then-passed", "no-crash"])
def test_the_conftest_hook_fails_a_run_whose_crash_a_rerun_hid(tmp_path, crash):
    """A real session with this conftest and ``--reruns 1``: the first attempt's
    app "crashes" (a fake launch whose exit is SIGSEGV), the rerun passes, and
    the run still fails naming the test and attempt 1."""
    harness_root = Path(cg.__file__).resolve().parents[1]
    marker = tmp_path / "attempted"
    test_file = tmp_path / "test_crashy.py"
    test_file.write_text(
        textwrap.dedent(f"""
            import signal
            from pathlib import Path

            from termihub_harness import crash_guard

            MARKER = Path({str(marker)!r})
            CRASH = {crash!r}

            def test_crashy():
                guard = crash_guard.watch()
                guard.report_dirs = []  # never look at real crash reports
                if not MARKER.exists():
                    MARKER.write_text("1")
                    code = -int(signal.SIGSEGV) if CRASH else 0
                    guard.launched(424242, started=0.0, poll=lambda: code)
                    raise AssertionError("app went away")
            """),
        encoding="utf-8",
    )
    lane = "bulk-linux"  # has a rerun budget, so only the guard can red it
    summary = tmp_path / "summary.md"
    # A per-test artifact root, so parallel xdist workers (test_rerun_budget
    # runs a session on bulk-linux too) never share one reruns/bulk-linux.json.
    artifact_root = tmp_path / "artifacts"
    env = {
        **os.environ,
        sg.LANE_ENV: lane,
        "GITHUB_STEP_SUMMARY": str(summary),
        ARTIFACT_ROOT_ENV: str(artifact_root),
    }
    for name in (sg.REQUIRE_FIXTURES_ENV, "PYTEST_XDIST_WORKER"):
        env.pop(name, None)
    artifact = rb.report_path(artifact_root, lane)
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-p",
            "no:cacheprovider",
            "-p",
            "conftest",
            "--rootdir",
            str(harness_root),
            "-c",
            str(harness_root / "pyproject.toml"),
            "--reruns",
            "1",
            str(test_file),
        ],
        cwd=harness_root,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    out = result.stdout + result.stderr
    assert "termihub crash guard (#6370)" in out
    payload = json.loads(artifact.read_text(encoding="utf-8"))
    if crash:
        assert result.returncode == 1, out
        assert f"crash guard ({lane}): FAILED" in out
        assert "::test_crashy  [attempt 1]" in out
        assert "killed by SIGSEGV" in out
        assert "::test_crashy  [2 attempts, passed, 1 crash record(s)]" in out
        assert payload["crashes"][0]["attempt"] == 1
        assert "## Crash guard" in summary.read_text(encoding="utf-8")
    else:
        assert result.returncode == 0, out
        assert f"crash guard ({lane}): OK" in out
        assert payload["crashes"] == []


# ── Expected crashes (#6374) ─────────────────────────────────────────────────

RENDERER_KILL = cg.Expectation(
    "renderer-gone", r"kind=webkitgtk-web-process-crashed window=main(\s|$)", 1
)
GONE_LINE = "renderer-process-gone kind=webkitgtk-web-process-crashed window=main\n"


def _gone(nodeid=NODE, attempt=1, detail=GONE_LINE.strip(), kind="renderer-gone"):
    return cg.Crash(nodeid, attempt, kind, detail, APP_PID)


def test_the_declared_crash_is_marked_expected_and_passes_the_verdict():
    found = [_gone()]
    settled = cg.settle_expected(found, RENDERER_KILL, nodeid=NODE, attempt=1, passed=True)
    assert [c.expected for c in settled] == [True]
    verdict = cg.evaluate("bulk-linux", settled)
    assert verdict.ok and verdict.expected == settled
    lines = cg.format_summary(verdict)
    assert lines[0].startswith("crash guard (bulk-linux): OK")
    assert "1 expected crash record(s), declared by their test:" in lines[1]
    assert "(expected: declared by the test)" in lines[2]


def test_a_declared_crash_that_did_not_happen_fails_a_passing_attempt():
    settled = cg.settle_expected([], RENDERER_KILL, nodeid=NODE, attempt=1, passed=True)
    assert [(c.kind, c.nodeid, c.attempt) for c in settled] == [(cg.MISSING, NODE, 1)]
    assert "declared 1 renderer-gone record(s)" in settled[0].detail
    assert "but 0 happened" in settled[0].detail
    assert not cg.evaluate(None, settled).ok


def test_a_failing_attempt_gets_no_missing_record():
    # Its test failure already says why; it may have stopped before the kill.
    assert cg.settle_expected([], RENDERER_KILL, nodeid=NODE, attempt=1, passed=False) == []
    # A declared crash it did cause (then failed on recovery) is still excused,
    # so a rerun that passes is not failed by the first attempt's planned kill.
    settled = cg.settle_expected([_gone()], RENDERER_KILL, nodeid=NODE, attempt=1, passed=False)
    assert [c.expected for c in settled] == [True]


@pytest.mark.parametrize(
    "other",
    [
        _gone(kind="panic", detail="thread 'main' panicked at src/x.rs"),
        _gone(detail="renderer-process-gone kind=webkitgtk-web-process-crashed window=window-2"),
        _gone(
            detail="renderer-process-gone kind=webkitgtk-web-process-exceeded-memory-limit "
            "window=main"
        ),
        _gone(),  # a second match beyond count=1
    ],
    ids=["other-kind", "other-window", "other-renderer-kind", "beyond-count"],
)
def test_any_other_crash_still_fails_the_run(other):
    settled = cg.settle_expected(
        [_gone(), other], RENDERER_KILL, nodeid=NODE, attempt=1, passed=True
    )
    verdict = cg.evaluate(None, settled)
    assert [c.expected for c in settled] == [True, False]
    assert verdict.crashes == [other] and not verdict.ok


def test_the_expectation_excuses_only_its_own_test_attempt():
    elsewhere = [_gone(nodeid=OTHER), _gone(attempt=2)]
    settled = cg.settle_expected(elsewhere, RENDERER_KILL, nodeid=NODE, attempt=1, passed=True)
    assert [c.expected for c in settled] == [False, False, False]
    assert settled[-1].kind == cg.MISSING


def test_the_watch_applies_the_expectation_at_attempt_end(tmp_path):
    watch = _watch(tmp_path, system="Linux")
    _, log = _launch(watch, tmp_path)
    watch.begin(NODE, 1)
    log.write_text("INFO kill\nERROR renderer-watch: " + GONE_LINE, "utf-8")
    found = watch.end(NODE, 1, expectation=RENDERER_KILL, passed=True)
    assert [(c.kind, c.expected) for c in found] == [("renderer-gone", True)]
    assert watch.records[0].expected
    # The next test has no expectation: the same line there would fail it.
    with open(log, "a", encoding="utf-8") as fh:
        fh.write(GONE_LINE)
    watch.begin(OTHER, 1)
    assert [c.expected for c in watch.end(OTHER, 1)] == [False]


def test_expected_survives_the_worker_hand_off():
    crash = cg.Crash.from_json(_gone().to_json() | {"expected": True})
    assert crash.expected
    assert (
        cg.Crash.from_json({k: v for k, v in _gone().to_json().items() if k != "expected"})
        == _gone()
    )


def test_expected_crashes_do_not_count_as_rerun_crash_records():
    assert rb._crash_counts([_gone(), cg.Crash(NODE, 1, "renderer-gone", "x", expected=True)]) == {
        NODE: 1
    }


@pytest.mark.parametrize(
    ("args", "kwargs", "expected"),
    [
        (
            ("renderer-gone",),
            {"detail": "kind=x", "count": 2},
            cg.Expectation("renderer-gone", "kind=x", 2),
        ),
        (
            (),
            {"kind": "renderer-gone", "detail": "kind=x", "reason": "why"},
            cg.Expectation("renderer-gone", "kind=x", 1),
        ),
    ],
)
def test_the_marker_reads_into_an_expectation(args, kwargs, expected):
    marker = SimpleNamespace(args=args, kwargs=kwargs)
    assert cg.expectation_from_marker(marker) == expected


@pytest.mark.parametrize(
    ("args", "kwargs"),
    [
        (("renderer-gone",), {}),  # no detail: must name the exact crash
        (("renderer-gone",), {"detail": "x", "count": 0}),
        ((), {"detail": "x"}),  # no kind
        (("renderer-gone",), {"detail": "("}),  # bad regex
        (("renderer-gone", "extra"), {"detail": "x"}),
        (("renderer-gone",), {"detail": "x", "allow_all": True}),
    ],
)
def test_a_vague_or_malformed_marker_is_refused(args, kwargs):
    import re

    with pytest.raises((ValueError, re.error)):
        cg.expectation_from_marker(SimpleNamespace(args=args, kwargs=kwargs))


def test_no_marker_means_no_expectation():
    assert cg.expectation_from_marker(None) is None


@pytest.mark.parametrize(
    ("scenario", "rc", "needles"),
    [
        ("declared", 0, ["1 expected crash record(s), declared by their test"]),
        ("missing", 1, [cg.MISSING, "but 0 happened"]),
        ("declared-plus-panic", 1, ["panicked at src/boom.rs"]),
        ("undeclared", 1, ["renderer-gone pid 424242"]),
    ],
)
def test_the_conftest_hook_excuses_only_the_declared_crash(tmp_path, scenario, rc, needles):
    """A real session with this conftest: the test's fake app writes the
    renderer-gone line (or not), and only the declared one is excused."""
    harness_root = Path(cg.__file__).resolve().parents[1]
    test_file = tmp_path / "test_renderer_crashy.py"
    log = tmp_path / "app.log"
    lines = {
        "declared": GONE_LINE,
        "missing": "INFO nothing died\n",
        "declared-plus-panic": GONE_LINE + "thread 'main' panicked at src/boom.rs:1:1:\n",
        "undeclared": GONE_LINE,
    }[scenario]
    mark = (
        ""
        if scenario == "undeclared"
        else "@pytest.mark.expected_crash('renderer-gone', "
        "detail=r'kind=webkitgtk-web-process-crashed window=main', count=1)"
    )
    test_file.write_text(
        textwrap.dedent(f"""
            from pathlib import Path

            import pytest

            from termihub_harness import crash_guard

            LOG = Path({str(log)!r})

            {mark}
            def test_renderer_crashy():
                guard = crash_guard.watch()
                guard.report_dirs = []  # never look at real crash reports
                LOG.write_text("", encoding="utf-8")
                guard.launched(424242, started=0.0, log_path=LOG, poll=lambda: None)
                LOG.write_text({lines!r}, encoding="utf-8")
            """),
        encoding="utf-8",
    )
    lane = "bulk-linux"  # a lane always prints the verdict
    # A per-test artifact root, so parallel xdist workers never share one
    # reruns/bulk-linux.json.
    env = {**os.environ, sg.LANE_ENV: lane, ARTIFACT_ROOT_ENV: str(tmp_path / "artifacts")}
    for name in (sg.REQUIRE_FIXTURES_ENV, "PYTEST_XDIST_WORKER", "GITHUB_STEP_SUMMARY"):
        env.pop(name, None)
    result = _run_session(harness_root, test_file, env)
    out = result.stdout + result.stderr
    assert result.returncode == rc, out
    for needle in needles:
        assert needle in out, out


def _run_session(harness_root: Path, test_file: Path, env: dict) -> subprocess.CompletedProcess:
    return subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-p",
            "no:cacheprovider",
            "-p",
            "conftest",
            "--rootdir",
            str(harness_root),
            "-c",
            str(harness_root / "pyproject.toml"),
            str(test_file),
        ],
        cwd=harness_root,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
