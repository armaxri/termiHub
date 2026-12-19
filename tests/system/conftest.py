"""Shared pytest fixtures and CLI options for the system-test harness."""

import datetime
import os
import sys
from pathlib import Path

import pytest

from termihub_harness import (
    app_leaks,
    crash_guard,
    egress,
    hang_guard,
    js_errors,
    native_ssh,
    rerun_budget,
    rerun_finalizers,
    skip_guard,
    timing,
    tool_preflight,
)
from termihub_harness.artifacts import (
    ARTIFACT_ROOT,
    record_failed_attempt,
    sanitize_nodeid,
    write_failure_artifacts,
)
from termihub_harness.os_input.session import stop_on_environment_refusal
from termihub_harness.manual import (
    ManualSession,
    detect_platform,
    manual_preflight_problem,
    manual_skip_reason,
    write_manual_report,
)
from termihub_harness.orchestrator import app_binary_path

from termihub_harness import (
    NATIVE_SSH_TARGET,
    RdpTestServer,
    RdpTestServerUnavailable,
    find_rdp_test_server,
    RDP_HELPER_ENV,
    RDP_HOST,
    RDP_NLA_PORT,
    RDP_PORT,
    RDP_SERVICE,
    REMOTE_AGENT_KBDINT_PORT,
    REMOTE_AGENT_KBDINT_SERVICE,
    REMOTE_AGENT_PENDING_PORT,
    REMOTE_AGENT_PENDING_SERVICE,
    REMOTE_AGENT_PORT,
    REMOTE_AGENT_SERVICE,
    REMOTE_AGENT_KBDINT_CONTAINER_SUFFIX,
    REMOTE_AGENT_UPDATE_SWAP_PORT,
    REMOTE_AGENT_UPDATE_SWAP_SERVICE,
    SSH_BANNER_PORT,
    SSH_BANNER_SERVICE,
    SSH_BASTION_PORT,
    SSH_BASTION_SERVICE,
    SSH_HOST,
    SSH_JUMP_TARGET_SERVICE,
    SSH_KEYS_PORT,
    SSH_KEYS_SERVICE,
    SSH_MFA_PORT,
    SSH_MFA_SERVICE,
    SSH_PASSWORD_PORT,
    SSH_PASSWORD_SERVICE,
    SSH_NOSUDO_PORT,
    SSH_NOSUDO_SERVICE,
    SSH_SFTP_ONLY_PORT,
    SSH_SFTP_ONLY_SERVICE,
    SSH_SUDO_PORT,
    SSH_SUDO_SERVICE,
    SSH_TUNNEL_PORT,
    SSH_TUNNEL_SERVICE,
    SSH_X11_PORT,
    SSH_X11_SERVICE,
    TELNET_HOST,
    TELNET_PORT,
    TELNET_SERVICE,
    VNC_HOST,
    VNC_JPEG_PORT,
    VNC_JPEG_SERVICE,
    VNC_PORT,
    VNC_SERVICE,
    VNC_VENCRYPT_PORT,
    VNC_VENCRYPT_SERVICE,
    AgentInstance,
    AppInstance,
    Bridge,
    ComposeFixture,
    ContainerControl,
    ContainerRuntimeUnavailable,
    SerialEchoPair,
    SerialEchoUnavailable,
    require_test_bridge_build,
    find_rdp_helper,
    stage_remote_agent_binary,
    install_native_agent,
    container_swap_host,
    native_pending_variant,
    native_kbdint_variant,
    native_swap_host,
    native_system_hosts,
    wait_for_banner,
    wait_for_rdp,
)
from termihub_harness import vnc_server
from termihub_harness.fixtures import VNC_FB_HEIGHT, VNC_FB_WIDTH
from termihub_harness.traceroute_fixture import (
    TracerouteFixtureUnavailable,
    ensure_traceroute_fixture,
)


def pytest_addoption(parser):
    """Add ``--delay4user`` to enable the watch-along delays (see SystemTest.delay4user).

    A boolean: off by default, so CI / AI-agent / normal runs skip every delay
    and run at full speed. Pass ``--delay4user`` to insert the sleeps so a human
    can follow the UI; the duration of each is set per call in the test.
    """
    parser.addoption(
        "--delay4user",
        action="store_true",
        default=False,
        help="Enable SystemTest.delay4user() sleeps for human watch-along. "
        "Skipped entirely without the flag.",
    )
    parser.addoption(
        "--manual",
        action="store_true",
        default=False,
        help="Run @pytest.mark.manual guided tests interactively (needs a TTY). "
        "Without it they skip, so CI / AI-agent / normal runs stay green.",
    )
    parser.addoption(
        "--product-run",
        action="store_true",
        default=False,
        help="Run the on-demand @pytest.mark.product_run suites (#5518). Without it "
        "they are deselected, so no CI lane collects them. Use "
        "scripts/internal/product-run.sh, which also serves the live progress page.",
    )
    parser.addoption(
        "--update-rehearsal",
        action="store_true",
        default=False,
        help="Run the in-app update rehearsal (@pytest.mark.update_rehearsal, #6275). "
        "Without it it is deselected, so no other lane collects it. "
        ".github/workflows/update-rehearsal.yml builds its apps and feed first "
        "(scripts/internal/update-rehearsal.sh).",
    )
    parser.addoption(
        "--manual-platform",
        action="store",
        default=None,
        metavar="OS",
        help="Override the platform used to select platform-scoped manual tests "
        "(macos / linux / windows). Defaults to the host platform.",
    )
    parser.addoption(
        "--app-log-echo",
        action="store_true",
        default=False,
        help="Echo the app's stdout/stderr live to the console. Off by default "
        "in guided-manual (--manual) runs so the operator prompts stay readable; "
        "the app log is always captured to the per-instance app.log regardless. "
        "Pass this to force the live echo back on even under --manual.",
    )


# ── Guided-manual mode (issue #914) ──────────────────────────────────────────
def pytest_configure(config):
    """Register the ``manual`` marker and start the per-run report collector."""
    config.addinivalue_line(
        "markers",
        "manual: guided-manual test — automated setup then an operator prompt. "
        "Skipped unless --manual is passed with an interactive TTY.",
    )
    plugin = sys.modules.get("pytest_rerunfailures")
    if plugin is not None:
        rerun_finalizers.install(plugin)  # a rerun must lose no teardown (#6046)
    config._manual_session = ManualSession()
    _SESSION_CONFIG["config"] = config
    config._manual_started = datetime.datetime.now(datetime.timezone.utc)
    try:
        config._termihub_js_gate = js_errors.Gate.from_env()
    except (js_errors.GateConfigError, ValueError) as exc:
        raise pytest.UsageError(f"JS error gate (#5364): {exc}") from exc
    config._termihub_reruns = rerun_budget.Gate(skip_guard.lane_from_env())
    config._termihub_crashes = crash_guard.Gate(skip_guard.lane_from_env())
    try:
        config._termihub_egress_gate = egress.Gate.from_env()
    except (egress.GateConfigError, ValueError) as exc:
        raise pytest.UsageError(f"Egress probe (#5388): {exc}") from exc
    config._hands_on_session = _hands_on_session(config)


def _hands_on_session(config):
    """The product run's hands-on session (#7639), checked against this host, or ``None``."""
    from termihub_harness.product_run.session import session_from_env, session_host_problem

    if not config.getoption("product_run"):
        return None
    try:
        session = session_from_env()
    except ValueError as exc:
        raise pytest.UsageError(str(exc)) from exc
    problem = session and session_host_problem(session, detect_platform())
    if problem:
        raise pytest.UsageError(problem)
    return session


def pytest_collection_modifyitems(config, items):
    """Skip ``manual`` tests unless ``--manual`` + a TTY + the platform all match.

    Done at collection time (not in a fixture) so a skipped guided test never
    pays the cost of launching the real app — the skip marker is evaluated before
    any class-scoped app fixture runs. A test scopes itself to platforms via the
    marker, e.g. ``@pytest.mark.manual(platforms=["macos", "windows"])``; omitting
    ``platforms`` runs it everywhere.
    """
    _deselect_product_run(config, items)
    _deselect_unless(config, items, "update_rehearsal", "update_rehearsal")
    # A hands-on product-run session (#7639) asks its guided prompts on the
    # progress page, so the guided tests run there without --manual or a TTY.
    session = _select_hands_on_session(config, items)
    enabled = bool(config.getoption("manual")) or session is not None
    interactive = sys.stdin.isatty() or session is not None
    selected = config.getoption("manual_platform") or detect_platform()
    config._manual_platform = selected  # reused by pytest_sessionfinish
    for item in items:
        marker = item.get_closest_marker("manual")
        if marker is None:
            continue
        reason = manual_skip_reason(
            enabled=enabled,
            interactive=interactive,
            selected_platform=selected,
            platforms=marker.kwargs.get("platforms"),
        )
        if reason:
            # A prepended unconditional ``skipif``, not a ``skip``: pytest checks
            # every ``skipif`` before any ``skip``, so a test's own env-var
            # ``skipif`` (e.g. ``TERMIHUB_SERIAL_DEVICE`` unset) would otherwise
            # win and report a reason the skip guard does not count as
            # guided-manual (#6985). Prepending puts the gate ahead of them all.
            item.add_marker(pytest.mark.skipif(True, reason=reason), append=False)
    _manual_preflight(config, items, enabled, interactive, selected)
    native_ssh.apply_markers(items, NATIVE_SSH_TARGET)


def _manual_preflight(config, items, enabled, interactive, selected):
    """Stop a ``--manual`` run that could not show one prompt, saying why (#5093)."""
    if not enabled or config.option.collectonly:
        return
    guided = sum(
        1
        for item in items
        if item.get_closest_marker("manual") is not None
        and manual_skip_reason(
            enabled=True,
            interactive=True,
            selected_platform=selected,
            platforms=item.get_closest_marker("manual").kwargs.get("platforms"),
        )
        is None
    )
    app_problem = None
    try:
        app_binary_path()
    except FileNotFoundError as exc:
        app_problem = str(exc)
    problem = manual_preflight_problem(
        enabled=enabled,
        interactive=interactive,
        guided_selected=guided,
        app_problem=app_problem,
    )
    if problem:
        raise pytest.UsageError(problem)


# ── On-demand product run (#5518) ─────────────────────────────────────────────
# A product run is triggered by hand only. Its suites are *deselected* (not
# skipped) without --product-run, so no lane counts them as skips and the skip
# guard's budgets stay untouched. See termihub_harness/product_run.
PRODUCT_RUN_MARKER = "product_run"


def _deselect_product_run(config, items):
    _deselect_unless(config, items, "product_run", PRODUCT_RUN_MARKER)


def _select_hands_on_session(config, items):
    """Keep only a hands-on session's tests (#7639); returns the session or ``None``.

    Active only in a product run whose runner set ``TERMIHUB_PRODUCT_RUN_SESSION``
    (``product-run.sh --session``). See ``termihub_harness/product_run/session.py``.
    """
    from termihub_harness.product_run.session import (
        HANDS_ON_MARKER,
        marker_sessions,
        session_selects,
    )

    session = getattr(config, "_hands_on_session", None)
    if session is None:
        return None
    kept, dropped = [], []
    for item in items:
        tag = item.get_closest_marker(HANDS_ON_MARKER)
        manual = item.get_closest_marker("manual")
        try:
            sessions = marker_sessions(tag.args) if tag is not None else None
        except ValueError as exc:
            raise pytest.UsageError(f"{item.nodeid}: {exc}") from exc
        chosen = session_selects(
            session,
            product_run=item.get_closest_marker(PRODUCT_RUN_MARKER) is not None,
            manual=manual is not None,
            hands_on=sessions,
            manual_platforms=manual.kwargs.get("platforms") if manual is not None else None,
        )
        (kept if chosen else dropped).append(item)
    if dropped:
        config.hook.pytest_deselected(items=dropped)
    items[:] = kept
    return session


def _deselect_unless(config, items, option: str, marker: str) -> None:
    """Deselect (not skip) the ``marker`` tests unless ``--<option>`` was passed.

    Deselected tests count as neither run nor skipped, so the skip guard's
    budgets stay untouched by suites only a dedicated workflow runs.
    """
    if config.getoption(option):
        return
    dropped = [item for item in items if item.get_closest_marker(marker)]
    if not dropped:
        return
    config.hook.pytest_deselected(items=dropped)
    items[:] = [item for item in items if not item.get_closest_marker(marker)]


def _finish_product_run(session):
    config = session.config
    if not config.getoption("product_run") or hasattr(config, "workerinput"):
        return
    from termihub_harness.product_run import recorder_from_env

    recorder = recorder_from_env()
    if recorder is not None and recorder.status_path.is_file():
        recorder.finish(exit_status=int(session.exitstatus))
        print(f"\n[product-run] results: {recorder.run_dir / 'results.json'}")


@pytest.hookimpl(wrapper=True)
def pytest_pyfunc_call(pyfuncitem):
    """A product-run test fails (in its call phase) when one of its steps failed.

    Steps record their failure and let the suite carry on (ProductRunUi.step),
    so the test body itself returns normally.
    """
    result = yield
    if pyfuncitem.get_closest_marker(PRODUCT_RUN_MARKER) is not None:
        from termihub_harness.product_run.ui import failed_steps_of

        failed = failed_steps_of(pyfuncitem.instance)
        if failed:
            pytest.fail("product-run steps failed: " + ", ".join(failed), pytrace=False)
    return result


# ── Runner-tool preflight (#5340) ─────────────────────────────────────────────
# One missing runner tool (openbox, xdotool, socat, docker, …) used to error in
# every test that needed it, each retried by the rerun policy. After collection
# the tools the *selected* tests declare are checked once; on a lane a missing
# one stops the session with one message (exit tool_preflight.EXIT_CODE). xdist
# workers cannot ``pytest.exit`` (the controller crashes), so a worker empties
# its collection and hands the message to the controller, which exits.
# See termihub_harness/tool_preflight.py.
_PREFLIGHT_KEY = "termihub_tool_preflight"


@pytest.hookimpl(tryfirst=True)
def pytest_collection_finish(session):
    config = session.config
    if config.option.collectonly or not session.items:
        return
    outcome = tool_preflight.check_session(session.items, markexpr=config.option.markexpr or "")
    if outcome is None:
        return
    report = {
        "lines": outcome.summary_lines(),
        "stop": outcome.stops_session,
        "quiet": not outcome.needed,
    }
    config._termihub_preflight = report
    if not outcome.stops_session:
        if hasattr(config, "workeroutput"):
            config.workeroutput[_PREFLIGHT_KEY] = report
        return
    if hasattr(config, "workeroutput"):
        config.workeroutput[_PREFLIGHT_KEY] = report
        session.items[:] = []
        return
    pytest.exit(outcome.message, returncode=tool_preflight.EXIT_CODE)


def _preflight_from_worker(config, node):
    report = getattr(node, "workeroutput", {}).get(_PREFLIGHT_KEY)
    if report is None or getattr(config, "_termihub_preflight", None) is not None:
        return
    config._termihub_preflight = report
    if report["stop"]:
        pytest.exit("\n".join(report["lines"]), returncode=tool_preflight.EXIT_CODE)


def _report_preflight(terminalreporter, config):
    report = getattr(config, "_termihub_preflight", None)
    if report is None or report["stop"] or report["quiet"]:
        return  # a stop already printed its message as the exit reason
    terminalreporter.section("termihub tool preflight (#5340)")
    for line in report["lines"]:
        terminalreporter.write_line(line)


# ── Hang guard (#4017) ───────────────────────────────────────────────────────
# A blocking call with no timeout froze the macOS lane on 2026-10-06 until the
# job ceiling cancelled it. On xdist workers each test phase now runs under a
# faulthandler watchdog: an overrun dumps all stacks, the running processes and
# the app's failure bundle into the artifacts dir and exits the worker, so xdist
# reports the hung test and the lane carries on. The nightly runs every lane
# under xdist (the serial ones with ``-n 1``) so all of them are guarded (#4315).
# See termihub_harness/hang_guard.py.

#: Bridge-probe timeout for the hang diagnostics — three probes must fit in
#: hang_guard.ON_HANG_BUDGET, and a hung webview will not answer late anyway.
_HANG_PROBE_TIMEOUT = 20.0
_HANG_LOG_TAIL_LINES = 80


def _hang_diagnostics(item):
    """Capture the hung test's app state for the hang dump (runs off-thread)."""
    instance = getattr(item, "instance", None)
    driver = getattr(instance, "driver", None)
    app = getattr(instance, "app", None) or getattr(item, "funcargs", {}).get("app")
    if driver is None and app is None:
        return "no app or driver attached to this test"
    dest = ARTIFACT_ROOT / sanitize_nodeid(item.nodeid) / "hang"
    write_failure_artifacts(dest, driver, app, probe_timeout=_HANG_PROBE_TIMEOUT)
    lines = [f"failure bundle (state, terminal, screenshot, app log): {dest}"]
    if app is not None:
        try:
            tail = app.read_log().splitlines()[-_HANG_LOG_TAIL_LINES:]
        except Exception as exc:  # noqa: BLE001 - diagnostics must never raise
            tail = [f"<app log unreadable: {exc!r}>"]
        lines.append(f"--- app log tail (last {_HANG_LOG_TAIL_LINES} lines) ---")
        lines.extend(tail)
    return "\n".join(lines)


def _guarded_phase(phase, item):
    if not hang_guard.enabled():
        yield
        return
    hang_guard.arm(
        phase, ARTIFACT_ROOT, nodeid=item.nodeid, on_hang=lambda: _hang_diagnostics(item)
    )
    try:
        yield
    finally:
        hang_guard.disarm()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_setup(item):
    item.config._termihub_js_gate.start(item)  # JS error gate cursor (#5364)
    item.config._termihub_egress_gate.start(item)  # egress sampler (#5388)
    yield from _guarded_phase("setup", item)


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_call(item):
    yield from _guarded_phase("call", item)


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_teardown(item, nextitem):
    item.config._termihub_egress_gate.abandon(item)  # setup failed: no call phase
    yield from _guarded_phase("teardown", item)
    # After every fixture this test ended has stopped its app: an app of this
    # session still running untracked would sit (pinned on top) over every
    # later test's windows, into the next pytest session too (#5086).
    _LEAKS.extend(app_leaks.reap_leaks(item.nodeid))


# ── Leaked test apps (#5086) ─────────────────────────────────────────────────
#: Report lines for apps a test left running (reaped already); xdist workers
#: hand theirs to the controller, which prints them in the terminal summary.
_LEAKS = []
_LEAKS_KEY = "termihub_leaked_apps"


def _report_leaks(terminalreporter):
    if not _LEAKS:
        return
    terminalreporter.section("termihub apps left running by a test (#5086)")
    for line in _LEAKS:
        terminalreporter.write_line(line)


# ── JS error gate (#5364) ────────────────────────────────────────────────────
# Unhandled rejections and console errors in the app under test used to pass
# unseen. Each test's new errors (bridge getJsErrors, app.log fallback) are
# matched against js-error-allowlist.d/; TERMIHUB_JS_ERROR_GATE=fail (default)
# fails the test on a new one, annotate only reports. See js_errors.py.
_JS_ERRORS_KEY = "termihub_js_errors"


def _write_step_summary(title, lines):
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary:
        return
    try:
        with open(summary, "a", encoding="utf-8") as fh:
            fh.write(f"## {title}\n\n```\n")
            fh.write("\n".join(lines[:200]) + "\n```\n\n")
    except OSError:
        pass


# ── Egress probe (#5388) ─────────────────────────────────────────────────────
# The app under test must not reach the internet. Each test's new non-fixture
# destinations (psutil, app PID) are matched against egress-allowlist.d/;
# TERMIHUB_EGRESS_GATE=fail (default) fails the test on a new one, annotate
# only reports. See egress.py.
_EGRESS_KEY = "termihub_egress"


def _report_egress(terminalreporter, config):
    gate = config._termihub_egress_gate
    lines = egress.format_summary(gate.records, gate.mode)
    if not lines:
        return
    path = egress.write_report(
        egress.report_path(ARTIFACT_ROOT, skip_guard.lane_from_env()), gate.records, gate.mode
    )
    terminalreporter.section("termihub egress from the app under test (#5388)")
    for line in lines:
        terminalreporter.write_line(line)
    if path is not None:
        terminalreporter.write_line(f"details: {path}")
    _write_step_summary("Egress from the app under test", lines)


def _report_js_errors(terminalreporter, config):
    gate = config._termihub_js_gate
    lines = js_errors.format_summary(gate.records, gate.mode)
    if not lines:
        return
    path = js_errors.write_report(
        js_errors.report_path(ARTIFACT_ROOT, skip_guard.lane_from_env()), gate.records, gate.mode
    )
    terminalreporter.section("termihub JS errors in the app under test (#5364)")
    for line in lines:
        terminalreporter.write_line(line)
    if path is not None:
        terminalreporter.write_line(f"details: {path}")
    _write_step_summary("JS errors in the app under test", lines)


# ── Skip report + skip guard (#4315) ─────────────────────────────────────────
# A skip is green, so a lane whose fixtures never came up looks healthy. Every
# run lists its skips and reasons in the terminal summary (and the GitHub step
# summary when the guard is on); a nightly lane that names itself in
# TERMIHUB_SKIP_GUARD_LANE fails on a skip its committed allowlist
# (skip-allowlist.d/) does not expect, on more skips than its summed budget, and
# when it ran nothing. Under xdist the controller sees every worker's reports,
# so this runs there only. See termihub_harness/skip_guard.py.
#: The running session's config, for the report hooks (which receive none).
_SESSION_CONFIG = {}


class _SkipRecorder:
    def __init__(self):
        self.skips = {}
        self.collected = set()
        self.ran = set()
        self.verdict = None

    def add_test_report(self, report):
        if report.when == "setup":
            self.collected.add(report.nodeid)
        if report.skipped and not hasattr(report, "wasxfail"):
            reason = skip_guard.skip_reason(report.longrepr)
            # ``keywords`` carries the item's marker names, also across xdist.
            manual = skip_guard.MANUAL_MARKER in (getattr(report, "keywords", None) or {})
            self.skips[report.nodeid] = skip_guard.Skip(report.nodeid, reason, manual=manual)
        elif report.when == "call":
            self.ran.add(report.nodeid)


def _skip_recorder(config):
    recorder = getattr(config, "_termihub_skips", None)
    if recorder is None:
        recorder = config._termihub_skips = _SkipRecorder()
    return recorder


def pytest_runtest_logreport(report):
    config = _SESSION_CONFIG.get("config")
    if config is not None and not hasattr(config, "workerinput"):
        _skip_recorder(config).add_test_report(report)
        config._termihub_reruns.recorder.add_report(report)


def pytest_collectreport(report):
    config = _SESSION_CONFIG.get("config")
    if config is None or hasattr(config, "workerinput") or not report.skipped:
        return
    reason = skip_guard.skip_reason(report.longrepr)
    _skip_recorder(config).skips[report.nodeid] = skip_guard.Skip(report.nodeid, reason)


def _enforce_skip_guard(session):
    """Controller only: evaluate the lane's skips and red the run on a problem."""
    config = session.config
    lane = skip_guard.lane_from_env()
    if lane is None or hasattr(config, "workerinput"):
        return
    if (getattr(config, "_termihub_preflight", None) or {}).get("stop"):
        return  # the preflight already failed the lane, before any test ran
    recorder = _skip_recorder(config)
    verdict = skip_guard.evaluate(
        lane,
        collected=len(recorder.collected),
        skips=list(recorder.skips.values()),
        allowlist=skip_guard.load_allowlist(),
        require_fixtures=skip_guard.require_fixtures(),
    )
    recorder.verdict = verdict
    if not verdict.ok and session.exitstatus == pytest.ExitCode.OK:
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


def _report_skips(terminalreporter, config):
    recorder = getattr(config, "_termihub_skips", None)
    if recorder is None or (not recorder.skips and recorder.verdict is None):
        return
    skips = sorted(recorder.skips.values(), key=lambda skip: skip.nodeid)
    lines = skip_guard.format_summary(
        skips,
        fully_skipped=skip_guard.fully_skipped_modules(skips, recorder.ran),
        verdict=recorder.verdict,
    )
    terminalreporter.section("termihub skipped tests (#4315)")
    for line in lines:
        terminalreporter.write_line(line)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary and recorder.verdict is not None:
        try:
            with open(summary, "a", encoding="utf-8") as fh:
                fh.write(f"## Skipped tests ({recorder.verdict.lane})\n\n```\n")
                fh.write("\n".join(lines) + "\n```\n\n")
        except OSError:
            pass


# ── Rerun report + rerun budget (#5167) ──────────────────────────────────────
# A test that passed only on a --reruns retry is green; the controller lists
# every retried test (artifact reruns/<lane>.json + step-summary table) and a
# lane fails when its absorbed reruns exceed rerun-budget.d/. See rerun_budget.py.
def _enforce_rerun_budget(session):
    config = session.config
    if hasattr(config, "workerinput"):
        return
    if (getattr(config, "_termihub_preflight", None) or {}).get("stop"):
        return  # the preflight already failed the lane, before any test ran
    verdict = config._termihub_reruns.finish()
    if verdict is not None and not verdict.ok and session.exitstatus == pytest.ExitCode.OK:
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


def _report_reruns(terminalreporter, config):
    gate = config._termihub_reruns
    crashes = config._termihub_crashes.crashes
    if gate.lane is None and not gate.recorder.tests and not crashes:
        return
    terminalreporter.section("termihub pytest reruns (#5167)")
    gate.report(ARTIFACT_ROOT, terminalreporter.write_line, crashes=crashes)


# ── Crash guard (#6370) ──────────────────────────────────────────────────────
# A crash of the app under test is never noise: every crash (abnormal exit,
# OS crash report, app crash report, panic in the app log) is recorded per test
# attempt, also when a rerun then passed, and fails the session. No allowlist;
# only a test's own declared crash (@pytest.mark.expected_crash, #6374) is excused.
# Workers hand their records to the controller. See crash_guard.py.
_CRASHES_KEY = "termihub_crashes"


def _attempt(item):
    return getattr(item, "execution_count", None) or 1


def _finish_crash_guard(session):
    config = session.config
    records = [c.to_json() for c in crash_guard.watch().finish()]
    if hasattr(config, "workeroutput"):
        config.workeroutput[_CRASHES_KEY] = records
        return
    gate = config._termihub_crashes
    gate.extend(records)
    verdict = gate.finish()
    if not verdict.ok and session.exitstatus == pytest.ExitCode.OK:
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


def _report_crashes(terminalreporter, config):
    gate = config._termihub_crashes
    if gate.lane is None and all(c.expected for c in gate.crashes):
        return  # outside a lane, quiet unless something fails the run
    terminalreporter.section("termihub crash guard (#6370)")
    gate.report(terminalreporter.write_line)


# ── Per-operation timing summary (#3660) ─────────────────────────────────────
_TIMING_KEY = "termihub_timing"


@pytest.hookimpl(optionalhook=True)
def pytest_testnodedown(node, error):
    """xdist controller: fold a finished worker's timing samples into this process."""
    output = getattr(node, "workeroutput", {})
    samples = output.get(_TIMING_KEY)
    _SESSION_CONFIG["config"]._termihub_js_gate.records.extend(output.get(_JS_ERRORS_KEY) or [])
    _SESSION_CONFIG["config"]._termihub_egress_gate.records.extend(output.get(_EGRESS_KEY) or [])
    if samples:
        timing.merge(samples)
    _LEAKS.extend(output.get(_LEAKS_KEY) or [])
    _SESSION_CONFIG["config"]._termihub_crashes.extend(output.get(_CRASHES_KEY) or [])
    _preflight_from_worker(_SESSION_CONFIG["config"], node)


def pytest_terminal_summary(terminalreporter, exitstatus, config):
    """Print one ``[termihub-test-timing]`` line per operation (CI, or opted in).

    ``scripts/internal/system-test-timing.py`` aggregates these across runs to size the
    per-operation deadlines in ``termihub_harness/deadlines.py``.
    """
    if hasattr(config, "workerinput"):
        return
    _report_preflight(terminalreporter, config)
    _report_skips(terminalreporter, config)
    _report_leaks(terminalreporter)
    _report_js_errors(terminalreporter, config)
    _report_reruns(terminalreporter, config)
    _report_crashes(terminalreporter, config)
    _report_egress(terminalreporter, config)
    if not timing.enabled():
        return
    lines = timing.format_lines(timing.summarize(timing.os_name()))
    if not lines:
        return
    terminalreporter.section("termihub per-operation timing")
    for line in lines:
        terminalreporter.write_line(line)


def pytest_sessionfinish(session, exitstatus):
    """Enforce the skip guard; hand timing samples to the xdist controller;
    flush the guided-manual report."""
    hang_guard.close()
    _LEAKS.extend(app_leaks.reap_leaks("the session", session_over=True))
    _LEAKS.extend(f"[termihub-harness] ended: {line}" for line in app_leaks.ENDED_LEAKS)
    _finish_product_run(session)
    _enforce_skip_guard(session)
    _enforce_rerun_budget(session)
    _finish_crash_guard(session)
    config = session.config
    if hasattr(config, "workeroutput"):
        config.workeroutput[_TIMING_KEY] = timing.snapshot()
        config.workeroutput[_LEAKS_KEY] = list(_LEAKS)
        config.workeroutput[_JS_ERRORS_KEY] = config._termihub_js_gate.records
        config.workeroutput[_EGRESS_KEY] = config._termihub_egress_gate.records
    collector = getattr(config, "_manual_session", None)
    if collector is None or not collector.records:
        return
    # Reports live at tests/reports (ARTIFACT_ROOT can be overridden, so not
    # derived from it).
    path = write_manual_report(
        collector.records,
        Path(__file__).resolve().parents[1] / "reports",
        started_at=config._manual_started,
        completed_at=datetime.datetime.now(datetime.timezone.utc),
        selected_platform=getattr(config, "_manual_platform", None) or detect_platform(),
    )
    if path is not None:
        print(f"\n[manual] wrote guided-manual report to {path}")


@pytest.fixture(autouse=True)
def _hung_webview_guard(request):
    """Relaunch a suite app whose webview an earlier test left hung (#8104).

    Lives here, not on :class:`SystemTest`, so it sets up before every
    class-level autouse fixture of the suite (see
    :meth:`SystemTest.recover_hung_webview`).
    """
    recover = getattr(request.instance, "recover_hung_webview", None)
    if callable(recover):
        recover(request.node.nodeid)
    yield


@pytest.fixture
def bridge():
    """A started bridge server; closed after the test."""
    server = Bridge().start()
    yield server
    server.close()


@pytest.fixture
def app(request):
    """An (unstarted) :class:`AppInstance`; skipped if the app is not built.

    The test starts it with ``app.start(bridge.port)`` so it can control launch
    ordering; the process tree is torn down afterward.

    In guided-manual runs the app's live log echo is suppressed by default so it
    does not interleave with the operator prompts (``--app-log-echo`` forces it
    back on); the log is always captured to ``app.log`` either way (#957).
    """
    manual = bool(request.config.getoption("manual"))
    force_echo = bool(request.config.getoption("app_log_echo"))
    echo_logs = force_echo or not manual
    try:
        instance = AppInstance(echo_logs=echo_logs)
    except FileNotFoundError as exc:
        pytest.skip(str(exc))
    # A bridgeless build must fail loudly here, not time out 30s later (#3664).
    require_test_bridge_build(instance.binary)
    if manual and not echo_logs:
        print(f"\n[manual] app logs are captured (not echoed) at: {instance.log_path}")
        print("[manual] tail them in another window: " f"tail -f {instance.log_path}\n")
    with instance as started:
        yield started


@pytest.fixture
def agent():
    """An (unstarted) :class:`AgentInstance`; skipped if the agent is not built."""
    try:
        instance = AgentInstance()
    except FileNotFoundError as exc:
        pytest.skip(str(exc))
    with instance as started:
        yield started


def _ensure_services(host_services_and_ports, *, label):
    """Bring up the given compose services or skip the suite when no runtime exists.

    Session-scoped callers share the (slow, image-building) bring-up. Requesting
    such a fixture before the per-class app fixture means the suite **skips before
    even launching the app** when no container runtime is available. Containers
    are left running afterward: they are shared across suites and runs.

    ``host_services_and_ports`` is an iterable of ``(host, service, port)`` so a
    fixture can target whichever host its ports are published on; ``label`` only
    shapes the skip message.
    """
    fixture = ComposeFixture()
    services = [service for _, service, _ in host_services_and_ports]
    ports = [(host, port) for host, _, port in host_services_and_ports]
    try:
        fixture.ensure(*services, ports=ports)
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"{label} container fixtures unavailable: {exc}")
    return fixture


def _ensure_ssh_services(services_and_ports):
    """Bring up SSH services on :data:`SSH_HOST`, skipping when no runtime exists."""
    return _ensure_services(
        [(SSH_HOST, service, port) for service, port in services_and_ports],
        label="SSH",
    )


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_fixtures():
    """Password- and key-auth SSH containers (ports 2201 / 2203), or the
    native sshd on the macOS/Windows lanes (#5176, ``native_ssh``)."""
    if NATIVE_SSH_TARGET is not None:
        return NATIVE_SSH_TARGET
    return _ensure_ssh_services(
        [(SSH_PASSWORD_SERVICE, SSH_PASSWORD_PORT), (SSH_KEYS_SERVICE, SSH_KEYS_PORT)]
    )


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_password_fixtures():
    """Password-auth SSH container only (port 2201).

    ``ssh_fixtures`` also brings up ``ssh-keys``; suites that never authenticate
    with a key should ask for this instead, so they neither wait for that image
    to build nor skip when only *it* fails to.
    """
    if NATIVE_SSH_TARGET is not None:
        return NATIVE_SSH_TARGET
    return _ensure_ssh_services([(SSH_PASSWORD_SERVICE, SSH_PASSWORD_PORT)])


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_x11_fixtures():
    """X11-forwarding SSH container (port 2208).

    The image ships ``X11Forwarding yes`` plus ``xauth`` and ``x11-apps`` /
    ``xdpyinfo`` (see ``tests/docker/ssh-x11/Dockerfile``), so a connection with
    X11 forwarding enabled gets a server-allocated ``$DISPLAY``. This lets the
    guided-manual X11 test auto-assert the forwarded display instead of leaving
    the whole check to the operator (#957).
    """
    return _ensure_ssh_services([(SSH_X11_SERVICE, SSH_X11_PORT)])


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_banner_fixtures():
    """Pre-auth-banner / MOTD SSH container (port 2206), or on the macOS and
    Windows native target the fixture's ``banner`` host (#5423, #7324)."""
    native = _native_system_hosts("ssh_banner_fixtures")
    if native is not None:
        return native
    return _ensure_ssh_services([(SSH_BANNER_SERVICE, SSH_BANNER_PORT)])


def _native_system_hosts(fixture):
    """The native target's hosts for ``fixture`` where it serves them (macOS,
    #5423; the banner and SFTP-only hosts on Windows too, #7324), else None.

    Off CI a host that cannot come up (no root ``--password-login`` fixture)
    skips the suite; on CI it errors, like the container fixtures.
    """
    if NATIVE_SSH_TARGET is None or not native_ssh.serves_host(fixture):
        return None
    try:
        return native_system_hosts(NATIVE_SSH_TARGET, fixture)
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"native SSH host unavailable: {exc}")


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_bastion_fixtures():
    """Jump-host bastion (port 2204) plus its internal target (no host port).

    The target lives only on the isolated ``jumphost-net``, so readiness is
    probed on the bastion's port alone; a connect through the bastion proves the
    target is up (MT-SSH-44, #3688).
    """
    if NATIVE_SSH_TARGET is not None:
        return NATIVE_SSH_TARGET
    fixture = ComposeFixture()
    try:
        fixture.ensure(
            SSH_BASTION_SERVICE,
            SSH_JUMP_TARGET_SERVICE,
            ports=[(SSH_HOST, SSH_BASTION_PORT)],
        )
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"SSH jump-host container fixtures unavailable: {exc}")
    return fixture


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_tunnel_fixtures():
    """Tunnel-target SSH container with internal HTTP (port 2207)."""
    return _ensure_ssh_services([(SSH_TUNNEL_SERVICE, SSH_TUNNEL_PORT)])


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_mfa_fixtures():
    """Two-factor SSH container (port 2216) plus the key-auth ``ssh-keys`` (2203).

    ``ssh-mfa`` asks a keyboard-interactive one-time code after a password or key
    (#3384), driving the in-app SSH authentication dialog (#3371). ``ssh-keys`` is
    the jump-host *target* the ProxyJump test reaches through it — by its compose
    service name on the shared ``test-net``.
    """
    return _ensure_ssh_services(
        [(SSH_MFA_SERVICE, SSH_MFA_PORT), (SSH_KEYS_SERVICE, SSH_KEYS_PORT)]
    )


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_permission_fixtures():
    """The editor-permission SSH containers: ``ssh-sudo`` (2212, a
    password-required sudoer) and ``ssh-nosudo`` (2213, a shell but no
    ``sudo``). Both ship the root-owned ``/etc/termihub-elevated-target.txt``.
    On the macOS native target: the fixture's ``sudo`` host (a sudoers drop-in
    for its user) and ``nosudo`` host (its second user), with that file (#5423).
    """
    native = _native_system_hosts("ssh_permission_fixtures")
    if native is not None:
        return native
    return _ensure_ssh_services(
        [
            (SSH_SUDO_SERVICE, SSH_SUDO_PORT),
            (SSH_NOSUDO_SERVICE, SSH_NOSUDO_PORT),
        ]
    )


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def ssh_sftp_only_fixtures():
    """The SFTP-only SSH container (2215, ``ForceCommand internal-sftp``), or
    on the macOS and Windows native target the fixture's ``sftponly`` host
    (#5423, #7324)."""
    native = _native_system_hosts("ssh_sftp_only_fixtures")
    if native is not None:
        return native
    return _ensure_ssh_services([(SSH_SFTP_ONLY_SERVICE, SSH_SFTP_ONLY_PORT)])


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def telnet_fixtures():
    """Telnet container (in.telnetd via xinetd, published on port 2301)."""
    return _ensure_services(
        [(TELNET_HOST, TELNET_SERVICE, TELNET_PORT)], label="telnet"
    )


def _ensure_vnc_service(service, port):
    """Bring up one ``vnc``-profile server and wait for its RFB greeting.

    Naming the service activates its compose profile, so this works in the
    nightly Linux lane even though that lane's bulk bring-up starts only the
    profile-less fixtures. The published port answers as soon as the container
    runs, before the server inside listens, so readiness is the server's own
    ``RFB 003.00x`` greeting rather than a bare TCP connect. Skips cleanly when
    no container runtime is reachable (the macOS/Windows CI legs).
    """
    fixture = _ensure_services([(VNC_HOST, service, port)], label="VNC")
    try:
        wait_for_banner(VNC_HOST, port, b"RFB ", timeout=90.0)
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"VNC container fixture unavailable: {exc}")
    return fixture


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def vnc_fixtures():
    """Classic-VncAuth VNC server (x11vnc + Xvfb, profile ``vnc``, port 2501)."""
    return _ensure_vnc_service(VNC_SERVICE, VNC_PORT)


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def vnc_server_fixtures():
    """A VNC server with the four-quadrant desktop: the container, or the
    scripted server where no container runtime exists (#7323).

    On Linux this is :func:`vnc_fixtures`' container, and a missing runtime
    skips (and fails the nightly) as before. Off Linux (the macOS and Windows
    lanes, a developer Mac without Docker) the pure-Python scripted server
    stands in: the same 1024x768 desktop on a free loopback port, so the
    render, status-bar, resize and reconnect grades run in WKWebView and
    WebView2. The tests read the port and the outage control from
    :func:`termihub_harness.vnc_server.active_target`.
    """
    if sys.platform.startswith("linux"):
        yield _ensure_vnc_service(VNC_SERVICE, VNC_PORT)
        return
    fixture = ComposeFixture()
    try:
        fixture.ensure(VNC_SERVICE, ports=[(VNC_HOST, VNC_PORT)])
        wait_for_banner(VNC_HOST, VNC_PORT, b"RFB ", timeout=90.0)
    except ContainerRuntimeUnavailable:
        target = vnc_server.ScriptedVncTarget(
            width=VNC_FB_WIDTH, height=VNC_FB_HEIGHT, name="termiHub integration lane"
        )
        vnc_server.set_active_target(target)
        try:
            yield target
        finally:
            vnc_server.set_active_target(None)
            target.close()
        return
    yield fixture


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def vnc_jpeg_server_fixtures():
    """A Tight-JPEG VNC server: the container, or the scripted server where no
    container runtime exists (#7323).

    The container is TigerVNC Xvnc (profile ``vnc``, port 2504, #4821): it
    sends its gradient as Tight JPEG under a JPEG quality level and loops a
    server-side CopyRect over it, the live JPEG pass-through path (#4424).
    As in :func:`vnc_server_fixtures`, it is the fixture on Linux. Off Linux
    the scripted server's ``desktop="jpeg"`` stands in (the same gradient as
    one Tight JPEG rectangle, then a CopyRect of it), so the JPEG pass-through
    decode is graded in WKWebView and WebView2. The tests read the port from
    ``termihub_harness.vnc_server.active_target("jpeg")``.
    """
    if sys.platform.startswith("linux"):
        yield _ensure_vnc_service(VNC_JPEG_SERVICE, VNC_JPEG_PORT)
        return
    fixture = ComposeFixture()
    try:
        fixture.ensure(VNC_JPEG_SERVICE, ports=[(VNC_HOST, VNC_JPEG_PORT)])
        wait_for_banner(VNC_HOST, VNC_JPEG_PORT, b"RFB ", timeout=90.0)
    except ContainerRuntimeUnavailable:
        target = vnc_server.ScriptedVncTarget(
            width=VNC_FB_WIDTH,
            height=VNC_FB_HEIGHT,
            name="termiHub integration lane (JPEG)",
            desktop="jpeg",
        )
        vnc_server.set_active_target(target, "jpeg")
        try:
            yield target
        finally:
            vnc_server.set_active_target(None, "jpeg")
            target.close()
        return
    yield fixture


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def vnc_vencrypt_fixtures():
    """VeNCrypt X509 VNC server (TigerVNC Xvnc, profile ``vnc``, port 2502).

    The one fixture that honours client ``SetDesktopSize`` requests, so a
    dynamic-resolution session's remote desktop really follows the tab.
    """
    return _ensure_vnc_service(VNC_VENCRYPT_SERVICE, VNC_VENCRYPT_PORT)


def _rdp_build_missing(what: str) -> None:
    """Skip (or, on the Linux nightly, fail) for an RDP build product that is missing."""
    message = (
        f"RDP sidecar not built: {what}; run scripts/internal/build-system-test-app.sh "
        f"(or ./scripts/build-rdp-sidecar.sh) or set {RDP_HELPER_ENV}"
    )
    # The Linux nightly builds the sidecar (build-system-test-app.sh), so a
    # missing one there is a build gap, not an environment gap (#4315).
    # Keyed on the lane's TERMIHUB_REQUIRE_FIXTURES opt-in rather than on
    # CI alone: the scheduled nightly runs main's copy of the workflow,
    # which lags develop's, and must not red before its copy installs
    # libasound2-dev. The macOS and Windows lanes allowlist no "RDP sidecar
    # not built" skip, so the skip guard fails them instead (#5175).
    if sys.platform.startswith("linux") and skip_guard.require_fixtures():
        pytest.fail(f"{message} ({skip_guard.REQUIRE_FIXTURES_ENV}=1, #4315)")
    pytest.skip(message)


def _use_rdp_helper() -> None:
    """Point every app the harness launches from now on at the built sidecar."""
    helper = find_rdp_helper()
    if helper is None:
        _rdp_build_missing("no termihub-rdp-helper")
    os.environ[RDP_HELPER_ENV] = str(helper)


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def rdp_fixtures():
    """xrdp (TLS, port 2601) + FreeRDP shadow (NLA, port 2602), profile ``rdp``.

    RDP decodes through the separately built ``termihub-rdp-helper`` sidecar,
    which a harness-built app has no copy of next to its executable. So this
    points the app at the sidecar via ``$TERMIHUB_RDP_HELPER`` (inherited by
    every app the harness launches afterwards) and skips the suite when none is
    built — build it with ``./scripts/build-rdp-sidecar.sh`` (the nightly Linux
    lane does, via ``scripts/internal/build-system-test-app.sh``). Readiness is
    an answered X.224 Connection Request on each port, not a bare TCP connect.
    """
    _use_rdp_helper()
    fixture = ComposeFixture()
    try:
        # build=True: the session's input probe lives in the image (startwm.sh),
        # so a stale local image without it must be rebuilt (cached layers make
        # this cheap when nothing changed).
        fixture.ensure(
            RDP_SERVICE,
            ports=[(RDP_HOST, RDP_PORT), (RDP_HOST, RDP_NLA_PORT)],
            build=True,
        )
        wait_for_rdp(RDP_HOST, RDP_PORT, timeout=90.0)
        wait_for_rdp(RDP_HOST, RDP_NLA_PORT, timeout=90.0)
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"RDP container fixture unavailable: {exc}")
    return fixture


@pytest.fixture(scope="session")
def rdp_test_server():
    """The scripted RDP server (``rdp_test_server`` example, #5175), on every OS.

    No container: the sidecar's own scripted server (TLS-only, a throwaway
    self-signed certificate, an activated session held until the client hangs
    up) on a loopback port, so the RDP sidecar is graded on macOS and Windows
    too. Points the app at the built sidecar like :func:`rdp_fixtures`, and
    skips (fails on the Linux nightly) when either was not built. A built
    server that does not come up fails.
    """
    _use_rdp_helper()
    binary = find_rdp_test_server()
    if binary is None:
        _rdp_build_missing("no rdp_test_server example")
    server = RdpTestServer.for_binary(binary)
    try:
        server.start()
    except RdpTestServerUnavailable as exc:
        pytest.fail(f"the RDP test server did not start: {exc}")
    yield server
    server.stop()


@pytest.fixture
@tool_preflight.fixture_needs("socat")
def serial_echo_pair():
    """A host ``socat`` PTY pair with an echo loop on one end (#3682).

    Yields a started :class:`~termihub_harness.SerialEchoPair`: point the app at
    ``pair.app_port`` and every byte it sends is echoed back. Function-scoped
    because a test may kill ``socat`` (``pair.kill_socat()``) to simulate the
    device vanishing. Teardown stops only the processes this fixture started.
    Skips cleanly where ``socat`` is unavailable (Windows, or not installed).
    """
    pair = SerialEchoPair()
    try:
        pair.start()
    except SerialEchoUnavailable as exc:
        pytest.skip(f"virtual serial fixture unavailable: {exc}")
    try:
        yield pair
    finally:
        pair.stop()


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def traceroute_fixtures():
    """Two routers + a target (compose profile ``traceroute``, #4964).

    Returns the :class:`~termihub_harness.TracerouteHops` a trace from this host
    must stream. Skips off Linux, or when the host is not on the Docker bridge,
    or when no container runtime is reachable.
    """
    try:
        return ensure_traceroute_fixture()
    except TracerouteFixtureUnavailable as exc:
        pytest.skip(str(exc))
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"traceroute container fixtures unavailable: {exc}")


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def remote_agent_fixtures():
    """Deployed-agent SSH container (compose profile ``agent``, port 2211), or
    on the macOS and Windows native targets the native sshd with a host agent
    installed (on Windows where the app's PowerShell deploy step puts it, see
    :func:`~termihub_harness.deployed_agent_path`).

    Unlike ``ssh_fixtures``, this bakes a freshly-built ``termihub-agent`` binary
    into the image, so a live connect finds the agent already installed (#995).
    Stages the per-arch static-musl binary into the build context, then builds and
    brings up the ``remote-agent`` service. Skips the suite cleanly when no
    container runtime is reachable *or* the agent cross-build is unavailable — the
    same contract as the other container fixtures, so hosts without the cross
    toolchain (or without Docker) stay green.
    """
    if NATIVE_SSH_TARGET is not None and native_ssh.serves_agent():
        # macOS / Windows native target (#5424, #5511): a host-OS test-hooks
        # agent installed for the native sshd's user stands in for the
        # container's baked-in one.
        try:
            install_native_agent(NATIVE_SSH_TARGET)
        except ContainerRuntimeUnavailable as exc:
            pytest.skip(f"deployed-agent native install unavailable: {exc}")
        return NATIVE_SSH_TARGET
    try:
        stage_remote_agent_binary()
        fixture = ComposeFixture()
        fixture.ensure(
            REMOTE_AGENT_SERVICE, ports=[(SSH_HOST, REMOTE_AGENT_PORT)], build=True
        )
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"deployed-agent container fixture unavailable: {exc}")
    return fixture


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def remote_agent_pending_fixtures():
    """Armed deployed-agent container (compose profile ``agent``, port 2214).

    Same image as ``remote-agent`` but built with ``PENDING_UPDATE_VERSION`` set,
    so every agent it launches stages a ``pending_update`` and announces it on
    attach (the #1546 env hook, delivered via sshd's per-user environment). This
    is the only way to drive the deferred-update banner's "Apply Now →
    deferred/busy" path against a live agent (#1520). Reuses the shared agent
    binary staging, and skips cleanly on the same contract as
    :func:`remote_agent_fixtures`.
    """
    if NATIVE_SSH_TARGET is not None and native_ssh.serves_agent_variants():
        # macOS native target (#5444): the fixture's armed agent-host variant.
        try:
            return native_pending_variant(NATIVE_SSH_TARGET)
        except ContainerRuntimeUnavailable as exc:
            pytest.skip(f"armed deployed-agent native host unavailable: {exc}")
    try:
        stage_remote_agent_binary()
        fixture = ComposeFixture()
        fixture.ensure(
            REMOTE_AGENT_PENDING_SERVICE,
            ports=[(SSH_HOST, REMOTE_AGENT_PENDING_PORT)],
            build=True,
        )
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"armed deployed-agent container fixture unavailable: {exc}")
    return fixture


@pytest.fixture
@tool_preflight.fixture_needs("docker")
def remote_agent_update_swap_fixtures():
    """Armed agent container that can REALLY apply its staged update (port 2218).

    The ``update-swap`` build target of the ``remote-agent`` image (#4083): the
    hook stages a distinguishable copy of the agent signed with the committed
    TEST-ONLY key, with its digest, so the apply passes the production digest
    and signature gates and swaps the installed binary for real. A run mutates the
    container, so it is force-recreated from the image — per *test attempt*, not
    per session (#4092): the lane re-runs a failed test (``--reruns``), and a
    session-scoped container stays swapped after the first attempt, so every
    rerun failed up front on "the staged update must differ from the installed
    agent" and masked the first attempt's real failure. The image build is
    cached, so the recreate costs only a container restart. Returns an
    :class:`AgentSwapHost` for server-side evidence (installed binary digest,
    ``state.json``); on the macOS native target it is the ``swap`` variant,
    reset the same way per attempt (#5444). Skips cleanly on the same contract as
    :func:`remote_agent_fixtures`.
    """
    if NATIVE_SSH_TARGET is not None and native_ssh.serves_agent_variants():
        # macOS native target (#5444): the swap variant, reset per attempt.
        try:
            return native_swap_host(NATIVE_SSH_TARGET)
        except ContainerRuntimeUnavailable as exc:
            pytest.skip(f"real-swap deployed-agent native host unavailable: {exc}")
    try:
        stage_remote_agent_binary()
        ComposeFixture().ensure(
            REMOTE_AGENT_UPDATE_SWAP_SERVICE,
            ports=[(SSH_HOST, REMOTE_AGENT_UPDATE_SWAP_PORT)],
            build=True,
            force_recreate=True,
        )
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"real-swap deployed-agent container fixture unavailable: {exc}")
    return container_swap_host()


@pytest.fixture(scope="session")
@tool_preflight.fixture_needs("docker")
def remote_agent_kbdint_fixtures():
    """Deployed-agent container behind a keyboard-interactive-only sshd (port 2217).

    Same image as ``remote-agent`` built with ``KBDINT_ONLY``: PAM asks the
    password as a keyboard-interactive prompt, so an agent whose auth method is
    "Keyboard-Interactive" connects only once the in-app dialog is answered
    (#3377 / #4005). Reuses the shared agent binary staging, and skips cleanly on
    the same contract as :func:`remote_agent_fixtures`. Returns what the suite
    reads sshd's accept lines from (``logs()``): the container, or on the
    macOS native target the ``kbdint`` variant (#5444).
    """
    if NATIVE_SSH_TARGET is not None and native_ssh.serves_agent_variants():
        # macOS native target (#5444): the keyboard-interactive variant (CI's
        # root sshd only). Its ``logs()`` carry sshd's accept lines.
        try:
            return native_kbdint_variant(NATIVE_SSH_TARGET)
        except ContainerRuntimeUnavailable as exc:
            pytest.skip(f"keyboard-interactive deployed-agent native host unavailable: {exc}")
    try:
        stage_remote_agent_binary()
        ComposeFixture().ensure(
            REMOTE_AGENT_KBDINT_SERVICE,
            ports=[(SSH_HOST, REMOTE_AGENT_KBDINT_PORT)],
            build=True,
        )
    except ContainerRuntimeUnavailable as exc:
        pytest.skip(f"keyboard-interactive deployed-agent fixture unavailable: {exc}")
    return ContainerControl(REMOTE_AGENT_KBDINT_CONTAINER_SUFFIX)


#: Whether the current attempt's call phase passed: a test's declared crash
#: (``expected_crash``, #6374) must have happened only when it did.
_CALL_PASSED = pytest.StashKey[bool]()

#: Attempts of an item whose failure text was already saved this session, so a
#: second failing phase of one attempt appends instead of replacing (#4829).
_RECORDED_ATTEMPTS = pytest.StashKey[set]()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    """On an integration test *failure*, write a failure-artifact bundle.

    Snapshots the live app state (store + terminal buffer) and the captured app
    log into ``tests/system/artifacts/<nodeid>/`` so a failure is diagnosable
    after teardown — essential for CI / headless agent runs where no one watched
    the window. A no-op for passing tests and for non-integration tests (which
    have no app/driver to capture). Capture itself never raises (see
    :func:`write_failure_artifacts`), so it cannot mask the real failure.
    """
    outcome = yield
    report = outcome.get_result()
    # Mark the attempt for the crash guard; its end scans for crashes (#6370).
    if report.when == "setup":
        item.stash[_CALL_PASSED] = False
        crash_guard.watch().begin(item.nodeid, _attempt(item), call.start)
    elif report.when == "teardown":
        crash_guard.watch().end(
            item.nodeid,
            _attempt(item),
            call.stop,
            expectation=crash_guard.expectation_from_marker(
                item.get_closest_marker(crash_guard.EXPECTED_CRASH_MARKER)
            ),
            passed=item.stash.get(_CALL_PASSED, False),
        )
    if report.when == "call":
        item.config._termihub_js_gate.finish(item, report)  # may fail it (#5364)
        item.config._termihub_egress_gate.finish(item, report)  # may fail it (#5388)
        item.stash[_CALL_PASSED] = report.passed
    if not report.failed:
        return
    # An environment refusal ends the OS-input session once (#6148), instead
    # of failing every test of the step the same way.
    stop_on_environment_refusal(item, call, lane=os.environ.get("TERMIHUB_SKIP_GUARD_LANE"))
    instance = getattr(item, "instance", None)
    if instance is None:
        return  # function-style tests manage their own driver/app locally
    driver = getattr(instance, "driver", None)
    app = getattr(instance, "app", None)
    if driver is None and app is None:
        return  # not an integration suite — nothing app-side to capture
    dest = ARTIFACT_ROOT / sanitize_nodeid(item.nodeid)
    # Under --reruns the bundle below is overwritten by every later failing
    # attempt, so keep each attempt's own error text beside it (#4829): a rerun
    # that fails differently must not erase the first attempt's real failure.
    attempt = getattr(item, "execution_count", None)
    if attempt is not None:
        recorded = item.stash.setdefault(_RECORDED_ATTEMPTS, set())
        record = record_failed_attempt(
            dest, attempt, report.when, report.longreprtext, append=attempt in recorded
        )
        recorded.add(attempt)
        if record is not None:
            print(f"\n[rerun-attempt] attempt {attempt} {report.when} failure saved to {record}")
    # A setup failure (a per-test fixture tidying up after an earlier test, e.g.
    # a dialog that would not close) needs the app's state as much as a failing
    # test body does (#6353); a teardown failure runs after the app moved on.
    if report.when not in ("setup", "call"):
        return
    write_failure_artifacts(dest, driver, app)
    print(f"\n[artifacts] wrote failure bundle to {dest}")
