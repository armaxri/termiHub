"""Pure checks for the live restart of tab kinds, tab colors and geometry (#7069).

#7057 saves every tab kind (by reference), each tab's color and each window's
position and size, and brings them back on the next launch. The live check
(``tests/test_restart_restore_ui.py``, and its product-run twin) lays tabs of
several kinds out, colors them, moves and resizes the main window, quits
termiHub cleanly and launches it again. Everything it compares is arithmetic
over the app's state, the saved ``last-session.json`` and the rects the
bridge's ``windowGeometry`` verb reports, kept here, free of any app or display,
so ``tests/test_restart_restore.py`` checks it without one.

Units: window rects are **physical** screen pixels, as Tauri reports them and
as the session saves them (``WorkspaceWindowGeometry``: the outer top-left
corner and the inner size). The bridge's ``resizeWindow`` verb takes
**logical** pixels, so :func:`pick_target_geometry` returns the size in both.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Optional, Sequence

from .window_layout import WindowGeometry

#: The saved ``kind`` of a live tab's ``contentType`` (``workspaceTabKinds.ts``).
#: A terminal tab is saved without a kind.
KIND_OF_CONTENT: Mapping[str, str] = {
    "terminal": "terminal",
    "editor": "editor",
    "network-diagnostic": "network-tool",
    "remote-desktop": "remote-desktop",
    "file-browser": "file-browser",
    "transfer-view": "transfer-view",
}

#: The main window's logical id in a saved layout (``MAIN_WINDOW_LABEL``).
MAIN_WINDOW_ID = "main"

#: The window's minimum logical size (``tauri.conf.json``) plus some slack.
MIN_LOGICAL_SIZE = (840, 640)

#: How far into the work area the target window starts, as a fraction of it.
TARGET_OFFSET = 0.08
#: The target window's share of the work area, per axis.
TARGET_SHARE = 0.62


# ── Tabs ─────────────────────────────────────────────────────────────────────
@dataclass(frozen=True)
class TabRecord:
    """What a restart must keep of one tab: its title, kind, color and file."""

    title: str
    kind: str
    color: Optional[str] = None
    file: Optional[str] = None

    def __str__(self) -> str:
        extra = "".join(
            f" {name}={value}"
            for name, value in (("color", self.color), ("file", self.file))
            if value
        )
        return f"{self.title!r} ({self.kind}{extra})"


def normalize_color(color: Any) -> Optional[str]:
    """A tab color for comparing: trimmed and lower-case, ``None`` when unset."""
    if not isinstance(color, str) or not color.strip():
        return None
    return color.strip().lower()


def kind_of_content(content_type: Any) -> str:
    """The saved kind of a live ``contentType`` (unknown types pass through)."""
    text = str(content_type or "terminal")
    return KIND_OF_CONTENT.get(text, text)


def _leaves(node: Any) -> list[Mapping[str, Any]]:
    if not isinstance(node, Mapping):
        return []
    if node.get("type") == "leaf":
        return [node]
    return [leaf for child in node.get("children") or [] for leaf in _leaves(child)]


def live_tabs(root_panel: Any, tab_colors: Any) -> list[list[TabRecord]]:
    """Each panel's tabs (in tree order) of a live panel tree.

    ``root_panel`` is the app's ``rootPanel`` state, ``tab_colors`` its
    ``tabColors`` map (tab id to color). Ids are left out: a restore mints new
    ones.
    """
    colors = tab_colors if isinstance(tab_colors, Mapping) else {}
    panels = []
    for leaf in _leaves(root_panel):
        records = []
        for tab in leaf.get("tabs") or []:
            if not isinstance(tab, Mapping):
                continue
            kind = kind_of_content(tab.get("contentType"))
            meta = tab.get("editorMeta") if kind == "editor" else None
            file = meta.get("filePath") if isinstance(meta, Mapping) else None
            records.append(
                TabRecord(
                    title=str(tab.get("title") or ""),
                    kind=kind,
                    color=normalize_color(colors.get(tab.get("id"))),
                    file=file if isinstance(file, str) else None,
                )
            )
        panels.append(records)
    return panels


def saved_tabs(layout: Any) -> list[list[TabRecord]]:
    """Each panel's tabs of a saved layout node (``WorkspaceLayoutNode``)."""
    panels = []
    for leaf in _leaves(layout):
        records = []
        for tab in leaf.get("tabs") or []:
            if not isinstance(tab, Mapping):
                continue
            editor = tab.get("editor")
            file = editor.get("filePath") if isinstance(editor, Mapping) else None
            records.append(
                TabRecord(
                    title=str(tab.get("title") or ""),
                    kind=str(tab.get("kind") or "terminal"),
                    color=normalize_color(tab.get("color")),
                    file=file if isinstance(file, str) else None,
                )
            )
        panels.append(records)
    return panels


def saved_group_tabs(doc: Any) -> list[list[list[TabRecord]]]:
    """Every saved tab group's panels of a ``last-session.json`` / workspace document."""
    groups = doc.get("tabGroups") if isinstance(doc, Mapping) else None
    return [
        saved_tabs(group.get("layout"))
        for group in groups or []
        if isinstance(group, Mapping)
    ]


def tab_problems(
    expected: Sequence[Sequence[TabRecord]], actual: Sequence[Sequence[TabRecord]]
) -> list[str]:
    """What differs between two panel lists of tabs (empty: the same)."""
    if len(expected) != len(actual):
        return [f"{len(actual)} panels, want {len(expected)}"]
    problems = []
    for index, (want, got) in enumerate(zip(expected, actual)):
        if list(want) == list(got):
            continue
        if len(want) != len(got):
            problems.append(
                f"panel {index}: {len(got)} tabs {[str(t) for t in got]}, "
                f"want {len(want)} {[str(t) for t in want]}"
            )
            continue
        for position, (w, g) in enumerate(zip(want, got)):
            if w != g:
                problems.append(f"panel {index} tab {position}: {g}, want {w}")
    return problems


def kinds_of(panels: Iterable[Iterable[TabRecord]]) -> set[str]:
    """The distinct tab kinds in ``panels``."""
    return {tab.kind for panel in panels for tab in panel}


# ── Window geometry ──────────────────────────────────────────────────────────
@dataclass(frozen=True)
class SavedGeometry:
    """A window's geometry as the session saves it (physical pixels)."""

    x: int
    y: int
    width: int
    height: int
    maximized: bool = False

    @classmethod
    def from_saved(cls, raw: Mapping[str, Any]) -> "SavedGeometry":
        return cls(
            int(raw["x"]),
            int(raw["y"]),
            int(raw["width"]),
            int(raw["height"]),
            bool(raw.get("maximized", False)),
        )

    @classmethod
    def from_live(cls, geometry: WindowGeometry) -> "SavedGeometry":
        """The saved form of a live window: outer top-left corner, inner size."""
        return cls(
            geometry.outer.x, geometry.outer.y, geometry.inner.width, geometry.inner.height
        )

    def __str__(self) -> str:
        suffix = " maximized" if self.maximized else ""
        return f"({self.x}, {self.y}) {self.width}x{self.height}{suffix}"


def saved_window_geometry(doc: Any, window_id: str = MAIN_WINDOW_ID) -> Optional[SavedGeometry]:
    """The saved geometry of window ``window_id`` in a session document, if any."""
    windows = doc.get("windows") if isinstance(doc, Mapping) else None
    for window in windows or []:
        if not isinstance(window, Mapping) or window.get("id") != window_id:
            continue
        raw = window.get("geometry")
        if not isinstance(raw, Mapping):
            return None
        try:
            return SavedGeometry.from_saved(raw)
        except (KeyError, TypeError, ValueError):
            return None
    return None


def geometry_problems(
    expected: SavedGeometry, actual: Optional[SavedGeometry], *, what: str, tol: int = 0
) -> list[str]:
    """What differs between two geometries, each field within ``tol`` pixels."""
    if actual is None:
        return [f"{what}: no geometry, want {expected}"]
    problems = []
    for field in ("x", "y", "width", "height"):
        want, got = getattr(expected, field), getattr(actual, field)
        if abs(want - got) > tol:
            problems.append(f"{what}: {field} is {got}, want {want}")
    if expected.maximized != actual.maximized:
        problems.append(f"{what}: maximized is {actual.maximized}, want {expected.maximized}")
    return problems


@dataclass(frozen=True)
class GeometryTarget:
    """Where to put the main window before the restart.

    ``x``/``y`` are the outer top-left corner in physical pixels (the bridge's
    ``moveWindow`` unit), ``width``/``height`` the inner size in **logical**
    pixels (the ``resizeWindow`` unit).
    """

    x: int
    y: int
    width: int
    height: int


def pick_target_geometry(current: WindowGeometry) -> GeometryTarget:
    """A window rect on the current monitor that differs from ``current``.

    It sits :data:`TARGET_OFFSET` into the work area and covers
    :data:`TARGET_SHARE` of it (at least :data:`MIN_LOGICAL_SIZE`), so the
    restore's clamp onto a connected monitor leaves it as it is. When that is
    where the window already is, it moves and shrinks a little more, so the
    restart has to bring back a geometry the app did not start with.
    """
    area = current.work_area()
    scale = current.scale if current.scale > 0 else 1.0
    area_w, area_h = area.width / scale, area.height / scale
    min_w, min_h = MIN_LOGICAL_SIZE

    def size(share: float, extent: float, minimum: int) -> int:
        return int(min(max(minimum, round(extent * share)), max(minimum, extent * 0.9)))

    width = size(TARGET_SHARE, area_w, min_w)
    height = size(TARGET_SHARE, area_h, min_h)
    x = area.x + round(area.width * TARGET_OFFSET)
    y = area.y + round(area.height * TARGET_OFFSET)
    now_w, now_h = round(current.inner.width / scale), round(current.inner.height / scale)
    if (width, height) == (now_w, now_h):
        width = width - 40 if width - 40 >= min_w else width + 40
        height = height - 30 if height - 30 >= min_h else height + 30
    if (x, y) == (current.outer.x, current.outer.y):
        x += round(40 * scale)
        y += round(30 * scale)
    return GeometryTarget(x, y, width, height)


def target_problems(target: GeometryTarget, current: WindowGeometry) -> list[str]:
    """Whether the window landed where :func:`pick_target_geometry` sent it.

    The move is exact; the size is the requested logical size within one
    physical pixel per scale step (rounding). A window that did not move or
    resize would make the restart check prove nothing.
    """
    problems = []
    if (current.outer.x, current.outer.y) != (target.x, target.y):
        problems.append(
            f"the window is at ({current.outer.x}, {current.outer.y}), "
            f"want ({target.x}, {target.y})"
        )
    scale = current.scale if current.scale > 0 else 1.0
    tol = max(1, round(scale))
    for field, logical in (("width", target.width), ("height", target.height)):
        got = getattr(current.inner, field)
        want = round(logical * scale)
        if abs(got - want) > tol:
            problems.append(f"the window {field} is {got}, want {want} ({logical} logical)")
    return problems
