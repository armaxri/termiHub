"""Thin base class for system-test *suites*.

A suite is a test class that subclasses :class:`SystemTest`. Each suite gets a
**clean environment set up once** — fresh config dir, a fresh app instance, the
bridge acquired — shared by all the suite's test methods, which run in order
against that one app. After the suite, everything is torn down (housekeeping)
before the next suite starts:

    setup (clean config + launch app) ─► test_a ─► test_b ─► … ─► teardown
                                                                        │
    next suite: setup again ─► …  ◄──────────────────────────────────────┘

The base owns only what *every* suite needs: the per-suite app lifecycle, the
polling primitive :meth:`wait`, and the :meth:`delay4user` watch-along hook. All
UI-driving helpers live in **focused, composable mixins** (issue #831) that a
suite opts into by listing them ahead of ``SystemTest`` in its bases — see
:mod:`termihub_harness.ui`. A typical suite::

    @pytest.mark.integration
    class TestTerminal(TerminalUi, SystemTest):
        def test_echo(self):
            self.ensure_terminal()
            self.run_command("echo hi")
            assert "hi" in self.wait_for_output("hi")

Suites that do not need a real app (pure harness/protocol checks) should drive a
``FakeApp`` instead and not subclass this — see ``tests/test_roundtrip.py``.
"""

from __future__ import annotations

import time
import uuid
from typing import Callable, ClassVar, Optional, Sequence, TypeVar

import pytest

from .artifacts import ARTIFACT_ROOT, sanitize_nodeid
from . import boot_phases, deadlines, os_store, timing
from .external_shims import HandoffShims
from .bridge import DEFAULT_REQUEST_TIMEOUT, Bridge, BridgeError, Driver
from .display import ensure_local_display
from .orchestrator import AppInstance, require_test_bridge_build
from .process_sampler import describe_process_tree

T = TypeVar("T")

DEFAULT_WAIT_TIMEOUT = deadlines.UI_WAIT
DEFAULT_WAIT_INTERVAL = 0.25


def _preserve_app_log(
    request: pytest.FixtureRequest,
    app: AppInstance,
    *,
    banner: str,
    what: str,
) -> None:
    """Surface + persist the app log when the class-scoped app fixture fails.

    The fixture is about to call ``app.cleanup()``, which deletes the config dir
    *and its ``app.log``* — and the failure-artifact hook in ``conftest`` only
    fires for ``call``-phase failures, so a setup-phase failure would otherwise
    leave **no captured app output at all** (the ubuntu WebKitGTK wall in #2646).
    Echo the merged app stdout/stderr to the job log under a greppable ``banner``
    and persist a copy into the failure-artifact bundle so it survives cleanup and
    rides the workflow's artifact upload. Best-effort: capture must never mask the
    original failure.

    ``banner`` names the failing layer so a nightly log is greppable and the two
    shapes behind a setup failure stay separable:

    * ``app-setup-failure`` — the app never launched, or its process exited before
      the in-app TestBridge WebSocket client connected out.
    * ``app-bridge-timeout`` — ``app.start()`` succeeded and the process is still
      alive, but the in-app bridge client never connected within the wait budget
      (the remaining #2646 layer). The captured log then shows what the web
      process / page did: whether it loaded under llvmpipe, whether the loopback
      ``ws://`` dial was blocked (CSP ``connect-src``), etc.
    """
    try:
        log_text = app.read_log()
    except Exception:  # noqa: BLE001 — diagnostics must never raise
        log_text = ""
    if app.pid is not None and app.is_running():
        # A hang in the webview's own start leaves nothing in the app log (#6074):
        # whether its processes exist, and burn CPU, is the only trace of it.
        print(f"\n[{banner}] processes of the app:\n{describe_process_tree(app.pid)}")
        # The app's own startup phases name the layer it is stuck in (#6427).
        print(f"\n[{banner}] {boot_phases.describe_stall(log_text)}")
    print(f"\n[{banner}] {what}; captured app log follows:")
    print(log_text or f"[{banner}] (app log was empty)")
    try:
        dest = ARTIFACT_ROOT / sanitize_nodeid(request.node.nodeid)
        dest.mkdir(parents=True, exist_ok=True)
        (dest / "app.log").write_text(log_text, encoding="utf-8")
    except Exception:  # noqa: BLE001 — best-effort persistence
        pass


class RerunResetError(RuntimeError):
    """The app could not be reset before a rerun attempt (see #4829)."""


def unique_name(purpose: str) -> str:
    """A collision-free connection name, like the old E2E ``uniqueName`` helper.

    Tabs persist across a suite's methods, so each connection needs a distinct
    name to avoid aliasing an earlier method's tab.
    """
    return f"sys-{purpose}-{uuid.uuid4().hex[:8]}"


#: App-wide prompts a test can leave open for the next test of its suite, and
#: the button that answers each (#6256): ``(marker testid, answer testid)``.
#: A connect that never answered the host-key prompt, a relaunch into the
#: restore question, a dirty editor's discard prompt, an unanswered password
#: prompt. Each is answered the way that ends it without side effects.
LEAKED_PROMPTS: tuple[tuple[str, str], ...] = (
    ("ssh-hostkey-prompt", "ssh-hostkey-reject"),
    ("session-restore-dialog", "session-restore-cancel"),
    ("unsaved-changes-dialog", "unsaved-changes-just-close"),
    ("password-prompt-cancel", "password-prompt-cancel"),
)


class SystemTest:
    """Per-suite app lifecycle + the ``wait`` polling primitive (one app per class).

    Combine with the ``*Ui`` mixins from :mod:`termihub_harness.ui` for the actual
    UI-driving helpers; this base deliberately stays small.
    """

    #: Set once per suite by the class-scoped fixture below.
    bridge: ClassVar[Bridge]
    app: ClassVar[AppInstance]
    driver: ClassVar[Driver]

    #: Whether :meth:`delay4user` actually sleeps. Set from ``--delay4user``.
    _delay_enabled: ClassVar[bool] = False

    #: Per-suite default for the bridge command timeout (seconds). The
    #: live-SSH-connect / SFTP suites raise this to
    #: :data:`~termihub_harness.bridge.LIVE_CONNECT_REQUEST_TIMEOUT` because a real
    #: session negotiates while the always-on Docker/``krunkit`` VMs starve the
    #: WKWebView JS thread for >10s, and the default fires mid-negotiation
    #: (issue #2460). Left at the harness default for every other suite so it does
    #: not slow the common path.
    request_timeout: ClassVar[float] = DEFAULT_REQUEST_TIMEOUT

    #: Portable launch flavor for the suite's app (``"marker"`` / ``"data"``, see
    #: :mod:`termihub_harness.portable`), or ``None`` for the normal launch with
    #: an isolated ``TERMIHUB_CONFIG_DIR``. Portable suites (#3691) set it to run
    #: a staged copy of the app that must find its own ``data/`` dir.
    portable_mode: ClassVar[Optional[str]] = None

    #: Redirect the installed-mode profile of a normal launch into the:
    #instance's scratch dir (Linux XDG only; see ``AppInstance``). Suites that:
    #make the app write per-user OS state, such as shell-integration:
    #registration (#3691), set it so a local run stays sandboxed.
    sandbox_profile: ClassVar[bool] = False

    #: Leave the one-time "Open in termiHub" file-manager offer pending in the
    #: suite's fresh profile (#5753). Off by default: the harness counts the
    #: offer as already shown, so its persistent toast stays out of every
    #: screenshot and toast grade. Only a suite that grades the offer sets it.
    file_manager_offer: ClassVar[bool] = False

    #: Answer :data:`LEAKED_PROMPTS` an earlier test left open before each test
    #: starts (#6256). A suite that grades one of them across two tests (opened
    #: in one, answered in the next) turns it off.
    sweep_leaked_prompts: ClassVar[bool] = True

    #: Environment variables the suite's app must not inherit from the harness
    #: (see ``AppInstance``'s ``unset_env``), e.g. ``SSH_AUTH_SOCK`` for a suite
    #: that needs the app to find no SSH agent.
    unset_app_env: ClassVar[tuple[str, ...]] = ()

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        """Environment variables to set for the suite's app, on top of the
        harness's (#4953). Called once per suite, before the app launches.

        Override it to point the app at a suite-owned service, e.g. a private
        ``ssh-agent`` socket as ``SSH_AUTH_SOCK``. Register the service's
        teardown with ``request.addfinalizer``: finalizers added here run after
        the app has exited. A ``pytest.skip`` here skips the whole suite before
        any app starts.
        """
        return {}

    #: Run the suite's app against a throwaway OS credential store (#4929): a
    #: temporary macOS keychain, a private gnome-keyring, or test-scoped items
    #: in Windows Credential Manager (see :mod:`termihub_harness.os_store`).
    #: The store is opened before the app launches and closed after it exits;
    #: tests read it as ``self.os_store``. Skips the suite with the precise
    #: reason when the platform's store cannot be used.
    os_credential_store: ClassVar[bool] = False

    #: Tools to shim on the suite app's ``PATH`` (#4932), e.g. ``("code",
    #: "xdg-open")``: recording launchers that log every hand-off and exit 0
    #: (see :mod:`termihub_harness.external_shims`). Only the app's own ``PATH``
    #: changes; nothing is installed and no OS handler is touched. Tests read the
    #: recorder as ``self.shims``.
    external_app_shims: ClassVar[tuple[str, ...]] = ()

    @pytest.fixture(scope="class", autouse=True)
    @classmethod
    def _system_test_app(cls, request: pytest.FixtureRequest):
        """Clean env + a fresh app for the whole suite; torn down afterward.

        Class-scoped and autouse, so every subclass gets exactly one app shared
        across its test methods. A ``@classmethod`` (not an instance method) so
        the attributes it sets are visible to every test in the suite; assigned
        to ``request.cls`` so each subclass gets its own, not the base. Skips the
        suite if the app is not built.

        In guided-manual runs the app's live log echo is suppressed by default so
        it does not interleave with the operator prompts (``--app-log-echo``
        forces it back on); the log is always captured to ``app.log`` (#957).
        """
        manual = bool(request.config.getoption("manual"))
        force_echo = bool(request.config.getoption("app_log_echo"))
        echo_logs = force_echo or not manual
        suite_env = request.cls.extra_app_env(request)
        store = None
        if request.cls.os_credential_store:
            try:
                store = os_store.open_store()
            except os_store.OsStoreUnavailable as exc:
                pytest.skip(f"OS credential store unavailable: {exc}")
            request.cls.os_store = store
        shims = None
        if request.cls.external_app_shims:
            shims = HandoffShims(request.cls.external_app_shims)
            request.cls.shims = shims
        extra_env = {
            **suite_env,
            **(store.app_env() if store is not None else {}),
            **(shims.app_env() if shims is not None else {}),
        }
        try:
            yield from cls._run_app(request, manual, echo_logs, extra_env or None)
        finally:
            if store is not None:
                store.close()
            if shims is not None:
                shims.close()

    @classmethod
    def _run_app(cls, request, manual: bool, echo_logs: bool, extra_env):
        """Launch the suite's app, yield while the suite runs, then tear it down."""
        try:
            # fresh isolated config dir per suite
            app = AppInstance(
                echo_logs=echo_logs,
                portable=request.cls.portable_mode,
                sandbox_profile=request.cls.sandbox_profile,
                unset_env=request.cls.unset_app_env,
                extra_env=extra_env,
                file_manager_offer=request.cls.file_manager_offer,
            )
        except FileNotFoundError as exc:
            pytest.skip(str(exc))
        # A bridgeless build must fail loudly here, not time out 30s later (#3664).
        require_test_bridge_build(app.binary)
        if manual and not echo_logs:
            print(f"\n[manual] app logs captured (not echoed) at: {app.log_path}")

        # Ensure the app inherits a local X11 display so the X11-forwarding test
        # can negotiate forwarding. XQuartz is only started under --manual (an
        # operator is present); otherwise this just propagates an existing
        # display and is a harmless no-op where none applies (#957).
        display = ensure_local_display(start_if_missing=manual)
        if manual and display:
            print(f"[manual] local X11 display: DISPLAY={display}")

        bridge = Bridge().start()
        try:
            app.start(bridge.port)
        except BaseException:
            # Could not even spawn the app process. Capture the log BEFORE
            # cleanup() deletes it (#2646) — a setup-phase failure never reaches
            # the call-phase failure-artifact hook.
            _preserve_app_log(
                request, app, banner="app-setup-failure", what="app failed to launch"
            )
            bridge.close()
            app.cleanup()
            raise
        try:
            driver = bridge.wait_for_app(request_timeout=request.cls.request_timeout)
        except BaseException:
            # The process launched but never became drivable. Distinguish the two
            # shapes so the nightly log is legible (#2646): a *crash* at launch
            # (process gone) still reads as app-setup-failure; a genuine
            # bridge-timeout (process alive, in-app WS client never dialed out)
            # gets its own greppable [app-bridge-timeout] banner — the remaining
            # ubuntu WebKitGTK layer. Capture BEFORE cleanup() deletes app.log.
            if app.is_running():
                _preserve_app_log(
                    request,
                    app,
                    banner="app-bridge-timeout",
                    what=(
                        "app launched and is still running but its in-app bridge "
                        "client never connected within the wait budget"
                    ),
                )
            else:
                _preserve_app_log(
                    request,
                    app,
                    banner="app-setup-failure",
                    what=f"app process exited (code {app.returncode}) before connecting",
                )
            bridge.close()
            app.cleanup()
            raise

        request.cls.bridge = bridge
        request.cls.app = app
        request.cls.driver = driver
        request.cls._delay_enabled = bool(request.config.getoption("delay4user"))
        try:
            yield
        finally:
            bridge.close()
            app.cleanup()

    # ── Rerun isolation ──────────────────────────────────────────────────────
    @pytest.fixture(autouse=True)
    def _system_test_rerun_reset(self, request: pytest.FixtureRequest):
        """Give every rerun attempt a clean app before it starts (#4829).

        The nightly lane runs under pytest-rerunfailures (``--reruns``), which
        re-runs a failed test against the *same* class-scoped app. Without a
        reset, a rerun inherits whatever the failed attempt left behind (open
        tabs, live sessions) and then fails on that leftover state instead of
        the original bug, and the summary shows only the rerun's failure —
        which is how #4826 came to look like a WebGL problem.

        On a rerun (``execution_count > 1``, set by pytest-rerunfailures) this
        calls :meth:`reset_before_rerun`. If the reset itself fails, the attempt
        errors with a message that says so and points back at the first
        attempt's error, rather than masking it with a precondition failure.
        """
        attempt = int(getattr(request.node, "execution_count", 1) or 1)
        if type(self).sweep_leaked_prompts:
            self._answer_leaked_prompts(request.node.nodeid)
        if attempt > 1:
            try:
                self._recover_dead_driver()
                self.reset_before_rerun()
            except Exception as exc:  # re-raised with the rerun context below
                raise RerunResetError(
                    f"could not reset the app before rerun attempt {attempt} of "
                    f"{request.node.nodeid}: {exc}. This is NOT the test's real "
                    "failure — see the first attempt's error in the RERUN summary "
                    "or in attempt-1-failure.txt in the failure bundle."
                ) from exc
        yield

    def recover_hung_webview(self, nodeid: str) -> None:
        """Relaunch the app when an earlier test left its webview hung (#8104).

        A page that stops answering keeps its bridge socket open, so
        :meth:`_recover_dead_driver` does not see it, and every later test of the
        class (and every rerun) would wait out the full command timeout on the
        same frozen page: nightly 50178119237 lost 11 tests and about two hours of
        the Windows lane to one WebView2 renderer that hung after Save & connect.

        Called before every test and attempt by the ``_hung_webview_guard``
        fixture in ``conftest.py``. A conftest fixture sets up before every
        class-level autouse fixture; pytest orders those by name, so a suite's
        own setup such as ``_connection_suite`` would otherwise drive the hung
        page first.

        It does nothing unless a command timed out since the last check. Then
        one cheap round trip within
        :data:`~termihub_harness.deadlines.HUNG_WEBVIEW_PROBE` tells a slow page
        (it answers, nothing happens) from a hung one (it does not, so the app
        is relaunched and a ``[hung-webview]`` line names the test that
        inherited it). The test that hit the hang has already failed and kept
        its bundle, and the crash guard still counts the app's
        ``renderer-process-gone`` line, so the hang itself is never hidden.
        """
        driver = getattr(type(self), "driver", None)
        take = getattr(driver, "take_timeouts", None)
        if driver is None or not callable(take) or not getattr(driver, "is_connected", True):
            return
        if take() == 0:
            return
        try:
            driver.ping(timeout=deadlines.HUNG_WEBVIEW_PROBE)
        except BridgeError as exc:
            if "timed out" not in str(exc):
                return  # a closed socket: _recover_dead_driver handles it
            print(
                f"\n[hung-webview] {nodeid}: the page did not answer a "
                f"{deadlines.HUNG_WEBVIEW_PROBE:.0f}s health probe after a command of "
                "an earlier test timed out; relaunching the app (#8104)"
            )
            self.restart_app()

    def _answer_leaked_prompts(self, nodeid: str) -> None:
        """Answer an app-wide prompt an earlier test left open (#6256).

        Its overlay would cover every click of this test, which would then fail
        on the leftover instead of on its own steps. Each answer is printed, so
        the test that leaked the prompt can still be found and fixed. Best
        effort: a dead or busy driver is left to the test (and the rerun reset).
        """
        driver = getattr(type(self), "driver", None)
        if driver is None or not getattr(driver, "is_connected", True):
            return
        self._close_leaked_menus(driver, nodeid)
        for marker, answer in LEAKED_PROMPTS:
            try:
                if not driver.exists(marker):
                    continue
                print(
                    f"\n[leaked-prompt] {nodeid} starts with {marker!r} open, left by an "
                    f"earlier test; answering it with {answer!r}"
                )
                driver.click(answer)
            except BridgeError:
                # Closed between the check and the click, or the driver is gone.
                continue

    @staticmethod
    def _close_leaked_menus(driver: Driver, nodeid: str) -> None:
        """Close a Radix menu or listbox an earlier test left open (#6277).

        An open menu makes the rest of the page inert (``pointer-events: none``
        on the body), so the next test's first click fails as "covered by
        <html>". Printed like a leaked prompt, so the test that leaked it can be
        found. Best effort, like the prompt sweep.
        """
        closer = getattr(driver, "close_menus", None)
        if not callable(closer):
            return
        try:
            closed = closer()
        except BridgeError:
            return
        if closed:
            print(
                f"\n[leaked-menu] {nodeid}: an earlier test left a menu open "
                f"({'; '.join(closed)}); closed it with Escape"
            )

    def _recover_dead_driver(self) -> None:
        """Before a rerun, replace a suite driver whose bridge socket closed (#4861).

        A failed attempt can leave the main window's socket closed: its page
        died, or the app did. Every command on that driver then fails at once
        with "bridge connection closed", so the rerun would fail in a fraction
        of a second without testing anything. Rebind to the main window's newer
        connection if its page reconnected; otherwise relaunch the app.
        """
        driver = getattr(self, "driver", None)
        if driver is None or getattr(driver, "is_connected", True):
            return
        replacement = driver.live_replacement()
        if replacement is not None:
            print(
                f"\n[rerun-reset] window {driver.window_label!r} reconnected on a new "
                "socket; rebinding the suite driver to it"
            )
            type(self).driver = replacement
            self._projection_region_subs = {}
            return
        state = "running" if self.app.is_running() else f"exited ({self.app.returncode})"
        print(
            f"\n[rerun-reset] the suite driver's bridge socket is closed and the app "
            f"process is {state}; relaunching the app before the rerun"
        )
        self.restart_app()

    def reset_before_rerun(self) -> None:
        """Hook: return the shared app to a clean state before a rerun attempt.

        A no-op by default, so suites whose tests already tolerate leftover
        state (relative tab counts, explicit per-test resets) are unchanged.
        A suite with a "starts empty" precondition overrides it — e.g. with
        :meth:`~termihub_harness.ui.TabsUi.reset_tabs`. Raise if the reset
        cannot be completed; :meth:`_system_test_rerun_reset` reports it.
        """

    # ── Polling ──────────────────────────────────────────────────────────────
    def wait(
        self,
        predicate: Callable[[], T],
        *,
        timeout: float = DEFAULT_WAIT_TIMEOUT,
        interval: float = DEFAULT_WAIT_INTERVAL,
        what: str = "condition",
    ) -> T:
        """Poll ``predicate`` until it returns truthy, retrying on ``BridgeError``.

        The UI is asynchronous (a shell prints when ready, output streams in), so
        a read right after an action usually needs polling. A ``BridgeError``
        (e.g. "no active terminal" before one exists) counts as "not ready yet".

        ``timeout`` is the op's serial budget; ``deadlines.ui_budget`` raises it to
        the op's own contended deadline on parallel macOS/Windows workers only
        (#3660/#3663). Each wait is recorded as a ``wait:<what>`` timing sample.
        """
        op = timing.wait_label(what)
        budget = deadlines.ui_budget(timeout, op)
        started = time.monotonic()
        deadline = started + budget
        last_error: Optional[BridgeError] = None
        while time.monotonic() < deadline:
            try:
                result = predicate()
                if result:
                    timing.record(op, time.monotonic() - started, budget)
                    return result
            except BridgeError as exc:
                last_error = exc
            time.sleep(interval)
        timing.record(op, time.monotonic() - started, budget, timed_out=True)
        raise AssertionError(f"timed out waiting for {what} (last error: {last_error})")

    def wait_for_own_sessions(self, control, before, *, what: str = "its sshd session") -> set[str]:
        """Poll ``control.new_sessions(before, <this app's PID>)`` until it names
        this app's server-side connection(s), for a server-side drop.

        On a timeout the failure carries ``control.attribution_note()``: the
        app's client ports against the connections seen and the ports mapped
        to them, so a red names the gap rather than "last error: None" (#6882).
        """
        try:
            return self.wait(lambda: control.new_sessions(before, self.app.pid) or False, what=what)
        except AssertionError as exc:
            note = getattr(control, "attribution_note", None)
            if note is None:
                raise
            raise AssertionError(f"{exc}; last poll: {note()}") from None

    # ── Watch-along ──────────────────────────────────────────────────────────
    def delay4user(self, seconds: float = 1.0, reason: str = "") -> None:
        """Sleep so a human can see the last UI change — only under ``--delay4user``.

        A no-op in normal / CI / AI-agent runs (the flag is off), so these calls
        cost nothing there. Set ``seconds`` per call — pass a longer value for
        changes that are harder to spot. Sprinkle calls wherever following along
        matters::

            self.run_command("echo hi")
            self.delay4user(2, reason="watch the output appear")
        """
        if not self._delay_enabled:
            return
        label = f" — {reason}" if reason else ""
        print(f"\n⏸  delay4user: sleeping {seconds:.1f}s{label}", flush=True)
        time.sleep(seconds)

    # ── Lifecycle ────────────────────────────────────────────────────────────
    @property
    def config_dir(self):
        """The suite app's isolated config dir (``TERMIHUB_CONFIG_DIR``)."""
        return self.app.config_dir

    def restart_app(
        self,
        between: Optional[Callable[[], None]] = None,
        *,
        args: Sequence[str] = (),
    ) -> None:
        """Kill and relaunch the app, then re-acquire the bridge for the suite.

        ``between`` runs while the app is down — e.g. to corrupt a config file so
        the relaunch exercises startup recovery (see
        :class:`~termihub_harness.ui.ConfigRecoveryUi`).

        ``args`` are extra command-line arguments for this relaunch only — e.g.
        ``["--workspace", name]`` to launch a saved workspace at startup (#3778).
        """
        def while_down() -> None:
            # The killed app's windows must not be handed out as the relaunch's
            # (a late-closing socket, #6353).
            self.bridge.retire_connections()
            if between is not None:
                between()

        self.app.restart(while_down, args=args)
        self._reacquire_driver()

    def adopt_app_self_restart(self, timeout: float = 60.0) -> None:
        """Follow an app that restarted *itself*, then re-acquire the bridge.

        Call right after the action that makes the app restart on its own (a
        backup restore's "Restore and restart", #4127). Unlike
        :meth:`restart_app` the harness does not kill anything: it waits for the
        app to exit and adopts the process the app relaunched (see
        :meth:`~termihub_harness.orchestrator.AppInstance.adopt_self_restart`),
        so teardown still reaps it.
        """
        self.app.adopt_self_restart(timeout)
        self._reacquire_driver()

    def _reacquire_driver(self) -> None:
        """Bind the suite's driver to the next app connection after a relaunch."""
        type(self).driver = self.bridge.wait_for_app(
            request_timeout=type(self).request_timeout
        )
        # The relaunched page has a fresh ProjectionRecorder, so any projection
        # subscription ids cached by projection_region_cache against the previous
        # page are now invalid. Drop them so the next read re-subscribes rather
        # than replaying a stale id (`no projection subscription "harness:…"`).
        self._projection_region_subs = {}
