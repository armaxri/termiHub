"""Measure and grade an agent row around a setup and a live shell (#5906, #5907).

The first UI review loop round (run ``20261124T080801Z``) saw the agent row
show the red dot and "Reconnect" while the setup terminal was installing the
agent and right after "Agent installed", and the row of a
connected agent say "No sessions. Right-click to create one." while a shell
on that agent was open in a tab.

Now a running setup reads "Installing…" (a busy dot and the word beside the
name, no action), a finished one the neutral "Not connected" with Connect,
and a session on an agent is listed under it as soon as it starts.

:func:`read_lifecycle_row` reads the app over the bridge; the ``*_problems``
functions grade those readings without an app.
"""

from __future__ import annotations

from typing import Any, Optional

#: The words a running setup's mark on the agent row starts with ("Installing… 0:42").
INSTALLING = "Installing…"
#: What a not-connected agent's one mark says (#8251), as its line in Services.
OFFLINE = "Offline"
#: The empty line the review saw beside a live agent shell.
NO_SESSIONS = "No sessions"


def read_lifecycle_row(driver: Any, agent_id: str) -> dict[str, Any]:
    """Read agent ``agent_id``'s row: its one mark, its actions, its body text.

    The header is the shared one-line row (#8251): its state is the one mark
    after the name (``agent-state-<id>``), whose words a running setup starts
    with "Installing…".
    """

    def text(test_id: str) -> Optional[str]:
        return driver.get_text(test_id).strip() if driver.exists(test_id) else None

    dot = f"agent-state-{agent_id}"
    label = driver.get_attribute(dot, "aria-label")
    return {
        "dot_class": driver.get_attribute(dot, "class") or "",
        "dot_label": label,
        "installing": INSTALLING if (label or "").startswith(INSTALLING) else None,
        "has_connect": driver.exists(f"agent-connect-{agent_id}"),
        "has_reconnect": driver.exists(f"agent-reconnect-{agent_id}"),
        # The icon, or the reason line's step that replaces it (#6721).
        "has_setup": driver.exists(f"agent-setup-{agent_id}")
        or driver.exists(f"agent-reason-step-setup-{agent_id}"),
        "empty_text": text(f"agent-empty-{agent_id}"),
        "node_text": text(f"agent-node-{agent_id}") or "",
    }


def _red(row: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    if "tree-row-mark--error" in row.get("dot_class", ""):
        problems.append("the row's mark is red (the failure state)")
    if row.get("has_reconnect"):
        problems.append("the row offers Reconnect (the failure action)")
    return problems


def installing_row_problems(row: dict[str, Any]) -> list[str]:
    """What keeps the row from saying a setup is installing; empty when it does."""
    problems = _red(row)
    if row.get("installing") != INSTALLING:
        problems.append(f"the row's mark says {row.get('dot_label')!r}, no {INSTALLING!r}")
    if row.get("has_connect") or row.get("has_setup"):
        problems.append("the row offers Connect / Set up agent while the setup runs")
    return problems


def installed_row_problems(row: dict[str, Any]) -> list[str]:
    """What keeps the row neutral after a successful setup; empty when it is."""
    problems = _red(row)
    if row.get("dot_label") != OFFLINE:
        problems.append(f"the row's mark reads {row.get('dot_label')!r}, not {OFFLINE!r}")
    if not row.get("has_connect"):
        problems.append("the row offers no Connect after the setup succeeded")
    if row.get("installing"):
        problems.append(f"the row still shows {row.get('installing')!r}")
    if row.get("has_setup"):
        problems.append("the row still offers 'Set up agent' after the setup succeeded")
    return problems


def session_list_problems(
    row: dict[str, Any], *, session_titles: list[str], tab_title: str
) -> list[str]:
    """What hides a live agent shell from its agent's row; empty when listed.

    ``session_titles`` are the sessions the app's agents region lists for the
    agent, ``tab_title`` the open shell tab's title.
    """
    problems: list[str] = []
    empty = row.get("empty_text") or ""
    if NO_SESSIONS.lower() in empty.lower():
        problems.append(f"the row says {empty!r} while a shell on the agent is open")
    if tab_title not in session_titles:
        problems.append(f"the agent lists {session_titles}, not the open shell {tab_title!r}")
    elif tab_title not in row.get("node_text", ""):
        problems.append(f"the open shell {tab_title!r} is not shown under the agent's row")
    return problems
