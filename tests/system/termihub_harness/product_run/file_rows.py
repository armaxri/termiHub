"""Measure and grade a hovered or selected file-browser row (#8126).

#8112 took the permissions mode off the file rows: a hovered or selected row
drew it over the name and in place of the Size column. The row's "…" menu
now names the mode instead. The product run's files phase points at one file
row and selects it, and grades each state here: the row still names its
file in full, shows its size while the Size column is shown, draws no
permissions text, and keeps the name, the data cells and the "…" button
apart.

:func:`read_file_row` reads the app over the bridge; :func:`file_row_problems`
grades a reading without an app.
"""

from __future__ import annotations

import re
from typing import Any, Optional

from ..ui.files import file_row_testid

#: Overlap slack between two boxes, in CSS pixels (as the visual guard of #8112).
EPS = 0.5
#: The Size column's header; the column is shown while it is.
SIZE_HEADER = "file-browser-sort-size"
#: A size label (``formatBytes``: "6 B", "1.5 KB"; a locale may group digits).
SIZE_RE = re.compile(r"^\d[\d.,   ]*\s?(B|KB|MB|GB)$")
#: A permissions mode, symbolic ("-rw-r--r--", "drwxr-xr-x@") or octal ("644", "0755").
PERMISSIONS_RE = re.compile(r"[-dlcbps][-r][-w][-xsS][-r][-w][-xsS][-r][-w][-xtT]")
OCTAL_RE = re.compile(r"^0?[0-7]{3,4}$")


def menu_testid(name: str) -> str:
    """The ``data-testid`` of entry ``name``'s "…" row button."""
    return f"file-row-menu-{name}"


def _shown(m: Optional[dict[str, Any]]) -> bool:
    return bool(m) and m["rect"]["width"] > 2 and m["rect"]["height"] > 2


def read_file_row(driver: Any, name: str) -> dict[str, Any]:
    """Read entry ``name``'s row: its text boxes, its "…" button, selection, the Size column."""
    row_id = file_row_testid(name)
    row = driver.measure_element(row_id, "text")
    menu_id = menu_testid(name)
    menu = driver.measure_element(menu_id) if driver.exists(menu_id) else None
    size_header = driver.measure_element(SIZE_HEADER) if driver.exists(SIZE_HEADER) else None
    return {
        "text": row.get("text") or "",
        "items": [i for i in row.get("items") or [] if i.get("visible", True)],
        "menu": menu if _shown(menu) else None,
        "selected": driver.get_attribute(row_id, "aria-selected"),
        "size_column": _shown(size_header),
    }


def _span(box: dict[str, Any]) -> tuple[float, float]:
    rect = box["rect"]
    return rect["x"], rect["x"] + rect["width"]


def describe(reading: dict[str, Any]) -> str:
    """One evidence line: every text box and the "…" button, left to right."""
    parts = [f"{i.get('text')!r}@{_span(i)[0]:.0f}-{_span(i)[1]:.0f}" for i in reading["items"]]
    menu = reading.get("menu")
    if menu:
        parts.append(f"'…'@{_span(menu)[0]:.0f}-{_span(menu)[1]:.0f}")
    return ", ".join(parts) + f"; selected={reading.get('selected')}"


def file_row_problems(
    reading: dict[str, Any], name: str, *, state: str, selected: Optional[bool] = None
) -> list[str]:
    """Why entry ``name``'s row fails the #8112 grade in ``state``; empty when it passes.

    The row's first text boxes spell ``name`` (a middle-cut name is a head and
    a tail box) and are not cut short; a data cell holds the size while the
    Size column is shown; no box (and no part of the row's text) is a
    permissions mode; the "…" button is there; and no two of the name, the
    cells and the "…" button overlap. ``selected`` also checks
    ``aria-selected``.
    """
    problems: list[str] = []
    items = list(reading.get("items") or [])
    spelled, name_boxes = "", []
    for item in items:
        if spelled == name:
            break
        spelled += (item.get("text") or "").strip()
        name_boxes.append(item)
    if spelled != name:
        problems.append(f"{state}: the row does not name its file ({reading.get('text')!r})")
        name_boxes = []
    # A middle-cut name (head + tail) is cut by design; a single box must fit.
    if len(name_boxes) == 1 and name_boxes[0].get("overflows"):
        problems.append(f"{state}: the name {name!r} is cut short")
    cells = items[len(name_boxes):]
    texts = [(c.get("text") or "").strip() for c in cells]
    if reading.get("size_column") and not any(SIZE_RE.match(t) for t in texts):
        problems.append(f"{state}: the Size column is shown but the row shows no size ({texts})")
    mode = [t for t in texts if OCTAL_RE.match(t)]
    found = PERMISSIONS_RE.search(reading.get("text") or "")
    if found or mode:
        problems.append(
            f"{state}: the row draws permissions text ({found.group(0) if found else mode[0]!r})"
        )
    menu = reading.get("menu")
    if menu is None:
        problems.append(f"{state}: the row has no '…' button")
    boxes: list[tuple[str, dict[str, Any]]] = []
    if name_boxes:
        left = min(_span(b)[0] for b in name_boxes)
        right = max(_span(b)[1] for b in name_boxes)
        boxes.append(("name", {"rect": {"x": left, "width": right - left}}))
    boxes += [(repr(t), c) for t, c in zip(texts, cells)]
    if menu is not None:
        boxes.append(("'…'", menu))
    for i, (a_name, a) in enumerate(boxes):
        for b_name, b in boxes[i + 1:]:
            (a0, a1), (b0, b1) = _span(a), _span(b)
            overlap = min(a1, b1) - max(a0, b0)
            if overlap > EPS:
                problems.append(f"{state}: {a_name} and {b_name} overlap by {overlap:.1f}px")
    if selected is not None and (reading.get("selected") == "true") != selected:
        problems.append(
            f"{state}: aria-selected is {reading.get('selected')!r}, expected {str(selected).lower()}"
        )
    return problems
