"""Measure and grade the Remote agents rows (#5851).

The second product run's UI review saw agent names cut short by a text
"Connect" button (R-015, R-047), a description indented unlike connection
descriptions (R-047), a connected agent's four bare icons over "No sessions.
Right-click to create one." (R-013), and a red error triangle with focus on
Close for the routine "agent not installed yet" first run (R-094, R-095).

Now every agent action is an icon button (Connect, Reconnect, Set up agent,
Cancel; "+" and one "…" menu once connected), the description shares the
name's text column, the empty states end in a link naming their action, and
"not installed" is a neutral row state whose one next step, Set up agent,
opens the setup wizard; there is no "Show error" and so no error dialog for
it (#6692), and the expanded row says it once (#7262).

:func:`read_agent_row` reads the app over the bridge; the ``*_problems``
functions grade those readings without an app.
"""

from __future__ import annotations

import time
from typing import Any, Literal, Optional

#: The most action buttons that may sit beside an agent's name.
MAX_ROW_ACTIONS = 2
#: Rounding slack for box comparisons, in CSS pixels.
EPS = 1.0


#: The class an agent's node carries while its row is expanded.
EXPANDED_CLASS = "connection-list__group--expanded"

#: What an expanded, content-free agent row shows under its header: its empty
#: line, or, for an agent that is not installed, only its reason line (#7262).
ExpandedState = Literal["empty", "not-installed"]


def _ids(agent_id: str) -> dict[str, str]:
    return {
        "node": f"agent-node-{agent_id}",
        "header": f"agent-header-{agent_id}",
        "name": f"agent-name-{agent_id}",
        "description": f"agent-description-{agent_id}",
        "dot": f"agent-state-{agent_id}",
        "empty": f"agent-empty-{agent_id}",
        "reconnect": f"agent-reconnect-{agent_id}",
        "setup": f"agent-setup-{agent_id}",
        # The reason line's step is the row's one Set up action (#6721).
        "setup_step": f"agent-reason-step-setup-{agent_id}",
        "empty_setup": f"agent-empty-setup-{agent_id}",
        "reason": f"agent-reason-{agent_id}",
        "more": f"agent-more-{agent_id}",
    }


def _is_expanded(driver: Any, agent_id: str) -> bool:
    classes = (driver.get_attribute(_ids(agent_id)["node"], "class") or "").split()
    return EXPANDED_CLASS in classes


def expand_agent_row(driver: Any, agent_id: str) -> None:
    """Expand agent ``agent_id``'s row unless it is expanded already.

    The node's own class says whether it is: a line under the header does not.
    The reason line shows on a collapsed row too, and a not-installed row has
    no empty line (#7262), so toggling on a missing line collapsed that row.
    """
    if not _is_expanded(driver, agent_id):
        driver.click(_ids(agent_id)["name"])  # the row's toggle


def expanded_row_ready(driver: Any, agent_id: str, *, state: ExpandedState = "empty") -> bool:
    """Whether the expanded row shows what ``state`` puts under its header.

    ``"empty"``: the row's empty line. ``"not-installed"``: its reason line,
    which says it once with the one Set up agent; no empty line renders in that
    state (#7262), so there is none to wait for.
    """
    if not _is_expanded(driver, agent_id):
        return False
    ids = _ids(agent_id)
    return driver.exists(ids["reason" if state == "not-installed" else "empty"])


class RowExpander:
    """A wait condition that expands a row and re-expands it if it was lost.

    One click is not enough on a slow runner (#7310): a row whose agent just
    connected can re-render and come back collapsed, and the wait for its
    empty line then times out on a collapsed row. Called once per poll, this
    clicks the toggle when the row is collapsed and its last click is older
    than ``retry_after`` seconds. It never clicks an expanded row, so it never
    collapses one. Returns :func:`expanded_row_ready`.
    """

    def __init__(
        self,
        driver: Any,
        agent_id: str,
        *,
        state: ExpandedState = "empty",
        retry_after: float = 2.0,
        clock: Any = time.monotonic,
    ) -> None:
        self._driver = driver
        self._agent_id = agent_id
        self._state: ExpandedState = state
        self._retry_after = retry_after
        self._clock = clock
        self._last_click: Optional[float] = None
        self.clicks = 0

    def __call__(self) -> bool:
        if expanded_row_ready(self._driver, self._agent_id, state=self._state):
            return True
        if _is_expanded(self._driver, self._agent_id):
            return False
        now = self._clock()
        if self._last_click is None or now - self._last_click >= self._retry_after:
            self._driver.click(_ids(self._agent_id)["name"])  # the row's toggle
            self._last_click = now
            self.clicks += 1
        return False


def expanded_row_wait_label(state: ExpandedState = "empty") -> str:
    """What a wait for :func:`expanded_row_ready` is waiting for, for its timeout message."""
    return "the expanded row's reason line" if state == "not-installed" else "the agent's empty line"


#: A saved agent connection's row, its context-menu Delete and the confirm button.
DEFINITION_ROW = "agent-definition-{def_id}"
DEFINITION_DELETE = "context-agent-def-delete"
CONFIRM_DELETE = "confirm-delete-confirm"


class SavedListClearer:
    """A wait condition that empties a connected agent's saved list, then sees its empty line.

    An agent creates a "Default shell" connection on its first start, so a
    just-installed, connected agent is never empty: its row lists that
    connection and no "No connections yet" line renders (#7453 made the line
    wait for the loaded list instead of showing while it loaded). Called once
    per poll, this expands the row like :class:`RowExpander`, then takes one
    step: confirm an open delete dialog, or right-click the first saved
    connection on screen and choose Delete. It is ready once the expanded row
    shows its empty line. ``definition_ids`` returns the agent's saved
    connection ids (re-read on every poll; ids no longer on screen are skipped).
    """

    def __init__(
        self,
        driver: Any,
        agent_id: str,
        definition_ids: Any,
        *,
        retry_after: float = 2.0,
        clock: Any = time.monotonic,
    ) -> None:
        self._driver = driver
        self._agent_id = agent_id
        self._definition_ids = definition_ids
        self._expander = RowExpander(driver, agent_id, retry_after=retry_after, clock=clock)
        self._pending: Optional[str] = None
        self.deleted: list[str] = []

    def __call__(self) -> bool:
        if not _is_expanded(self._driver, self._agent_id):
            return self._expander()
        if self._driver.exists(CONFIRM_DELETE):
            self._driver.click(CONFIRM_DELETE)
            if self._pending is not None:
                self.deleted.append(self._pending)
                self._pending = None
            return False
        for def_id in self._definition_ids():
            row = DEFINITION_ROW.format(def_id=def_id)
            if self._driver.exists(row):
                self._driver.context_menu(row)
                if self._driver.exists(DEFINITION_DELETE):
                    self._driver.click(DEFINITION_DELETE)
                    self._pending = def_id
                return False
        return expanded_row_ready(self._driver, self._agent_id)


def read_agent_row(driver: Any, agent_id: str) -> dict[str, Any]:
    """Read agent ``agent_id``'s row: name and description boxes, buttons, state, empty line."""
    ids = _ids(agent_id)

    def measured(test_id: str, descendants: Optional[str] = None) -> Optional[dict[str, Any]]:
        return driver.measure_element(test_id, descendants) if driver.exists(test_id) else None

    header = measured(ids["header"], "buttons") or {}
    return {
        "name": measured(ids["name"]),
        "description": measured(ids["description"]),
        # The toggle is a button too; only the actions beside it count.
        "buttons": [
            b for b in header.get("items") or []
            if b.get("visible", True) and b.get("label")
        ],
        "dot_class": driver.get_attribute(ids["dot"], "class") or "",
        "dot_label": driver.get_attribute(ids["dot"], "aria-label"),
        "empty_text": driver.get_text(ids["empty"]).strip() if driver.exists(ids["empty"]) else None,
        "has_reconnect": driver.exists(ids["reconnect"]),
        "has_setup": driver.exists(ids["setup"]) or driver.exists(ids["setup_step"]),
        # Every Set up agent control the row shows (#7262: one, not two).
        "setup_controls": [
            key for key in ("setup", "setup_step", "empty_setup") if driver.exists(ids[key])
        ],
        "reason_text": (
            driver.get_text(ids["reason"]).strip() if driver.exists(ids["reason"]) else None
        ),
        "has_more": driver.exists(ids["more"]),
    }


def row_width_problems(row: dict[str, Any], name: str) -> list[str]:
    """What keeps the agent's name from having the row (R-015, R-047); empty when it has.

    The name shows in full (no ellipsis), every action beside it is an icon
    without visible text, at most :data:`MAX_ROW_ACTIONS` of them, and a
    description starts exactly under the name.
    """
    problems: list[str] = []
    box = row.get("name")
    if not box:
        return ["the agent row shows no name"]
    shown = (box.get("text") or "").strip()
    if shown != name:
        problems.append(f"the row shows {shown!r}, not the name {name!r}")
    if (box.get("scrollWidth") or 0) > (box.get("clientWidth") or 0) + EPS:
        problems.append(
            f"the name is cut short ({box.get('clientWidth')}px of {box.get('scrollWidth')}px)"
        )
    actions = [b for b in row.get("buttons") or [] if b.get("label") != name]
    worded = [b.get("text", "").strip() for b in actions if (b.get("text") or "").strip()]
    if worded:
        problems.append(f"text buttons take the name's width: {worded}")
    if len(actions) > MAX_ROW_ACTIONS:
        labels = [b.get("label") for b in actions]
        problems.append(f"{len(actions)} buttons beside the name ({labels}), at most "
                        f"{MAX_ROW_ACTIONS}")
    desc = row.get("description")
    if desc:
        dx = desc["rect"]["x"] - box["rect"]["x"]
        if abs(dx) > EPS:
            problems.append(f"the description starts {dx:+.0f}px from the name")
    return problems


#: An expanded, disconnected agent's empty line: no second Connect (#5980).
DISCONNECTED_EMPTY = "Not connected."


def empty_state_problems(text: Optional[str], *, state: str, host: str = "") -> list[str]:
    """What is wrong with an expanded agent's empty line (R-013); empty when fine.

    ``state`` is ``"connected"`` (nothing saved yet: a New connection link),
    ``"not-installed"`` (names ``host`` and Set up agent) or ``"disconnected"``
    (just "Not connected.": the row's own Connect action is the one way to
    connect, #5980). Never a right-click hint.
    """
    if text is None:
        return ["the expanded agent shows no empty-state line"]
    problems: list[str] = []
    if "right-click" in text.lower():
        problems.append(f"the empty state hides its action behind right-click: {text!r}")
    if state == "disconnected":
        if text.strip() != DISCONNECTED_EMPTY:
            problems.append(
                f"the empty state reads {text!r}, want {DISCONNECTED_EMPTY!r} (the row's "
                "Connect action is the only connect affordance)"
            )
        return problems
    action = {"connected": "New connection", "not-installed": "Set up agent"}[state]
    if not text.endswith(action):
        problems.append(f"the empty state does not end in the {action!r} link: {text!r}")
    if state == "not-installed" and host and host not in text:
        problems.append(f"the empty state does not name the host {host!r}: {text!r}")
    return problems


def not_installed_row_problems(row: dict[str, Any]) -> list[str]:
    """What makes "agent not installed" look like an error (R-095); empty when neutral."""
    problems: list[str] = []
    if "status-dot--disconnected" in row.get("dot_class", ""):
        problems.append("the row's dot is red for an agent that is just not installed yet")
    if row.get("dot_label") != "Agent not installed":
        problems.append(f"the dot reads {row.get('dot_label')!r}, not 'Agent not installed'")
    if row.get("has_reconnect"):
        problems.append("the row offers Reconnect instead of the next step")
    if not row.get("has_setup"):
        problems.append("the row offers no 'Set up agent'")
    return problems


def not_installed_once_problems(row: dict[str, Any]) -> list[str]:
    """What says "not installed" more than once on an expanded row (#7262); empty when once.

    The reason line says it and offers Set up agent (#6721); the empty line
    under it must not repeat it in other words with a second Set up agent.
    """
    problems: list[str] = []
    controls = row.get("setup_controls") or []
    if len(controls) > 1:
        problems.append(f"the row offers Set up agent {len(controls)} times: {controls}")
    texts = [t for t in (row.get("reason_text"), row.get("empty_text")) if t]
    sentences = sum(t.lower().count("not installed") for t in texts)
    if sentences > 1:
        problems.append(f"the row says 'not installed' {sentences} times: {texts}")
    if sentences == 0:
        problems.append("the expanded row does not say the agent is not installed")
    return problems


def not_installed_empty_line_problems(row: dict[str, Any]) -> list[str]:
    """What an expanded not-installed row shows under its reason line (#7262); empty when nothing.

    The reason line is the row's whole message. Any empty line under it is a
    second line for the same state, whatever its words.
    """
    text = row.get("empty_text")
    if text is None:
        return []
    return [f"the not-installed row shows a second line under its reason line: {text!r}"]


def not_installed_steps_problems(*, has_error_step: bool, setup_opens_wizard: bool) -> list[str]:
    """What is wrong with the next steps of a "not installed" row; empty when fine.

    A host without the agent is the normal first run, not an error (#6692): its
    reason line offers Set up agent and no "Show error" leading to an error
    dialog (R-094, R-095). ``has_error_step`` is whether the line offers Show
    error; ``setup_opens_wizard`` whether its Set up agent opened the wizard.
    """
    problems: list[str] = []
    if has_error_step:
        problems.append("the not-installed row offers 'Show error', as for a failure (#6692)")
    if not setup_opens_wizard:
        problems.append("the row's 'Set up agent' did not open the setup wizard")
    return problems


def connected_actions_problems(row: dict[str, Any], menu_entries: list[str]) -> list[str]:
    """A connected agent shows "+" and "…" only, the rest in the menu (R-013)."""
    problems: list[str] = []
    labels = [b.get("label") or "" for b in row.get("buttons") or []]
    actions = [lbl for lbl in labels if lbl == "New connection" or lbl.startswith("More actions")]
    stray = [lbl for lbl in labels if lbl not in actions]
    if "New connection" not in actions:
        problems.append("the connected agent shows no '+' (New connection)")
    if not any(lbl.startswith("More actions") for lbl in actions):
        problems.append("the connected agent shows no '…' menu")
    if stray:
        problems.append(f"bare icons beside the name besides '+' and '…': {stray}")
    # An entry's text may carry its description line after the label
    # ("DisconnectBackground sessions keep running.", #7123).
    for entry in ("New folder", "Disconnect", "Shut down agent…"):
        if not any(e == entry or e.startswith(entry) for e in menu_entries):
            problems.append(f"the '…' menu lacks {entry!r}")
    return problems
