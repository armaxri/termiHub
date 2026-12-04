"""Launch the built app once so the job's first graded launch is not a cold one (#6427).

**Why.** On a fresh Windows runner the *first* app launch of a job is far slower
than every later one. The Windows display-grades job (``system-integration.yml``)
showed it in its nightly runs:

=============  ==========================  ==============================
Run            first launch → bridge       2nd launch: build → ``setup``
=============  ==========================  ==============================
45843794373    > 35 s (timed out)           4.2 s
46019773647    > 35 s (timed out)           6.1 s
47353353809    9.9 s (job max)              0.9 s
#3663 sample   16.0 s (lane max)            —
=============  ==========================  ==============================

Later launches connect in ~2 s (p50 2.0–2.5 s). Every launch gets a *fresh*
WebView2 user-data folder (``AppInstance``), so creating that folder is not
what makes the first one slow. In the two timeouts the app sat idle (0.1–0.2 s
CPU in 36 s, host CPU 0–2 %) inside ``tauri::Builder::build``, where the main
window's webview is created: the ``msedgewebview2.exe`` browser process was up
within ~5 s but started no renderer/GPU/utility child for ~30 s. An idle wait
that disappears once the runtime has run once is the WebView2 runtime's cold
start on a fresh VM (its binaries are not in the file cache yet), not the app:
the app's own phases after the webview exists take well under a second.

**What.** This launches the app exactly as a test does (same binary, isolated
config and WebView2 folder), waits for its in-app bridge client to connect —
the real readiness signal, no sleep — with :data:`COLD_START_BUDGET`, prints
the measured time and the app's ``boot-phase`` lines, and stops it. The grades
that follow then start on a warm runtime and keep their normal
:data:`~termihub_harness.deadlines.APP_CONNECT` budget. The Windows bulk
integration lane runs it too (#6437): there the first launch on each xdist
worker was the lane's slowest app-connect in 18 nightlies (5.6–29.5 s against a
p50 of ~2 s), close enough to 35 s that a slower VM would cost a rerun.

Usage (from ``tests/system``)::

    uv run --frozen python -m termihub_harness.webview_warmup [--budget SECONDS]

Exit 0 = the app connected; 1 = it did not (the process list, the stalled boot
phase and the app log are printed); 2 = bad arguments.
"""

from __future__ import annotations

import argparse
import sys
import time
from typing import Optional, Sequence

from . import boot_phases
from .bridge import Bridge
from .orchestrator import AppInstance, require_test_bridge_build
from .process_sampler import describe_process_tree

#: Budget of the cold first launch. The largest *completed* first launch seen is
#: 16.0 s; the two that timed out at 35 s had their renderer start at ~33 s, so
#: they would have connected at roughly 35–40 s. 3 × 40 s leaves room for a
#: slower VM while still failing a launch that genuinely hangs.
COLD_START_BUDGET = 120.0

BANNER = "webview-warmup"


def report_line(elapsed: float, budget: float) -> str:
    """The line that records how long the cold launch took."""
    return f"[{BANNER}] first app launch connected after {elapsed:.1f}s (budget {budget:.0f}s)"


def warm_up(budget: float) -> int:
    """Launch the app once and wait for its bridge client; 0 if it connected."""
    app = AppInstance(echo_logs=False)
    require_test_bridge_build(app.binary)
    bridge = Bridge().start()
    try:
        started = time.monotonic()
        app.start(bridge.port)
        try:
            bridge.wait_for_app(timeout=budget, settle=0)
        except TimeoutError as exc:
            log_text = app.read_log()
            if app.pid is not None and app.is_running():
                print(f"[{BANNER}] processes of the app:\n{describe_process_tree(app.pid)}")
            print(f"[{BANNER}] {exc}; {boot_phases.describe_stall(log_text)}")
            print(f"[{BANNER}] app log:\n{log_text or '(empty)'}")
            return 1
        print(report_line(time.monotonic() - started, budget))
        phases = boot_phases.parse(app.read_log())
        print(f"[{BANNER}] boot phases: {boot_phases.timeline(phases) or '(none logged)'}")
        return 0
    finally:
        bridge.close()
        app.cleanup()


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m termihub_harness.webview_warmup",
        description=(
            "Launch the built test app once and wait for its bridge client, so the "
            "webview runtime is warm before the graded launches."
        ),
    )
    parser.add_argument(
        "--budget",
        type=float,
        default=COLD_START_BUDGET,
        metavar="SECONDS",
        help="how long the cold launch may take to connect (default: %(default)s)",
    )
    args = parser.parse_args(argv)
    if args.budget <= 0:
        parser.error("--budget must be positive")
    return warm_up(args.budget)


if __name__ == "__main__":
    sys.exit(main())
