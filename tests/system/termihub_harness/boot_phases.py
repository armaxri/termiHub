"""Read the app's ``boot-phase`` lines and name the layer a stalled launch is in (#6427).

The app writes one line per startup phase of its main window
(``app/src-tauri/src/boot/startup_phases.rs``), e.g.::

    boot-phase main-window-create +3ms: building the main window and its webview (webview 131.0)
    boot-phase setup +5210ms: main window and webview created; setup() starts

The last phase an app reached says which layer it is stuck in, so a bridge
timeout can name it instead of leaving only "no app connected". Keep the phase
names in step with the Rust ``BootPhase`` names (a Rust test pins them).
"""

from __future__ import annotations

import re
from dataclasses import dataclass

#: One phase line; ANSI colour codes are stripped before matching.
_PHASE_RE = re.compile(r"\bboot-phase (?P<name>[a-z-]+) \+(?P<ms>\d+)ms\b")
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")

#: What an app that stopped *after* reaching a phase is waiting on.
STALLED_AFTER: dict[str, str] = {
    "main-window-create": (
        "creating the main window's webview: on Windows the WebView2 runtime starting its "
        "browser process (environment) and creating the controller — compare the "
        "msedgewebview2.exe process ages in the process list"
    ),
    "setup": "the app's own setup() phases (the webview already exists)",
    "setup-done": "the event loop: the main window never started loading the frontend",
    "page-load-started": (
        "loading the frontend page: the webview's renderer never finished the navigation"
    ),
    "page-load-finished": (
        "the frontend's own boot: the page loaded but its bridge client never dialled out"
    ),
}

#: Said when the log has no phase line at all.
NO_PHASE = (
    "no boot-phase line: the app stopped before building its main window "
    "(or the build predates #6427)"
)


@dataclass(frozen=True)
class Phase:
    """One phase the app reached, ``ms`` after its process started."""

    name: str
    ms: int


def parse(log_text: str) -> list[Phase]:
    """The phases in ``log_text``, in log order.

    A log appended across restarts carries one run after another; only the
    last run counts, so the list restarts at each ``main-window-create``.
    """
    phases: list[Phase] = []
    for line in _ANSI_RE.sub("", log_text).splitlines():
        match = _PHASE_RE.search(line)
        if match is None:
            continue
        phase = Phase(match.group("name"), int(match.group("ms")))
        if phase.name == "main-window-create":
            phases = []
        phases.append(phase)
    return phases


def timeline(phases: list[Phase]) -> str:
    """``name +Ns`` for each phase, plus the gap to the one before it."""
    parts = []
    previous = None
    for phase in phases:
        part = f"{phase.name} +{phase.ms / 1000:.1f}s"
        if previous is not None:
            part += f" (gap {(phase.ms - previous.ms) / 1000:.1f}s)"
        parts.append(part)
        previous = phase
    return ", ".join(parts)


def describe_stall(log_text: str) -> str:
    """One paragraph naming the phase a launch that never connected is stuck in."""
    phases = parse(log_text)
    if not phases:
        return NO_PHASE
    last = phases[-1]
    waiting = STALLED_AFTER.get(last.name, f"the step after the unknown phase {last.name!r}")
    return (
        f"last boot phase: {last.name} at +{last.ms / 1000:.1f}s, so it is stuck in {waiting}. "
        f"Phases: {timeline(phases)}"
    )
