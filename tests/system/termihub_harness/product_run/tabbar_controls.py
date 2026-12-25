"""Grade the terminal toolbar's controls (#5849), without an app.

The UI review of run ``20261123T215628Z`` found three problems on the toolbar
above the tab bar:

* Two "+" side by side, the tab-group strip's (next to a lone "Main"
  pill that read as a tab) and the toolbar's new-terminal "+".
* New terminal, split right, split down and the sidebar toggle were four
  look-alike outline glyphs; the sidebar toggle read as a third split icon.
* "Log session output" and "Record automation" are on/off states, but the
  "…" menu showed no state.

A later review (run ``20261217T111746Z``, #8044) found a bare tick before
"Record automation" while recording: it read as a setting, not as "recording
now, choose to stop". Logging stays the shared check-box row; the record row
is a command that says "Stop recording" while one runs, like its chip. Since
#8735 every row carries its action's one name, so the idle record row says
where it records, as the command palette does: "Start recording in <tab>".

The app now tags each toolbar control with a ``data-icon`` naming its glyph.
The functions here grade what the live run reads off those controls; each
returns a list of problems, empty when the surface passes.
"""

from __future__ import annotations

from typing import Mapping, Optional, Sequence

#: The ``data-icon`` of the toolbar's new-terminal "+".
PLUS = "plus"
#: Layout controls whose glyphs must differ from each other.
LAYOUT_CONTROLS = (
    "terminal-view-new-terminal",
    "terminal-view-split-horizontal",
    "terminal-view-split-vertical",
    "terminal-view-toggle-sidebar",
)
#: The "…" menu rows that are on/off states (the shared check-box row).
TOGGLE_ROWS = ("terminal-view-toggle-logging",)
#: Their labels, which stay the same whether on or off.
TOGGLE_LABELS = {
    "terminal-view-toggle-logging": "Log session output",
}
#: The record row: a command whose words say what a click does (#8044).
RECORD_ROW = "terminal-view-record"
#: The record row's words while idle (followed by the active tab's title, #8735)
#: and while a recording runs.
RECORD_LABELS = {False: "Start recording in ", True: "Stop recording"}
#: Every row :func:`menu_toggle_problems` reads.
MENU_ROWS = TOGGLE_ROWS + (RECORD_ROW,)
#: The words the tab-group add control shows when no chip is on screen.
NEW_TAB_GROUP = "New tab group"


def plus_problems(
    icons: Mapping[str, Optional[str]],
    group_chips: Sequence[str],
    group_count: int,
    add_text: str,
) -> list[str]:
    """What is wrong with the "+" controls of the toolbar.

    ``icons`` maps every toolbar control's test id (tab-group strip included)
    to its ``data-icon``; ``group_chips`` are the test ids of the visible
    tab-group chips; ``add_text`` is the visible text of the tab-group add
    control.
    """
    problems: list[str] = []
    pluses = sorted(tid for tid, icon in icons.items() if icon == PLUS)
    if pluses != ["terminal-view-new-terminal"]:
        problems.append(
            f"the toolbar has these '+' controls: {pluses}, want only new terminal"
        )
    if group_count <= 1 and group_chips:
        problems.append(f"one tab group, yet its chip shows: {list(group_chips)}")
    if group_count > 1 and len(group_chips) != group_count:
        problems.append(f"{group_count} tab groups but {len(group_chips)} chips")
    if not group_chips and add_text.strip() != NEW_TAB_GROUP:
        problems.append(
            f"with no chip the tab-group control reads {add_text.strip()!r}, "
            f"want {NEW_TAB_GROUP!r}"
        )
    return problems


def layout_icon_problems(
    icons: Mapping[str, Optional[str]], sidebar_separated: bool
) -> list[str]:
    """What is wrong with the layout icons' glyphs and grouping."""
    problems: list[str] = []
    missing = [c for c in LAYOUT_CONTROLS if not icons.get(c)]
    if missing:
        problems.append(f"layout controls without a glyph tag: {missing}")
    seen: dict[str, str] = {}
    for control in LAYOUT_CONTROLS:
        icon = icons.get(control)
        if not icon:
            continue
        if icon in seen:
            problems.append(f"{control} draws the same glyph as {seen[icon]}: {icon!r}")
        seen.setdefault(icon, control)
    if not sidebar_separated:
        problems.append("the sidebar toggle sits among the split icons with no divider")
    return problems


def sidebar_toggle_problems(pressed: Optional[str], sidebar_shown: bool) -> list[str]:
    """What is wrong with the sidebar toggle's reported state."""
    want = "true" if sidebar_shown else "false"
    if pressed != want:
        shown = "shown" if sidebar_shown else "hidden"
        return [
            f"sidebar {shown} but the toggle reports aria-pressed={pressed!r}, want {want!r}"
        ]
    return []


def menu_toggle_problems(
    rows: Mapping[str, Mapping[str, Optional[str]]], on: Mapping[str, bool]
) -> list[str]:
    """What is wrong with the "…" menu's on/off rows and its record row.

    ``rows`` maps a row's test id to ``{"role", "checked", "text"}`` (its
    ``role``, ``aria-checked`` and visible text); ``on`` says which of them is
    currently running. On/off rows are check-box rows whose label stays; the
    record row is a command reading "Stop recording" while one runs (#8044).
    """
    problems: list[str] = []
    for row in TOGGLE_ROWS:
        found = rows.get(row)
        if found is None:
            problems.append(f"{row} is not in the menu")
            continue
        if found.get("role") != "menuitemcheckbox":
            problems.append(f"{row} is a {found.get('role')!r}, not a checkbox row")
        want = "true" if on.get(row, False) else "false"
        if found.get("checked") != want:
            problems.append(
                f"{row} reports aria-checked={found.get('checked')!r}, want {want!r}"
            )
        label = TOGGLE_LABELS[row]
        if label not in (found.get("text") or ""):
            problems.append(f"{row} reads {found.get('text')!r}, want {label!r}")
    record = rows.get(RECORD_ROW)
    if record is None:
        problems.append(f"{RECORD_ROW} is not in the menu")
        return problems
    if record.get("role") != "menuitem":
        problems.append(f"{RECORD_ROW} is a {record.get('role')!r}, not a command row")
    recording = on.get(RECORD_ROW, False)
    want_label = RECORD_LABELS[recording]
    text = (record.get("text") or "").strip()
    if (text != want_label) if recording else not text.startswith(want_label):
        problems.append(
            f"{RECORD_ROW} reads {record.get('text')!r}, want {want_label!r}"
        )
    return problems
