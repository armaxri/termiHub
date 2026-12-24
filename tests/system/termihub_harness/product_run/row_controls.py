"""Grade the run control and state of tunnel and service rows (#5852, #8114), without an app.

The UI review of run ``20261123T215628Z`` found tunnel and service rows whose
grey dot did not say what it meant. Since #8114 a service row is the shared
Connections row: its accessible name says its state ("Docs, Running"), and its
one run control (Start, Stop, Retry, ...) shows beside the "…" while the row is
pointed at, focused or selected, as a connection's Connect does.

:func:`row_control_problems` grades one row from what the app reports: the
state its accessible name ends in, the labels of the run controls in the row's
box (``<kind>-row-<id>``) other than its "…", and their class lists.
"""

from __future__ import annotations

from typing import Optional, Sequence

#: The class that hides a row's actions at rest and shows them on hover/focus.
ROW_ACTIONS_CLASS = "ui-row-actions"


def row_state(aria_label: Optional[str], name: str) -> Optional[str]:
    """The state a row's accessible name ``"<name>, <state>"`` says, or ``None``."""
    prefix = f"{name}, "
    if not aria_label or not aria_label.startswith(prefix):
        return None
    return aria_label[len(prefix) :]


#: State → the run control the row must offer, per row kind.
EXPECTED_CONTROL: dict[str, dict[str, Optional[str]]] = {
    "tunnel": {
        "Stopped": "Start",
        "Starting": "Cancel start",
        "Running": "Stop",
        # Runs, but what it reaches refuses or its pair does not work here (#8499).
        "Failing": "Stop",
        "Reconnecting": "Stop",
        "Waiting": "Don't start",
        "Stopping": None,
        "Offline": "Stop when back",
        "Error": "Retry",
    },
    "server": {
        "Stopped": "Start",
        "Starting": "Cancel start",
        "Running": "Stop",
        "Stopping": None,
        "Waiting": "Don't start",
        "Offline": "Stop when back",
        "Error": "Retry",
    },
}


def row_control_problems(
    kind: str,
    item: str,
    *,
    state: Optional[str],
    run_labels: Sequence[Optional[str]],
    run_classes: Sequence[Optional[str]] = (),
) -> list[str]:
    """Problems with one row's run control and state (empty = pass).

    ``kind`` is ``"tunnel"`` or ``"server"``; ``item`` names the row in the
    messages; ``run_classes`` are the class lists of the run controls.
    """
    states = EXPECTED_CONTROL[kind]
    problems: list[str] = []
    if not state:
        problems.append(f"{item}: the row's name does not say its state")
    elif state not in states:
        problems.append(f"{item}: the row says {state!r}, not a known state")
    labels = [label for label in run_labels if label]
    if states.get(state or "", "") is None:
        # Stop was pressed already: nothing to run.
        if labels:
            problems.append(f"{item}: a {state!r} row offers {labels!r}, not nothing")
        return problems
    if len(labels) != 1:
        problems.append(f"{item}: expected one run control on the row, found {labels!r}")
    elif state in states and labels[0] != states[state]:
        problems.append(f"{item}: a {state!r} row offers {labels[0]!r}, not {states[state]!r}")
    for classes in run_classes:
        if ROW_ACTIONS_CLASS not in (classes or "").split():
            problems.append(f"{item}: the run control shows at rest, not beside the …")
    return problems


def service_row_said(driver, kind: str, item_id: str) -> str:
    """What a service row's one mark says: its state and why (#8114), or ``""``.

    The mark is the reason's (``<kind>-reason-<id>``) when the row says why,
    else its state's (``<kind>-status-<id>``); a stopped row has none.
    """
    for part in ("reason", "status"):
        test_id = f"{kind}-{part}-{item_id}"
        if driver.exists(test_id):
            return (driver.get_attribute(test_id, "aria-label") or "").strip()
    return ""
