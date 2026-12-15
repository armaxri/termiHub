"""Unit tests for reading the app's ``boot-phase`` lines (#6427)."""

from __future__ import annotations

import re

import pytest

from termihub_harness import boot_phases, webview_warmup
from termihub_harness.boot_phases import Phase
from termihub_harness.orchestrator import REPO_ROOT

WORKFLOW = REPO_ROOT / ".github" / "workflows" / "system-integration.yml"

#: The two lines a stalled cold Windows launch left (run 45843794373), plus the
#: phase line the app now writes before building its main window.
STALLED_LOG = (
    "\x1b[2m2026-11-26T15:18:31.060832Z\x1b[0m \x1b[32m INFO\x1b[0m termihub_lib: "
    "termiHub starting version=\"0.1.0\" pid=6208\n"
    "\x1b[2m2026-11-26T15:18:31.062739Z\x1b[0m \x1b[32m INFO\x1b[0m "
    "termihub_lib::boot::builder: Test bridge WebSocket transport enabled\n"
    "2026-11-26T15:18:31.063Z  INFO boot-phase: boot-phase main-window-create +3ms: "
    "building the main window and its webview (webview 131.0.2903.112)\n"
)

FULL_LOG = STALLED_LOG + (
    "x INFO boot-phase: boot-phase setup +5210ms: main window and webview created\n"
    "x INFO boot-phase: boot-phase setup-done +5400ms: setup() finished\n"
    "x INFO boot-phase: boot-phase page-load-started +5480ms: started loading\n"
    "x INFO boot-phase: boot-phase page-load-finished +6120ms: finished loading\n"
)


def test_parse_reads_names_and_milliseconds_through_ansi_colour():
    assert boot_phases.parse(FULL_LOG) == [
        Phase("main-window-create", 3),
        Phase("setup", 5210),
        Phase("setup-done", 5400),
        Phase("page-load-started", 5480),
        Phase("page-load-finished", 6120),
    ]


def test_parse_keeps_only_the_last_run_of_an_appended_log():
    restarted = FULL_LOG + "y INFO boot-phase: boot-phase main-window-create +4ms: again\n"
    assert boot_phases.parse(restarted) == [Phase("main-window-create", 4)]


def test_a_launch_stuck_after_main_window_create_names_the_webview_runtime():
    text = boot_phases.describe_stall(STALLED_LOG)
    assert text.startswith("last boot phase: main-window-create at +0.0s")
    assert "WebView2 runtime starting its browser process" in text


@pytest.mark.parametrize(
    ("last", "expected"),
    [
        ("setup", "setup() phases"),
        ("setup-done", "never started loading the frontend"),
        ("page-load-started", "renderer never finished the navigation"),
        ("page-load-finished", "bridge client never dialled out"),
    ],
)
def test_each_phase_names_the_layer_after_it(last, expected):
    log = f"boot-phase main-window-create +1ms: x\nboot-phase {last} +2000ms: y\n"
    assert expected in boot_phases.describe_stall(log)


def test_no_phase_line_says_the_app_stopped_before_its_main_window():
    assert boot_phases.describe_stall("termiHub starting\n") == boot_phases.NO_PHASE


def test_timeline_shows_the_gap_between_phases():
    assert boot_phases.timeline([Phase("main-window-create", 3), Phase("setup", 5210)]) == (
        "main-window-create +0.0s, setup +5.2s (gap 5.2s)"
    )


def test_every_rust_phase_has_a_stall_explanation():
    # Mirrors `BootPhase::ALL` in app/src-tauri/src/boot/startup_phases.rs.
    assert list(boot_phases.STALLED_AFTER) == [
        "main-window-create",
        "setup",
        "setup-done",
        "page-load-started",
        "page-load-finished",
    ]


def test_warmup_report_line_carries_the_measured_time_and_budget():
    assert webview_warmup.report_line(37.42, 120.0) == (
        "[webview-warmup] first app launch connected after 37.4s (budget 120s)"
    )


def test_warmup_rejects_a_non_positive_budget():
    with pytest.raises(SystemExit) as exc:
        webview_warmup.main(["--budget", "0"])
    assert exc.value.code == 2


def test_warmup_budget_covers_the_slowest_measured_cold_launch():
    # The two timed-out cold launches would have connected at ~35-40 s.
    assert webview_warmup.COLD_START_BUDGET >= 2 * 40


#: The first step of each Windows job that launches the app, which the warm-up
#: must precede (#6427 display grades, #6437 bulk lane).
FIRST_WINDOWS_LAUNCH = {
    "system-integration": "Run the integration lane (macOS/Windows, native display)",
    "display-grades": "Run the display-critical grades (macOS/Windows, native display)",
}


def _job_body(text: str, job: str) -> str:
    """The body of top-level ``job`` in the workflow text."""
    starts = {m.group(1): m for m in re.finditer(r"^  ([A-Za-z0-9_-]+):\s*$", text, re.M)}
    following = [m.start() for m in starts.values() if m.start() > starts[job].start()]
    return text[starts[job].end() : min(following, default=len(text))]


def _step(body: str, name: str) -> str:
    """The text of the step called ``name`` in a job body."""
    step = body[body.index(f"      - name: {name}\n") :]
    end = step.find("\n      - name:", 1)
    return step if end == -1 else step[:end]


@pytest.mark.parametrize("job", sorted(FIRST_WINDOWS_LAUNCH))
def test_windows_jobs_warm_the_webview_before_their_first_launch(job):
    body = _job_body(WORKFLOW.read_text(encoding="utf-8"), job)
    steps = re.findall(r"^      - name: (.+)$", body, re.M)
    warmup = "Warm up the WebView2 runtime (Windows)"
    launch = FIRST_WINDOWS_LAUNCH[job]
    assert warmup in steps, f"{job} has no WebView2 warm-up step"
    assert steps.index(launch) == steps.index(warmup) + 1, steps
    # The launch step still runs when only the warm-up failed.
    assert "steps.webview_warmup.outcome == 'failure'" in _step(body, launch)
