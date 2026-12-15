"""Pure window geometry for the multi-window tear-off grades (#7064).

The tab tear-off (#7059) places a window under the release point, clamped onto
a monitor's work area, and finds the termiHub window under a release point.
The grades in ``tests/test_os_input_tearoff.py`` lay windows out, pick release
points and check where windows ended up. All of that is arithmetic over the
rects the bridge's ``windowGeometry`` verb reports, kept here, free of any app
or display, so ``tests/test_window_layout.py`` grades it without one.

Units: rects and points are **physical** screen pixels, the unit Tauri reports
and the backend computes in. The OS-input backends work in *OS units*: physical
pixels on X11 and Windows, points on macOS (physical / scale). A
:class:`ScreenUnits` converts between the two, corrected by the offset measured
on a calibrated window.

:func:`expected_placement` mirrors ``place_at_point`` in
``app/src-tauri/src/window/geometry.rs`` and ``TEAR_OFF_GRAB`` in
``app/src-tauri/src/commands/window_drop.rs``. If those change, change these too:
the grades then fail on the difference, not on a silent drift.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Optional, Sequence

#: Where the pointer sits inside a window placed under it, in logical pixels
#: from its outer top-left corner (``TEAR_OFF_GRAB`` in ``window_drop.rs``).
TEAR_OFF_GRAB = (80.0, 16.0)

#: Fractions of a region tried, per axis, when looking for a free point.
POINT_GRID = tuple(i / 20 for i in range(21))

Point = tuple[float, float]


@dataclass(frozen=True)
class Rect:
    """A rectangle in physical screen pixels (right/bottom exclusive)."""

    x: int
    y: int
    width: int
    height: int

    @classmethod
    def from_bridge(cls, raw: Mapping[str, Any]) -> "Rect":
        return cls(int(raw["x"]), int(raw["y"]), int(raw["width"]), int(raw["height"]))

    @property
    def right(self) -> int:
        return self.x + self.width

    @property
    def bottom(self) -> int:
        return self.y + self.height

    @property
    def center(self) -> Point:
        return self.x + self.width / 2, self.y + self.height / 2

    def contains(self, point: Point, tol: float = 0) -> bool:
        """Whether ``point`` lies inside, the rect grown by ``tol`` on every side."""
        px, py = point
        return self.x - tol <= px < self.right + tol and self.y - tol <= py < self.bottom + tol

    def inside(self, area: "Rect", tol: float = 0) -> bool:
        """Whether this rect lies fully within ``area`` grown by ``tol``."""
        return (
            self.x >= area.x - tol
            and self.y >= area.y - tol
            and self.right <= area.right + tol
            and self.bottom <= area.bottom + tol
        )

    def grown(self, by: float) -> "Rect":
        b = int(round(by))
        return Rect(self.x - b, self.y - b, self.width + 2 * b, self.height + 2 * b)

    def moved_to(self, x: int, y: int) -> "Rect":
        return Rect(x, y, self.width, self.height)

    def intersect(self, other: "Rect") -> Optional["Rect"]:
        x, y = max(self.x, other.x), max(self.y, other.y)
        right, bottom = min(self.right, other.right), min(self.bottom, other.bottom)
        if right <= x or bottom <= y:
            return None
        return Rect(x, y, right - x, bottom - y)

    def __str__(self) -> str:
        return f"({self.x}, {self.y}) {self.width}x{self.height}"


@dataclass(frozen=True)
class Monitor:
    """One monitor: where windows may go, and its scale factor."""

    work_area: Rect
    scale: float


@dataclass(frozen=True)
class WindowGeometry:
    """One window's geometry as the bridge's ``windowGeometry`` verb reports it."""

    label: str
    scale: float
    outer: Rect
    inner: Rect
    monitors: tuple[Monitor, ...]

    @classmethod
    def from_bridge(cls, raw: Mapping[str, Any]) -> "WindowGeometry":
        return cls(
            label=str(raw["label"]),
            scale=float(raw["scaleFactor"]),
            outer=Rect.from_bridge(raw["outer"]),
            inner=Rect.from_bridge(raw["inner"]),
            monitors=tuple(
                Monitor(Rect.from_bridge(m["workArea"]), float(m["scaleFactor"]))
                for m in raw["monitors"]
            ),
        )

    def client_to_screen(self, client_x: float, client_y: float) -> Point:
        """A point in this window's viewport (CSS pixels) on the screen (physical)."""
        return self.inner.x + client_x * self.scale, self.inner.y + client_y * self.scale

    def work_area(self) -> Rect:
        """The work area of the monitor this window's centre is on (or nearest)."""
        monitor = monitor_for_point(self.monitors, self.outer.center)
        if monitor is None:
            raise AssertionError(f"window {self.label!r} reports no monitor")
        return monitor.work_area


def _distance_sq(rect: Rect, point: Point) -> float:
    px, py = point
    dx = rect.x - px if px < rect.x else (px - (rect.right - 1) if px >= rect.right else 0)
    dy = rect.y - py if py < rect.y else (py - (rect.bottom - 1) if py >= rect.bottom else 0)
    return dx * dx + dy * dy


def monitor_for_point(monitors: Sequence[Monitor], point: Point) -> Optional[Monitor]:
    """The monitor whose work area holds ``point``, else the nearest (``geometry.rs``)."""
    for monitor in monitors:
        if monitor.work_area.contains(point):
            return monitor
    if not monitors:
        return None
    return min(monitors, key=lambda m: _distance_sq(m.work_area, point))


def clamp_rect_into(rect: Rect, area: Rect) -> Rect:
    """Fit ``rect`` inside ``area``: shrink to it, then shift (``clamp_rect_into``)."""
    width, height = min(rect.width, area.width), min(rect.height, area.height)
    x = min(max(rect.x, area.x), area.right - width)
    y = min(max(rect.y, area.y), area.bottom - height)
    return Rect(x, y, width, height)


def grab_px(scale: float) -> tuple[int, int]:
    """:data:`TEAR_OFF_GRAB` in physical pixels at ``scale`` (``scaled_grab``)."""
    scale = scale if scale > 0 else 1.0
    return round(TEAR_OFF_GRAB[0] * scale), round(TEAR_OFF_GRAB[1] * scale)


def unclamped_placement(point: Point, size: tuple[int, int], scale: float) -> Rect:
    """Where a window torn off at ``point`` would go before the clamp."""
    gx, gy = grab_px(scale)
    return Rect(round(point[0]) - gx, round(point[1]) - gy, size[0], size[1])


def expected_placement(
    point: Point, size: tuple[int, int], scale: float, monitors: Sequence[Monitor]
) -> Rect:
    """The outer rect the backend gives a window torn off (or moved) at ``point``.

    ``size`` is the outer size of the window the tab came from, ``scale`` its
    scale factor. Mirrors ``place_at_point`` (``geometry.rs``).
    """
    monitor = monitor_for_point(monitors, point)
    if monitor is None:
        raise AssertionError("no monitor to place the window on")
    return clamp_rect_into(unclamped_placement(point, size, scale), monitor.work_area)


def placement_problems(
    actual: Rect,
    point: Point,
    expected: Rect,
    monitors: Sequence[Monitor],
    tol: float,
) -> list[str]:
    """What is wrong with a window placed for a release at ``point`` (empty: right).

    It must lie under the release point, fully on the monitor that holds the
    point, and where :func:`expected_placement` puts it, each within ``tol``.
    """
    problems: list[str] = []
    if not actual.contains(point, tol):
        problems.append(f"the window {actual} is not under the release point {_pt(point)}")
    monitor = monitor_for_point(monitors, point)
    if monitor is None:
        problems.append("no monitor is reported")
    elif not actual.inside(monitor.work_area, tol):
        problems.append(f"the window {actual} is not fully on the work area {monitor.work_area}")
    if abs(actual.x - expected.x) > tol or abs(actual.y - expected.y) > tol:
        problems.append(
            f"the window's corner ({actual.x}, {actual.y}) is not at the expected "
            f"({expected.x}, {expected.y}) for {expected}"
        )
    if abs(actual.width - expected.width) > tol or abs(actual.height - expected.height) > tol:
        problems.append(
            f"the window is {actual.width}x{actual.height}, not "
            f"{expected.width}x{expected.height} like the window it came from"
        )
    return problems


def free_point(
    region: Rect,
    avoid: Iterable[Rect],
    *,
    margin: float,
    prefer: tuple[float, float] = (0.5, 0.5),
) -> Optional[Point]:
    """A point of ``region`` at least ``margin`` from its edges and every ``avoid`` rect.

    Of the grid points that qualify, the one nearest the fraction ``prefer`` of
    ``region`` (``(1, 1)``: towards its bottom-right corner); ``None`` when no
    point qualifies.
    """
    inner = region.grown(-margin)
    if inner.width <= 0 or inner.height <= 0:
        return None
    blocked = [rect.grown(margin) for rect in avoid]
    want = (inner.x + inner.width * prefer[0], inner.y + inner.height * prefer[1])
    candidates = [
        (inner.x + (inner.width - 1) * fx, inner.y + (inner.height - 1) * fy)
        for fx in POINT_GRID
        for fy in POINT_GRID
    ]
    free = [p for p in candidates if not any(rect.contains(p) for rect in blocked)]
    if not free:
        return None
    return min(free, key=lambda p: ((p[0] - want[0]) ** 2 + (p[1] - want[1]) ** 2, p))


def position_for_point(window: WindowGeometry, client: Point, target: Point) -> tuple[int, int]:
    """The outer corner that puts ``window``'s viewport point ``client`` at ``target``."""
    sx, sy = window.client_to_screen(*client)
    return round(window.outer.x + target[0] - sx), round(window.outer.y + target[1] - sy)


@dataclass(frozen=True)
class ScreenUnits:
    """Converts physical screen pixels to the OS-input backend's units and back.

    ``per_os`` is physical pixels per OS unit: 1 on X11 and Windows, the scale
    factor on macOS (points). ``offset`` (OS units) is what a calibrated window
    measured beyond that: the real pointer point minus the converted geometry.
    """

    per_os: float
    offset: Point = (0.0, 0.0)

    @classmethod
    def calibrated(cls, per_os: float, measured_os: Point, geometry_px: Point) -> "ScreenUnits":
        """Units whose offset makes ``geometry_px`` map onto ``measured_os``."""
        return cls(
            per_os,
            (measured_os[0] - geometry_px[0] / per_os, measured_os[1] - geometry_px[1] / per_os),
        )

    def to_os(self, point: Point) -> Point:
        return point[0] / self.per_os + self.offset[0], point[1] / self.per_os + self.offset[1]

    def to_px(self, point: Point) -> Point:
        return (
            (point[0] - self.offset[0]) * self.per_os,
            (point[1] - self.offset[1]) * self.per_os,
        )


def _pt(point: Point) -> str:
    return f"({point[0]:.0f}, {point[1]:.0f})"
