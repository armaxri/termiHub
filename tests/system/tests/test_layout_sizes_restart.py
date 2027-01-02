"""The sizes the user drags the docked edges to come back after a restart (#10163).

#10157 keeps three sizes in ``LayoutConfig`` (``settings.json`` ▸ ``layout``):

* ``sidebarWidth``: the sidebar's edge (``sidebar-resize-handle``);
* ``sidebarSectionShare``: the separator between the Saved connections and the
  Remote agents sections (``sidebar-outer-separator``, experimental features);
* ``transferPanelHeight``: the Transfers panel's top edge
  (``transfer-queue-resize-handle``).

Unit tests cover the store round trip, the startup hydration and the old
settings fallback. This suite drives the real app: it drags each edge with the
bridge's mouse drag, waits until ``settings.json`` holds the new size (the
layout write is debounced, and the restart kills the app), restarts against
the same config dir and checks each edge is where it was left. A second window
then opens at the saved sidebar width.

Every edge is the shared resize handle (``useDragResize``): a
``role="separator"`` whose ``aria-valuenow`` is the size it shows, in layout
px for the widths and heights and in percent for the section share. The suite
reads the sizes there, so the check does not depend on the interface zoom.

The Transfers panel only shows while it has rows, so the suite puts one row
into the ``transfers`` region through the ``transfer.progress`` intent, as
``test_transfer_queue.TestTransferQueuePanel`` does: no container needed.

The pure helpers at the top run app-free in the normal lane. The live class
is marked ``integration`` and runs in the nightly.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

import pytest
from test_transfer_queue import TransferQueueReads, progress

from termihub_harness import SettingsUi, SidebarUi, SystemTest, WindowsUi
from termihub_harness.bridge import Driver

# ── testids (tests/system/testid-catalog.md) ────────────────────────────────
SIDEBAR = "sidebar"
SIDEBAR_EDGE = "sidebar-resize-handle"
SECTION_SEPARATOR = "sidebar-outer-separator"
SAVED_TOGGLE = "connection-list-group-toggle"
AGENTS_TOGGLE = "connection-list-remote-agents-toggle"
TRANSFERS = "transfer-queue"
TRANSFERS_EDGE = "transfer-queue-resize-handle"

#: The ``LayoutConfig`` keys #10157 added (camelCase on disk, as ts-rs names them).
WIDTH_KEY = "sidebarWidth"
SHARE_KEY = "sidebarSectionShare"
HEIGHT_KEY = "transferPanelHeight"

#: How far each edge is asked to move, in its own unit.
SIDEBAR_STEP_PX = 120
SHARE_STEP_PX = 60
TRANSFERS_STEP_PX = 80
#: What a drag must at least move an edge, in its unit, to count as a change.
MIN_MOVE = 3
#: A stored size and the rounded ``aria-valuenow`` may differ by rounding.
TOLERANCE = 1.0


# ── app-free helpers ────────────────────────────────────────────────────────
@dataclass(frozen=True)
class EdgeValue:
    """A resize handle's ``aria-valuenow`` / ``-valuemin`` / ``-valuemax``."""

    now: float
    low: float
    high: float


def edge_value(attrs: dict[str, Optional[str]]) -> Optional[EdgeValue]:
    """The handle's value from its ARIA attributes; ``None`` if one is missing or not a number."""
    try:
        return EdgeValue(
            now=float(attrs["aria-valuenow"] or ""),
            low=float(attrs["aria-valuemin"] or ""),
            high=float(attrs["aria-valuemax"] or ""),
        )
    except (KeyError, TypeError, ValueError):
        return None


def drag_delta(edge: EdgeValue, step: float, *, margin: float = 5.0) -> float:
    """How far to move ``edge`` (in its unit): ``step`` toward its larger end if
    there is room, else toward the smaller end, kept ``margin`` inside the bounds.

    Returns ``0`` when the edge has no room to move either way.
    """
    room_up = edge.high - margin - edge.now
    room_down = edge.now - (edge.low + margin)
    if room_up >= MIN_MOVE:
        return min(step, room_up)
    if room_down >= MIN_MOVE:
        return -min(step, room_down)
    return 0.0


def saved_layout_sizes(settings: Any) -> dict[str, Any]:
    """The three #10157 sizes in a ``settings.json`` document; a missing one reads ``None``."""
    layout = settings.get("layout") if isinstance(settings, dict) else None
    layout = layout if isinstance(layout, dict) else {}
    return {key: layout.get(key) for key in (WIDTH_KEY, SHARE_KEY, HEIGHT_KEY)}


def same_size(stored: Any, shown: float, tolerance: float = TOLERANCE) -> bool:
    """Whether a stored size is the one an edge shows (which is rounded)."""
    if isinstance(stored, bool) or not isinstance(stored, (int, float)):
        return False
    return abs(float(stored) - shown) <= tolerance


def test_edge_value_reads_the_aria_attributes():
    value = edge_value(
        {"aria-valuenow": "260", "aria-valuemin": "180", "aria-valuemax": "600"}
    )
    assert value == EdgeValue(now=260.0, low=180.0, high=600.0)


def test_edge_value_is_none_without_a_number():
    assert (
        edge_value({"aria-valuenow": None, "aria-valuemin": "0", "aria-valuemax": "1"})
        is None
    )
    assert (
        edge_value({"aria-valuenow": "x", "aria-valuemin": "0", "aria-valuemax": "1"})
        is None
    )
    assert edge_value({}) is None


def test_drag_delta_grows_when_there_is_room():
    assert drag_delta(EdgeValue(260, 180, 600), 120) == 120


def test_drag_delta_stops_short_of_the_larger_end():
    assert drag_delta(EdgeValue(260, 180, 300), 120) == 35


def test_drag_delta_shrinks_at_the_larger_end():
    assert drag_delta(EdgeValue(595, 180, 600), 120) == -120
    assert drag_delta(EdgeValue(95, 5, 95), 60) == -60
    assert drag_delta(EdgeValue(250, 180, 250), 120) == -65


def test_drag_delta_is_zero_without_room():
    assert drag_delta(EdgeValue(100, 100, 104), 50) == 0


def test_saved_layout_sizes_reads_the_layout_keys():
    doc = {
        "layout": {
            "sidebarWidth": 380,
            "sidebarSectionShare": 62.5,
            "sidebarVisible": True,
        }
    }
    assert saved_layout_sizes(doc) == {
        WIDTH_KEY: 380,
        SHARE_KEY: 62.5,
        HEIGHT_KEY: None,
    }


def test_saved_layout_sizes_without_a_layout():
    empty = {WIDTH_KEY: None, SHARE_KEY: None, HEIGHT_KEY: None}
    assert saved_layout_sizes({}) == empty
    assert saved_layout_sizes({"layout": None}) == empty
    assert saved_layout_sizes(None) == empty


def test_same_size_allows_the_rounding_of_the_shown_value():
    assert same_size(380.4, 380)
    assert same_size(62, 62)
    assert not same_size(375, 380)
    assert not same_size(None, 380)
    assert not same_size(True, 1)


# ── Live suite ───────────────────────────────────────────────────────────────
@pytest.mark.integration
class TestLayoutSizesSurviveRestart(
    TransferQueueReads, WindowsUi, SettingsUi, SidebarUi, SystemTest
):
    """Drag the three edges, restart, find them where they were; then a second window.

    One app for the suite; the tests run in order and build on each other:
    ``test_10`` leaves the sizes, ``test_20`` restarts and reads them back and
    ``test_30`` opens a window. The sizes shown before the restart are kept on
    the class.
    """

    shown: dict[str, float] = {}

    # ── reading the edges ────────────────────────────────────────────────────
    def edge(
        self, test_id: str, driver: Optional[Driver] = None
    ) -> Optional[EdgeValue]:
        target = driver or self.driver
        if not target.exists(test_id):
            return None
        return edge_value(
            {
                name: target.get_attribute(test_id, name)
                for name in ("aria-valuenow", "aria-valuemin", "aria-valuemax")
            }
        )

    def wait_edge(self, test_id: str) -> EdgeValue:
        return self.wait(lambda: self.edge(test_id), what=f"the {test_id} separator")

    def drag_edge(
        self, test_id: str, step: float, *, dx: int = 0, dy: int = 0
    ) -> float:
        """Drag ``test_id`` by about ``step`` units (the sign of ``dx``/``dy`` is the
        direction that grows it); return the value it then shows."""
        before = self.wait_edge(test_id)
        delta = drag_delta(before, step)
        assert delta, f"the {test_id} separator has no room to move: {before}"
        scale = delta / step
        self.driver.drag(test_id, dx * scale, dy * scale)
        moved = self.wait(
            lambda: (
                (e := self.edge(test_id)) is not None
                and abs(e.now - before.now) >= MIN_MOVE
                and e
            ),
            what=f"the {test_id} separator to move",
        )
        return moved.now

    def wait_saved(self, key: str, shown: float) -> None:
        """Wait until ``settings.json`` holds ``shown`` for ``key`` (the write is debounced)."""

        def stored() -> Any:
            return saved_layout_sizes(self.persisted_settings())[key]

        try:
            self.wait(
                lambda: same_size(stored(), shown), what=f"settings.json layout.{key}"
            )
        except AssertionError as exc:
            raise AssertionError(
                f"{exc}; want {shown}, it holds {stored()!r}"
            ) from None

    # ── the surfaces ─────────────────────────────────────────────────────────
    def show_both_sections(self) -> None:
        """Experimental features on, Connections sidebar, both sections expanded."""
        self.enable_experimental_features()
        self.switch_to_connections_sidebar()
        for toggle in (SAVED_TOGGLE, AGENTS_TOGGLE):
            self.wait(
                lambda t=toggle: self.driver.exists(t), what=f"the {toggle} header"
            )
            if self.driver.get_attribute(toggle, "aria-expanded") == "false":
                self.driver.click(toggle)
                self.wait(
                    lambda t=toggle: (
                        self.driver.get_attribute(t, "aria-expanded") == "true"
                    ),
                    what=f"the {toggle} section to expand",
                )
        self.wait_edge(SECTION_SEPARATOR)

    def show_transfers(self) -> None:
        """One active row in the ``transfers`` region, so the panel and its edge show."""
        self.projection_dispatch_intent(
            "transfer.replace", {"queue": {}, "minimized": False}
        )
        self.projection_dispatch_intent(
            "transfer.progress", {"progress": progress(transferred=100, total=1000)}
        )
        self.wait(lambda: self.driver.exists(TRANSFERS), what="the Transfers panel")
        self.wait_edge(TRANSFERS_EDGE)

    def hide_transfers(self) -> None:
        self.projection_dispatch_intent(
            "transfer.replace", {"queue": {}, "minimized": False}
        )

    # ── tests ────────────────────────────────────────────────────────────────
    def test_10_dragged_sizes_are_saved(self):
        cls = type(self)
        cls.shown = {}
        self.switch_to_connections_sidebar()

        # The sidebar sits on the left by default: dragging its edge right widens it.
        width = self.drag_edge(SIDEBAR_EDGE, SIDEBAR_STEP_PX, dx=SIDEBAR_STEP_PX)
        self.wait_saved(WIDTH_KEY, width)
        rect = self.driver.measure_element(SIDEBAR)["rect"]
        assert rect["width"] > 0, f"the sidebar has no width: {rect}"
        cls.shown[WIDTH_KEY] = width

        # The separator is the Saved section's share: dragging it down grows it.
        self.show_both_sections()
        share = self.drag_edge(SECTION_SEPARATOR, SHARE_STEP_PX, dy=SHARE_STEP_PX)
        self.wait_saved(SHARE_KEY, share)
        cls.shown[SHARE_KEY] = share

        # The Transfers panel sits below its edge: dragging the edge up grows it.
        self.show_transfers()
        height = self.drag_edge(
            TRANSFERS_EDGE, TRANSFERS_STEP_PX, dy=-TRANSFERS_STEP_PX
        )
        self.wait_saved(HEIGHT_KEY, height)
        cls.shown[HEIGHT_KEY] = height
        self.hide_transfers()

        # Each write keeps the others: all three are on disk together.
        saved = saved_layout_sizes(self.persisted_settings())
        for key, value in cls.shown.items():
            assert same_size(saved[key], value), (
                f"layout.{key}: saved {saved[key]!r}, shown {value}"
            )

    def test_20_the_sizes_come_back_after_a_restart(self):
        shown = type(self).shown
        assert set(shown) == {WIDTH_KEY, SHARE_KEY, HEIGHT_KEY}, (
            f"test_10 left no sizes to restart with: {shown}"
        )
        self.restart_app()
        self.switch_to_connections_sidebar()

        width = self.wait_edge(SIDEBAR_EDGE).now
        assert same_size(shown[WIDTH_KEY], width), (
            f"the sidebar came back {width} px wide, it was {shown[WIDTH_KEY]} px"
        )

        self.show_both_sections()
        share = self.wait_edge(SECTION_SEPARATOR).now
        assert same_size(shown[SHARE_KEY], share), (
            f"the Saved section came back at {share} %, it was {shown[SHARE_KEY]} %"
        )

        self.show_transfers()
        height = self.wait_edge(TRANSFERS_EDGE).now
        self.hide_transfers()
        assert same_size(shown[HEIGHT_KEY], height), (
            f"the Transfers list came back {height} px high, it was {shown[HEIGHT_KEY]} px"
        )

    def test_30_a_new_window_opens_at_the_saved_sidebar_width(self):
        saved = saved_layout_sizes(self.persisted_settings())[WIDTH_KEY]
        assert isinstance(saved, (int, float)), f"no saved sidebar width: {saved!r}"
        second = self.open_new_window()
        try:
            # The window starts at the default width until its settings load, so
            # wait for the saved one; a timeout names the width it kept.
            try:
                self.wait(
                    lambda: same_size(saved, second.get_state(WIDTH_KEY)),
                    what="the new window's saved sidebar width",
                )
            except AssertionError as exc:
                width = second.get_state(WIDTH_KEY)
                raise AssertionError(
                    f"{exc}; {saved} px is saved, it is {width!r}"
                ) from None
            # A window too narrow for a docked sidebar shows it as a drawer, with
            # no edge; a docked one shows the saved width, capped to the window.
            edge = self.edge(SIDEBAR_EDGE, second)
            if edge is not None:
                assert same_size(min(float(saved), edge.high), edge.now), (
                    f"the new window's sidebar edge shows {edge}, {saved} px is saved"
                )
        finally:
            self.request_close(second)
