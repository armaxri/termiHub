"""Second-display drop grade of the product run (MT-NIN-03): pure geometry.

``tests/test_product_run_second_display.py`` moves the test window onto each
monitor with a different scale factor (test-bridge ``moveWindow``, #7064) and
drops a file near the split divider there. This picks the monitors and the
spot, and checks the window really sits on the monitor, at its scale. Unit-
tested in ``tests/test_product_run_raspberry_pi_helpers.py``.
"""

from __future__ import annotations

from typing import Optional, Sequence

from ..window_layout import Monitor, Rect, WindowGeometry, monitor_for_point

#: Margin from a work area's top-left corner when placing the window, in
#: physical pixels (clear of the menu bar and the Dock edge).
PLACE_MARGIN = 80


def monitors_by_scale(monitors: Sequence[Monitor]) -> list[Monitor]:
    """One monitor per distinct scale factor, lowest scale first.

    Fewer than two entries means there is no second scale to grade on.
    """
    chosen: dict[float, Monitor] = {}
    for monitor in monitors:
        key = round(monitor.scale, 2)
        current = chosen.get(key)
        if current is None or monitor.work_area.width > current.work_area.width:
            chosen[key] = monitor
    return [chosen[k] for k in sorted(chosen)]


def placement_on(monitor: Monitor, window: Rect) -> tuple[int, int]:
    """The outer top-left corner that puts ``window`` inside ``monitor``'s work area."""
    area = monitor.work_area
    x = area.x + min(PLACE_MARGIN, max(0, area.width - window.width))
    y = area.y + min(PLACE_MARGIN, max(0, area.height - window.height))
    return int(x), int(y)


def on_monitor_problems(
    geometry: WindowGeometry, monitor: Monitor, device_pixel_ratio: Optional[float]
) -> list[str]:
    """Why the window is not (yet) on ``monitor`` at its scale; ``[]`` when it is."""
    problems: list[str] = []
    here = monitor_for_point(geometry.monitors, geometry.outer.center)
    if here is None or here.work_area != monitor.work_area:
        problems.append(f"the window centre {geometry.outer.center} is not on {monitor.work_area}")
    if abs(geometry.scale - monitor.scale) > 0.01:
        problems.append(f"window scale {geometry.scale}, the monitor's is {monitor.scale}")
    if device_pixel_ratio is None or abs(device_pixel_ratio - monitor.scale) > 0.01:
        problems.append(f"page devicePixelRatio {device_pixel_ratio}, expected {monitor.scale}")
    return problems
