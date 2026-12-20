"""Grade the round-3 agent polish (#5980), without an app.

The UI review of run ``20261124T155441Z`` (surface agent, grade 4) left five
P3s:

- Update strip: the secondary "Close" sat beside "Waits for 1 session
  (…) to close." and read as "close the session"; nothing said what "Restart
  agent and update" does to that session; the session name broke at
  " · bash)". The button is now "Later"; the apply button says when the
  update happens ("Update when sessions close" while sessions are open, #7039:
  agent updates wait, they never cut a session off), and each session name in
  the strip's session list stays on one line.
- Disconnected banner: the screen-reader text promised "a new session"
  while Reconnect may resume it (#5953). The live region now announces the
  banner's own visible text ("Agent disconnected. Press Enter to reconnect."),
  which promises neither (#5989).
- Tab titles: tabs stopped growing at 240px, so "sys-pr-agent-24ef8d… ·
  bash" was cut with the strip half empty. Tabs grow to 360px first; the
  tooltip always carries the full title.
- Setup tab: an installed agent's setup tab kept the red disconnected
  plug and the SSH chip stayed in the status bar. The tab now shows its outcome
  (#5992: never the exit code alone) and the chip hides.
- Agent row: a disconnected agent offered the row's Connect icon and a
  "Not connected. Connect" link. The empty line now reads "Not connected."
  (graded by :func:`.agent_rows.empty_state_problems`).

Each ``*_problems`` function returns what is wrong; empty when it passes.
"""

from __future__ import annotations

from typing import Any, Optional, Sequence

from .agent_update_notice import apply_label

#: The strip's secondary button (#5980).
LATER_LABEL = "Later"
#: Twin of ``--tab-max-width`` in ``app/src/styles/variables.css``.
TAB_MAX_WIDTH = 360.0
#: The finished setup tab's status dot.
FINISHED_DOT_CLASS = "tab__state-dot--finished"
#: An ended setup tab's dot (class suffix, label) per outcome (#5992). A failed
#: or cancelled setup draws its notice's icon, not the ended mark (#8282).
OUTCOME_DOTS: dict[str, tuple[str, str]] = {
    "installed": ("finished", "Finished"),
    "failed": ("failed", "Agent setup failed"),
    "cancelled": ("cancelled", "Agent setup cancelled"),
    "checking": ("checking", "Checking the agent…"),
    "unknown": ("unknown", "Agent setup outcome unknown"),
}
#: Twin of ``VIEW_MODE_ENTER_HINT`` in ``TerminalViewModeBanner.tsx``.
RECONNECT_HINT = "Press Enter to reconnect."
#: Rounding slack for box comparisons, in CSS pixels.
EPS = 1.0


def _flat(text: Optional[str]) -> str:
    return " ".join((text or "").split())


# ── update strip ──────────────────────────────────────────────────────────
def update_strip_problems(
    *,
    dismiss: Optional[str],
    apply: Optional[str],
    open_sessions: int,
    name_boxes: Sequence[dict[str, Any]] = (),
    line_height: float = 18.0,
) -> list[str]:
    """The strip offers "Later", says when the update happens, keeps names whole.

    ``dismiss`` is the secondary button's text, ``apply`` the apply button's,
    ``name_boxes`` the measured names in the strip's opened session list
    (``rect``, ``text``) and ``line_height`` the list's line height in CSS
    pixels.
    """
    problems: list[str] = []
    if _flat(dismiss) != LATER_LABEL:
        problems.append(f"the strip's secondary button reads {dismiss!r}, want {LATER_LABEL!r}")
    want = apply_label(open_sessions)
    if _flat(apply) != want:
        problems.append(f"the apply button reads {apply!r}, want {want!r}")
    for box in name_boxes:
        if float(box["rect"]["height"]) > 1.5 * line_height:
            problems.append(f"the session name {box.get('text')!r} breaks across lines")
    return problems


# ── disconnected banner ───────────────────────────────────────────────────
def banner_announcement_problems(
    *, visible: str, announcement: str, agent_disconnected: bool
) -> list[str]:
    """The live region says exactly what the banner shows; after an agent
    disconnect that is the reconnect hint: only the reconnect finds out whether the session
    resumes, so neither a resume nor a new session is promised (#5989)."""
    problems: list[str] = []
    shown, spoken = _flat(visible), _flat(announcement)
    if shown != spoken:
        problems.append(f"the banner shows {shown!r} but announces {spoken!r}")
    for promise in ("new session", "resume"):
        if promise in spoken.lower():
            problems.append(f"the announcement promises a {promise}: {spoken!r}")
    if agent_disconnected and RECONNECT_HINT not in shown:
        problems.append(f"the agent banner does not say {RECONNECT_HINT!r}: {shown!r}")
    return problems


# ── tab titles ────────────────────────────────────────────────────────────
def tab_growth_problems(tab: dict[str, Any], *, strip_free: float) -> list[str]:
    """A tab's title is truncated only when the tab is at its max width or the
    strip is full; its tooltip is the full title.

    ``tab`` is :func:`.tab_labels.measure_tab_label` output plus ``tooltip``
    (the tab's ``title`` attribute); ``strip_free`` the empty width right of
    the last tab in CSS pixels.
    """
    title = tab["title"]
    problems: list[str] = []
    head = tab.get("head")
    clipped = bool(head) and head["scrollWidth"] > head["clientWidth"] + EPS
    width = float(tab["tab"]["width"])
    if clipped and width < TAB_MAX_WIDTH - EPS and strip_free > EPS:
        problems.append(
            f"{title!r} is truncated at {width:.0f}px with {strip_free:.0f}px of the strip free"
        )
    tooltip = tab.get("tooltip")
    if tooltip is not None and not str(tooltip).startswith(title):
        problems.append(f"{title!r}: the tooltip reads {tooltip!r}, not the full title")
    return problems


# ── finished setup tab ────────────────────────────────────────────────────
def setup_tab_icon_problems(
    *, outcome: str, dot_class: str, dot_label: Optional[str], ssh_chip: bool
) -> list[str]:
    """An ended setup tab's dot shows its ``outcome`` and the SSH chip is gone.

    ``outcome`` is the strip's (``installed`` / ``failed`` / ``cancelled`` /
    ``checking`` / ``unknown``, #5992). Only ``installed`` may be green.
    """
    suffix, label = OUTCOME_DOTS[outcome]
    problems: list[str] = []
    if f"tab__state-dot--{suffix}" not in dot_class.split():
        problems.append(f"the {outcome} setup tab's icon is {dot_class!r}, want {suffix!r}")
    if dot_label != label:
        problems.append(f"the {outcome} setup tab's icon reads {dot_label!r}, want {label!r}")
    if ssh_chip:
        problems.append("the status bar still shows the SSH chip after the setup ended")
    return problems
