"""Grades for the product-run steps of the December features (#7325, audit U-04).

Favorites, offline agent favorites, bulk edit, the two-pane transfer view,
Back / Forward and the "No stable release yet" update state were in no
product-run step, so the usability review never saw them. The steps are in
``tests/test_product_run_favorites.py``, ``..._bulk_edit.py``,
``..._transfer_view.py``, ``..._file_history.py`` and ``..._update_states.py``;
this module holds what they grade, as pure functions over values read from
the app, so the grades are unit-tested in the normal lane.

Each function returns the problems found, as sentences; ``[]`` is a pass.
"""

from __future__ import annotations

from typing import Any, Mapping, Optional, Sequence

Rect = Mapping[str, float]

#: The marker of a field whose selected connections differ (``BulkEditConnectionsDialog``).
MIXED = "(mixed)"
#: The smallest width at which a transfer pane still shows name and size.
MIN_PANE_WIDTH = 240.0
#: The 800x600 window the layout must survive (the smallest supported size).
NARROW_WINDOW = (800, 600)


def _right(rect: Rect) -> float:
    return rect["x"] + rect["width"]


def _bottom(rect: Rect) -> float:
    return rect["y"] + rect["height"]


# ── favorites ─────────────────────────────────────────────────────────────
def favorites_group_problems(
    group: Optional[Rect], tree: Optional[Rect], listed: Sequence[str], starred: Sequence[str]
) -> list[str]:
    """The pinned group: shown above the tree, listing exactly the starred names."""
    if group is None:
        return ["nothing is pinned: the Favorites group is not shown"]
    problems = []
    if tree is not None and group["y"] >= tree["y"]:
        problems.append(
            f"the Favorites group (y={group['y']:.0f}) is not above the saved tree "
            f"(y={tree['y']:.0f})"
        )
    missing = [name for name in starred if name not in listed]
    extra = [name for name in listed if name not in starred]
    if missing:
        problems.append(f"starred but not listed: {', '.join(missing)}")
    if extra:
        problems.append(f"listed but not starred: {', '.join(extra)}")
    return problems


def offline_agent_row_problems(line: str, agent_name: str, state_word: str) -> list[str]:
    """An agent favorite while its agent is offline names the agent and its state."""
    problems = []
    if agent_name not in line:
        problems.append(f"the row does not say which agent it is on: {line!r}")
    if state_word not in line:
        problems.append(f"the row does not say the agent is {state_word.lower()}: {line!r}")
    return problems


def failed_open_problems(
    toasts: str, agent_name: str, *, row_listed: bool, opened_tabs: int
) -> list[str]:
    """Opening a favorite whose agent cannot be reached says so and changes nothing."""
    problems = []
    if agent_name not in toasts:
        problems.append(f"no notice names the agent that did not connect; toasts: {toasts!r}")
    if not row_listed:
        problems.append("the favorite was dropped because its agent did not connect")
    if opened_tabs:
        problems.append(f"{opened_tabs} tab(s) opened although the agent did not connect")
    return problems


# ── bulk edit ─────────────────────────────────────────────────────────────
def mixed_field_problems(
    labels: Sequence[str], value: str, placeholder: Optional[str], *, field: str = "Username"
) -> list[str]:
    """A field the selected connections differ in is empty and marked (mixed)."""
    problems = []
    if f"{field} {MIXED}" not in labels:
        problems.append(f"the {field} label does not say {MIXED}; labels: {list(labels)}")
    if value:
        problems.append(f"the {field} field shows {value!r} although the values differ")
    if placeholder != MIXED:
        problems.append(f"the {field} placeholder is {placeholder!r}, not {MIXED}")
    return problems


def skip_note_problems(note: Optional[str], skipped: Sequence[str]) -> list[str]:
    """The dialog names the connections the SSH fields do not apply to."""
    if not skipped:
        return [] if not note else [f"a skip note shows with nothing to skip: {note!r}"]
    if not note:
        return [f"no note says that {', '.join(skipped)} will be skipped"]
    return [f"the skip note does not name {name!r}: {note!r}" for name in skipped if name not in note]


def undo_toast_problems(
    text: Optional[str], *, changed: int, skipped: Sequence[str], has_undo: bool
) -> list[str]:
    """One result toast: how many changed, which were skipped, and an Undo."""
    if text is None:
        return ["the bulk edit showed no result toast"]
    problems = []
    if str(changed) not in text:
        problems.append(f"the toast does not count the {changed} changed connections: {text!r}")
    problems += [f"the toast does not name skipped {name!r}: {text!r}" for name in skipped if name not in text]
    if not has_undo:
        problems.append("the toast offers no Undo")
    return problems


# ── transfer view ─────────────────────────────────────────────────────────
def pane_fit_problems(
    view: Rect, local: Rect, remote: Rect, viewport: tuple[float, float]
) -> list[str]:
    """Both panes are inside the window, side by side, each wide enough to read."""
    problems = []
    width, height = viewport
    for name, rect in (("local", local), ("remote", remote)):
        if rect["width"] < MIN_PANE_WIDTH:
            problems.append(
                f"the {name} pane is {rect['width']:.0f}px wide (under {MIN_PANE_WIDTH:.0f}px)"
            )
        if rect["x"] < -0.5 or _right(rect) > width + 0.5:
            problems.append(
                f"the {name} pane ({rect['x']:.0f}..{_right(rect):.0f}) leaves the "
                f"{width:.0f}px window"
            )
        if _bottom(rect) > height + 0.5:
            problems.append(f"the {name} pane ends at y={_bottom(rect):.0f}, below the window")
    if _right(local) > remote["x"] + 0.5 and _right(remote) > local["x"] + 0.5:
        if _bottom(local) > remote["y"] + 0.5 and _bottom(remote) > local["y"] + 0.5:
            problems.append("the local and remote panes overlap")
    if _right(view) > width + 0.5:
        problems.append(f"the view is {view['width']:.0f}px wide in a {width:.0f}px window")
    return problems


def empty_remote_problems(notice: Optional[str], *, local_rows: int, has_action: bool) -> list[str]:
    """Without a remote the view says what to do, and the local pane still lists."""
    problems = []
    if not notice:
        problems.append("the remote pane is blank: no line says how to get a remote")
    if not has_action:
        problems.append("the empty remote pane offers nothing to click (no picker, no connect)")
    if local_rows <= 0:
        problems.append("the local pane lists nothing while the remote is not chosen")
    return problems


def idle_copy_arrow_problems(arrows: Mapping[str, tuple[bool, Optional[str]]]) -> list[str]:
    """Without a remote each copy arrow is off and its name says why (#7547).

    ``arrows`` maps an arrow's name to ``(disabled, aria_label)``. The label of
    an arrow that is off carries the reason after a colon, like the remote
    desktop's Files button (#7527).
    """
    problems = []
    for name, (disabled, label) in arrows.items():
        if not disabled:
            problems.append(f"the {name} arrow is enabled with nothing to copy to")
        elif not label or ":" not in label or not label.split(":", 1)[1].strip():
            problems.append(f"the {name} arrow is off but does not say why: {label!r}")
    return problems


def conflict_prompt_problems(
    message: Optional[str],
    name: str,
    *,
    has_replace: bool,
    has_cancel: bool,
    has_keep_both: bool = True,
) -> list[str]:
    """Copying onto an existing name asks first and names what would be replaced.

    The question is the file browser's shared one (#8039): it also offers to
    keep both copies.
    """
    if message is None:
        return [f"copying {name!r} onto an existing file asked nothing"]
    problems = []
    if name not in message:
        problems.append(f"the prompt does not name {name!r}: {message!r}")
    if not has_replace:
        problems.append("the prompt has no Replace button")
    if not has_cancel:
        problems.append("the prompt has no way to cancel")
    if not has_keep_both:
        problems.append("the prompt has no Keep both")
    return problems


# ── Back / Forward ────────────────────────────────────────────────────────
def history_button_problems(
    states: Sequence[Mapping[str, Any]], expected: Sequence[tuple[bool, bool]]
) -> list[str]:
    """Back / Forward are offered exactly when there is a folder to go to.

    ``states`` are the ``{"at", "back", "forward"}`` reads along the walk,
    ``expected`` the ``(back, forward)`` each should show.
    """
    if len(states) != len(expected):
        return [f"{len(states)} states were read, {len(expected)} were expected"]
    problems = []
    for state, (back, forward) in zip(states, expected):
        for name, want in (("back", back), ("forward", forward)):
            if bool(state.get(name)) != want:
                problems.append(
                    f"at {state.get('at')}: {name.capitalize()} is "
                    f"{'offered' if state.get(name) else 'not offered'}, expected "
                    f"{'offered' if want else 'not offered'}"
                )
    return problems


def history_tooltip_problems(label: Optional[str], target_folder: str) -> list[str]:
    """An enabled Back / Forward button names the folder it opens."""
    if not label:
        return ["the button has no accessible name"]
    return [] if target_folder in label else [
        f"the button does not name the folder it opens ({target_folder!r}): {label!r}"
    ]


# ── updates ───────────────────────────────────────────────────────────────
def no_stable_release_problems(
    latest: Optional[str], *, offers_download: bool, last_checked: Optional[str]
) -> list[str]:
    """A feed with no stable release is a state of its own (#7233)."""
    problems = []
    if latest != "No stable release yet":
        problems.append(f"the Latest version row reads {latest!r}")
    if offers_download:
        problems.append("the page offers a version to download although none is published")
    if not last_checked or last_checked == "Never":
        problems.append(f"the check is not shown as done: Last checked reads {last_checked!r}")
    return problems
