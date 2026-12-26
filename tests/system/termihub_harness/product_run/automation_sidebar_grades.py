"""Grade the Automations sidebar (#5818, slice 6), without an app.

One list replaced the Macros and Workflows sidebars. The functions here grade
what a live run reads over the bridge; each returns a list of problems, empty
when the surface passes.
"""

from __future__ import annotations

import re
from typing import Any, Mapping, Optional, Sequence

from .grades import row_leftover_text

#: Words of the two views the sidebar replaced; nothing in it may say them.
OLD_WORDS = re.compile(r"\b(macro|workflow)s?\b", re.IGNORECASE)
#: Every entry of a row's "…" menu, in order. No "Export…": lists move to a
#: file from Settings > Import & migration only (#8201).
MENU = (
    "run",
    "run-on",
    "schedule",
    "history",
    "edit",
    "duplicate",
    "use-in-new",
    "delete",
)
#: Entries only an automation that just types keystrokes offers.
KEYSTROKES_ONLY = frozenset({"use-in-new"})
#: The least a name keeps at the narrowest sidebar, in CSS pixels.
MIN_NAME_PX = 40.0
#: Rounding slack for box comparisons, in CSS pixels.
EPS = 1.0

Rect = Mapping[str, float]


def copy_problems(where: str, *texts: Optional[str]) -> list[str]:
    """Copy that still names a macro or a workflow."""
    return [
        f"{where} says {match.group(0)!r}: {text!r}"
        for text in texts
        if text and (match := OLD_WORDS.search(text))
    ]


def list_problems(listed: Sequence[str], expected: Sequence[str]) -> list[str]:
    """Every expected automation is in the one list, once."""
    problems = [f"{i} is not in the list" for i in expected if i not in listed]
    problems += [f"{i} is listed {listed.count(i)} times" for i in set(listed) if listed.count(i) > 1]
    return problems


def row_text_problems(text: str, name: str, description: str = "", marker: str = "") -> list[str]:
    """A row shows its name first, its description and its markers, nothing else (#5757)."""
    shown = " ".join(text.split())
    problems = []
    if not shown.startswith(name):
        problems.append(f"the row starts with {shown[:40]!r}, not its name {name!r}")
    left = row_leftover_text(shown, [name, description, marker])
    if left:
        problems.append(f"settings text on the row: {left!r}")
    return problems


def _right(rect: Rect) -> float:
    return float(rect["x"]) + float(rect["width"])


def _middle(rect: Rect) -> float:
    return float(rect["y"]) + float(rect["height"]) / 2


#: The tallest a one-line tree row may be, in CSS pixels (a Connections row is 22).
ONE_LINE_PX = 30.0


def row_layout_problems(m: Mapping[str, Any]) -> list[str]:
    """An automation row at rest is a Connections row (#8097).

    One line: the row is no taller than a tree row, its name keeps its room and
    lies inside the row and the sidebar, and Run and "…" do not show until the
    row is pointed at or focused.

    ``m`` holds rects ``sidebar``, ``row`` and ``name``, and ``runOpacity`` and
    ``moreOpacity``, the hover actions' opacity at rest (``None`` for a row
    without that action).
    """
    problems = []
    name, row = m["name"], m["row"]
    if float(name["width"]) < MIN_NAME_PX:
        problems.append(f"the name keeps only {float(name['width']):.0f}px")
    if float(row["height"]) > ONE_LINE_PX:
        problems.append(f"the row is {float(row['height']):.0f}px tall, more than one line")
    if not float(row["y"]) - EPS <= _middle(name) <= float(row["y"]) + float(row["height"]) + EPS:
        problems.append("the name is not on the row's line")
    if _right(name) > _right(m["sidebar"]) + EPS:
        problems.append("the name runs outside the sidebar")
    for part in ("run", "more"):
        opacity = m.get(f"{part}Opacity")
        if opacity is not None and str(opacity) != "0":
            problems.append(f"the row's {part} shows at rest")
    return problems


def menu_problems(entries: Sequence[str], *, keystrokes: bool) -> list[str]:
    """The row's menu offers every action the two old sidebars had, as text."""
    want = [e for e in MENU if keystrokes or e not in KEYSTROKES_ONLY]
    return [f"the menu lacks {e!r}" for e in want if e not in entries] + [
        f"the menu offers {e!r} to an automation it does not fit"
        for e in entries
        if e in KEYSTROKES_ONLY and not keystrokes
    ]


#: The sidebar views that became one, per settings step: v4 (#5818), v5 (#6028).
_MERGED_VIEWS = (
    (("macros", "workflows"), "automations"),
    (("tunnels", "services"), "services"),
)


def migrated_layout_problems(before: Sequence[str], after: Sequence[str]) -> list[str]:
    """The hidden activity-bar views after the settings migration.

    Both views of a pair hidden: the one that replaced them is hidden, where the
    first one was. One hidden: it shows. The other hidden views keep their order.
    """
    want = list(before)
    for pair, merged in _MERGED_VIEWS:
        both = set(pair) <= set(want)
        kept: list[str] = []
        placed = False
        for view in want:
            if view not in pair:
                kept.append(view)
            elif both and not placed:
                placed = True
                kept.append(merged)
        want = kept
    return [] if list(after) == want else [f"hidden views {list(after)}, want {want}"]


def side_by_side_problems(
    *,
    running: Sequence[str],
    asked: bool,
    stopped: Optional[Mapping[str, Any]],
    stopped_by: str,
) -> list[str]:
    """Step-by-step runs in two terminals, then a third in one of them (#6042).

    ``running`` names the automations that ran at once in the two terminals,
    ``asked`` whether starting the second was put to the user, ``stopped`` the
    History record of the run the third one replaced, ``stopped_by`` its name.
    """
    problems: list[str] = []
    if len(running) != 2:
        problems.append(f"{len(running)} run(s) at once in two terminals, not 2: {list(running)}")
    if asked:
        problems.append("starting a run in another terminal asked to stop the first")
    if stopped is None:
        problems.append("no History record of the replaced run")
        return problems
    if stopped.get("status") != "cancelled":
        problems.append(f"the replaced run ended {stopped.get('status')!r}")
    want = f"“{stopped_by}” was started in this terminal"
    if stopped.get("error") != want:
        problems.append(f"its History says {stopped.get('error')!r}, not {want!r}")
    return problems


#: Slack for the split, in CSS pixels: the list's padding and rounding.
SPLIT_SLACK = 24.0


def section_split_problems(
    *,
    listed: Mapping[str, Any],
    section: Mapping[str, float],
    first_rows: Sequence[Mapping[str, float]],
) -> list[str]:
    """How the automation list and an open section share the sidebar (#6115).

    ``listed`` is the list's measure (``rect``, ``clientHeight``,
    ``scrollHeight``), ``section`` the open section's box, ``first_rows`` the
    boxes of the rows that start in the list, top first. The list gets half of
    what the two share, or all it needs when that is less; its first two rows
    show whole.
    """
    problems: list[str] = []
    box = listed["rect"]
    shared = box["height"] + section["height"]
    needs = min(float(listed["scrollHeight"]), shared / 2)
    if float(listed["clientHeight"]) < needs - SPLIT_SLACK:
        problems.append(
            f"the list gets {box['height']:.0f}px of {shared:.0f}px; it needs {needs:.0f}px"
        )
    bottom = box["y"] + box["height"]
    for n, row in enumerate(first_rows[:2], start=1):
        if row["y"] + row["height"] > bottom + 0.5:
            problems.append(f"row {n} is cut at {bottom - row['y']:.0f}px of {row['height']:.0f}px")
    return problems
