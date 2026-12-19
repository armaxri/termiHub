"""Grade the plugin row's labels and the status bar's plugin item (#5931), without an app.

The UI review of run ``20261123T215628Z`` found a plugin row with an
unlabelled sliders icon and a green dot that did not say what it meant, and a
status bar plugin item reading a cryptic ``1 · 1``. Now the type icon names the
plugin's type ("Protocol parser", …) as its accessible name, and the row says
its state: since the shared tree row (#8147) as its one mark after the name
("Disabled" shown as "Off", "Error", or "Not running" for a plugin waiting for
a switch or trust, #6922), each the mark's accessible name and tooltip; an
enabled plugin shows no mark and its tooltip says "Enabled". The row's tooltip
(its accessible description) also names the type. The status bar item reads
"1 plugin" / "3 plugins" with the enabled count and what a click does in its
tooltip.

:func:`plugin_row_label_problems` grades one row from its mark's and its
icon's ``aria-label`` and the row's ``aria-description``;
:func:`plugins_indicator_problems` grades the status bar item from its text
and ``aria-label``.
"""

from __future__ import annotations

import re
from typing import Optional

#: The states a plugin row's mark may name (twin of ``pluginRowMarker``). "Not
#: running" is a plugin waiting for a switch or trust (#6922).
MARK_LABELS = ("Disabled", "Error", "Incompatible", "Not running")

#: The state an enabled plugin's tooltip names; it shows no mark (#8147).
ENABLED = "Enabled"

#: The names a plugin row's type icon may carry.
TYPE_NAMES = ("Terminal backend", "Theme", "Protocol parser", "Status bar widget", "Plugin")

#: The status bar item's visible text: "1 plugin", "3 plugins".
_INDICATOR_TEXT = re.compile(r"^(\d+) plugins?$")


def plugin_row_label_problems(
    item: str,
    *,
    mark_label: Optional[str],
    description: Optional[str],
    icon_label: Optional[str],
) -> list[str]:
    """Problems with one plugin row's state and type icon labels (empty = pass).

    ``mark_label`` is the accessible name of the row's one mark (``None`` when
    it shows none), ``description`` the row's accessible description (its
    tooltip's lines), ``icon_label`` the type icon's accessible name.
    """
    problems: list[str] = []
    lines = (description or "").split("\n")
    if mark_label is None:
        if ENABLED not in lines:
            problems.append(f"{item}: no mark, and its tooltip does not say {ENABLED!r}")
    elif mark_label not in MARK_LABELS:
        problems.append(f"{item}: the mark reads {mark_label!r}, not a known state")
    if not icon_label:
        problems.append(f"{item}: the type icon has no accessible name")
    elif icon_label not in TYPE_NAMES:
        problems.append(f"{item}: the type icon reads {icon_label!r}, not a plugin type")
    elif icon_label not in lines:
        problems.append(f"{item}: its tooltip does not name its type {icon_label!r}")
    return problems


def plugins_indicator_problems(
    *, text: Optional[str], label: Optional[str], installed: int
) -> list[str]:
    """Problems with the status bar's plugin item (empty = pass).

    ``installed`` is how many plugins the store lists; the item must count them
    in words and its accessible name must start with that text (label in name),
    give the enabled count and say what a click does.
    """
    problems: list[str] = []
    shown = (text or "").strip()
    match = _INDICATOR_TEXT.match(shown)
    if not match:
        problems.append(f"the plugin item reads {shown!r}, not 'N plugin(s)'")
    else:
        count = int(match.group(1))
        if count != installed:
            problems.append(f"the plugin item counts {count}, but {installed} are installed")
        if (count == 1) != shown.endswith("plugin"):
            problems.append(f"the plugin item reads {shown!r}: wrong plural")
    name = label or ""
    if shown and not name.startswith(shown):
        problems.append(f"the plugin item's name {name!r} does not start with {shown!r}")
    if not re.search(r"\b\d+ enabled\b", name):
        problems.append(f"the plugin item's name {name!r} does not give the enabled count")
    if "click to open" not in name:
        problems.append(f"the plugin item's name {name!r} does not say what a click does")
    return problems
