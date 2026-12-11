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

import math
import sys
from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Optional, Sequence

from .window_layout import Rect, WindowGeometry, clamp_rect_into, monitor_for_point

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


#: The title bar the app assumes on Linux when the live window reports none
#: (``FALLBACK_FRAME`` in ``geometry.rs``), in logical pixels.
LINUX_FALLBACK_FRAME = (0, 37)


def _frame(current: WindowGeometry, platform: str = sys.platform) -> tuple[int, int]:
    """The window frame (title bar, borders) the restore uses, physical.

    Mirrors ``live_frame``/``window_frame`` in the app: the outer size minus
    the inner size. On macOS and Windows a zero frame is a measurement and is
    kept (``ZERO_FRAME_IS_MEASURED``); on Linux a window that reports no title
    bar gets the fallback title bar at the window's scale instead.
    """
    width = max(0, current.outer.width - current.inner.width)
    height = max(0, current.outer.height - current.inner.height)
    if height == 0 and platform.startswith("linux"):
        scale = current.scale if current.scale > 0 else 1.0
        # Rust's f64::round: half away from zero.
        fw, fh = LINUX_FALLBACK_FRAME
        return (math.floor(fw * scale + 0.5), math.floor(fh * scale + 0.5))
    return (width, height)


def invisible_border(current: WindowGeometry, platform: str = sys.platform) -> int:
    """The invisible resize border the outer rect counts, in physical pixels.

    Windows only (#7329): the outer rect of a decorated window is wider than
    the visible frame by a border on the left, right and bottom, so a window
    flush with the left screen edge reports ``x = -8`` at 100 %. It is half of
    what the outer rect is wider than the inner one, as ``window_frame`` in
    ``geometry.rs`` measures it. macOS and Linux have none.
    """
    if not platform.startswith("win"):
        return 0
    return _frame(current, platform)[0] // 2


def _grow_by_border(area: Rect, border: int) -> Rect:
    """``area`` grown by ``border`` on the left, right and bottom (``grow_by_border``)."""
    return Rect(area.x - border, area.y, area.width + 2 * border, area.height + border)


def _fit_offset(start: int, offset: int, room: int) -> int:
    """``start + offset``, pulled back so a window ``room`` short of the edge still fits."""
    return start + max(0, min(offset, room))


def _nudge(position: int, step: int, low: int, high: int) -> int:
    """``position`` moved by ``step`` towards whichever side keeps it in ``[low, high]``."""
    if position + step <= high:
        return position + step
    if position - step >= low:
        return position - step
    return position


def pick_target_geometry(current: WindowGeometry, platform: str = sys.platform) -> GeometryTarget:
    """A window rect on the current monitor that differs from ``current``.

    It covers :data:`TARGET_SHARE` of the work area (at least
    :data:`MIN_LOGICAL_SIZE`) and sits :data:`TARGET_OFFSET` into it, pulled
    back towards the top-left corner as far as the whole outer frame (title bar
    included) needs to fit. The restore clamps the saved rect onto the monitor's
    work area (``place_saved_rect`` in ``geometry.rs``); a rect that already
    lies inside it is left exactly where it was, on any display. On a small
    work area (the 1024x768 macOS runner) the fixed offset alone put the
    minimum-height window's bottom past the Dock, and the clamp rightly moved
    it up (#7069).

    When that is where the window already is, it moves and shrinks a little
    more, so the restart has to bring back a geometry the app did not start
    with. Raises :class:`AssertionError` when even the minimum size does not
    fit the work area: the check could then not be exact.
    """
    area = current.work_area()
    scale = current.scale if current.scale > 0 else 1.0
    frame_w, frame_h = _frame(current, platform)
    # One physical pixel per scale step of slack for rounding the logical size.
    slack = max(1, round(scale))
    # The largest logical inner size whose outer frame fits the work area.
    fit_w = int((area.width - frame_w - slack) / scale)
    fit_h = int((area.height - frame_h - slack) / scale)
    min_w, min_h = MIN_LOGICAL_SIZE
    if fit_w < min_w or fit_h < min_h:
        raise AssertionError(
            f"the work area {area} cannot hold a {min_w}x{min_h} window with its "
            f"{frame_w}x{frame_h} frame at scale {scale}"
        )

    def size(share: float, extent: float, minimum: int, fit: int) -> int:
        return max(minimum, min(round(extent * share), fit))

    width = size(TARGET_SHARE, area.width / scale, min_w, fit_w)
    height = size(TARGET_SHARE, area.height / scale, min_h, fit_h)
    now_w, now_h = round(current.inner.width / scale), round(current.inner.height / scale)
    if (width, height) == (now_w, now_h):
        width = width - 40 if width - 40 >= min_w else min(width + 40, fit_w)
        height = height - 30 if height - 30 >= min_h else min(height + 30, fit_h)

    # The room the outer frame leaves on each axis, in physical pixels.
    room_x = area.width - (round(width * scale) + frame_w + slack)
    room_y = area.height - (round(height * scale) + frame_h + slack)
    x = _fit_offset(area.x, round(area.width * TARGET_OFFSET), room_x)
    y = _fit_offset(area.y, round(area.height * TARGET_OFFSET), room_y)
    if (x, y) == (current.outer.x, current.outer.y):
        x = _nudge(x, round(40 * scale), area.x, area.x + room_x)
        y = _nudge(y, round(30 * scale), area.y, area.y + room_y)
    return GeometryTarget(x, y, width, height)


def clamp_problems(
    saved: SavedGeometry, current: WindowGeometry, platform: str = sys.platform
) -> list[str]:
    """Whether the restore's clamp would move ``saved`` (empty: it keeps it).

    The restore fits the window's whole outer frame, title bar included, into
    the work area of the monitor under its centre (``place_saved_rect``,
    #7287): the saved rect (outer corner, inner size) grows by the live
    window's frame, is clamped, and loses the frame again. A placed window
    that the clamp would move cannot come back to the pixel, whatever the app
    does right, so the check says so before the restart, not after it.

    On Windows the invisible resize border may stick out of the work area on
    the left, right and bottom (#7329, :func:`invisible_border`), so a snapped
    window is one the restore keeps.
    """
    frame_w, frame_h = _frame(current, platform)
    outer = Rect(saved.x, saved.y, saved.width + frame_w, saved.height + frame_h)
    monitor = monitor_for_point(current.monitors, outer.center)
    if monitor is None:
        return ["no monitor to restore the window onto"]
    area = _grow_by_border(monitor.work_area, invisible_border(current, platform))
    clamped = clamp_rect_into(outer, area)
    if clamped == outer:
        return []
    rect = Rect(saved.x, saved.y, saved.width, saved.height)
    moved = Rect(
        clamped.x,
        clamped.y,
        max(1, clamped.width - frame_w),
        max(1, clamped.height - frame_h),
    )
    return [
        f"the restore would clamp the window {rect} to {moved} "
        f"(frame {frame_w}x{frame_h}) inside the work area {monitor.work_area}"
    ]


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
