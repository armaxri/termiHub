"""Ink geometry of a painted terminal row (#6380).

The Python twin of ``tests/visual/glyphGeometry.ts``: given the device pixels
of one painted cell row, the cell width and the theme background, it measures
how much ink each cell carries and how far that ink spreads, so a grade can
say "the hyphen fills its cell and runs into its neighbours" or "the colon
carries less ink than one period" without a reference image.

- :func:`measure_row` — per-cell ink mass, ink columns and whether the ink
  runs into a neighbouring glyph;
- :func:`grade_glyphs` — the verdicts: a hyphen's ink under
  :data:`MAX_HYPHEN_WIDTH` of its cell and touching nothing, every colon at
  least :data:`MIN_COLON_TO_PERIOD` of one period's ink.

Pure functions over a :class:`~termihub_harness.window_capture.Frame`,
unit-tested in the normal lane (``tests/test_glyph_geometry.py``) against a
row cropped from the reported Windows screenshot.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Sequence

from .window_capture import Frame

#: A column counts as ink when its strongest pixel reaches this coverage.
INK_COLUMN = 0.35
#: Below this channel distance from the background the row is unpainted.
MIN_TEXT_CONTRAST = 64
#: A hyphen must leave clear space in its cell (an en dash fills it).
MAX_HYPHEN_WIDTH = 0.6
#: A colon's two dots together must carry at least one period's ink.
MIN_COLON_TO_PERIOD = 1.0


class UnpaintedRow(ValueError):
    """The graded row shows no text yet (the renderer has not painted it)."""


@dataclass(frozen=True)
class CellInk:
    """What was measured for one cell."""

    index: int
    char: str
    #: Summed ink coverage (0..1 per pixel) over the cell.
    mass: float
    #: Ink columns of the glyph inside its cell: those of the contiguous run
    #: through its strongest column.
    ink_columns: int
    #: The ink width over the cell width: the run's columns weighted by their
    #: coverage, so a stroke at a fractional pixel offset (two half-lit edge
    #: columns) counts as the width it really paints.
    width_ratio: float
    #: Whether that run is also a neighbouring glyph's (no blank column between).
    touches_neighbour: bool


@dataclass
class GlyphVerdict:
    """The verdicts the grade asserts, with the numbers behind them."""

    hyphen_width_ratio: float
    touching_hyphens: list[int]
    colon_to_period: float
    failures: list[str] = field(default_factory=list)


def _coverage(row: Frame, background: Sequence[int]) -> list[float]:
    """Each pixel's distance from the background over the row's peak (0..1).

    The mean over the channels: a subpixel (ClearType) colour fringe at a
    glyph's edge moves one channel a lot and the others little.
    """
    d = row.data
    out = [
        (abs(d[i] - background[0]) + abs(d[i + 1] - background[1]) + abs(d[i + 2] - background[2]))
        / 3
        for i in range(0, len(d), 3)
    ]
    peak = max(out)
    if peak < MIN_TEXT_CONTRAST:
        raise UnpaintedRow(f"the row has no text (peak contrast {peak:.0f})")
    return [v / peak for v in out]


def measure_row(
    row: Frame, text: str, cell_width: float, background: Sequence[int]
) -> list[CellInk]:
    """Measure every cell of ``text`` painted from the row's left edge.

    ``cell_width`` is in device pixels and may be fractional.
    """
    cov = _coverage(row, background)
    w = row.width
    col_max = [max(cov[y * w + x] for y in range(row.height)) for x in range(w)]

    # Contiguous runs of ink columns: a glyph's ink is the run through its
    # strongest column, so a neighbour's stroke that overhangs into the cell
    # (an `x`, a `/`) is not counted as this glyph's ink. Two glyphs touch
    # when their strongest columns lie in the same run (no blank between).
    run_of: list[int] = []
    runs = 0
    for x in range(w):
        if col_max[x] < INK_COLUMN:
            run_of.append(-1)
        elif x > 0 and run_of[x - 1] >= 0:
            run_of.append(run_of[x - 1])
        else:
            run_of.append(runs)
            runs += 1

    def bounds(i: int) -> tuple[int, int]:
        return round(i * cell_width), min(w, round((i + 1) * cell_width))

    def core_run(i: int) -> int:
        """The run through cell ``i``'s strongest column, or -1 (no ink)."""
        left, right = bounds(i)
        if left >= right:
            return -1
        peak = max(range(left, right), key=lambda x: col_max[x])
        return run_of[peak]

    cores = [core_run(i) if ch != " " else -1 for i, ch in enumerate(text)]
    cells: list[CellInk] = []
    for i, ch in enumerate(text):
        left, right = bounds(i)
        mass = sum(cov[y * w + x] for x in range(left, right) for y in range(row.height))
        run = cores[i]
        in_run = [x for x in range(left, right) if run >= 0 and run_of[x] == run]
        ink = len(in_run)
        ink_width = sum(col_max[x] for x in in_run)
        touches = run >= 0 and any(
            0 <= j < len(text) and cores[j] == run for j in (i - 1, i + 1)
        )
        cells.append(CellInk(i, ch, mass, ink, ink_width / cell_width, touches))
    return cells


def grade_glyphs(cells: Sequence[CellInk]) -> GlyphVerdict:
    """Grade ``-`` and ``:`` in a measured row (it must contain both, and ``.``)."""
    hyphens = [c for c in cells if c.char == "-"]
    colons = [c for c in cells if c.char == ":"]
    periods = [c for c in cells if c.char == "."]
    if not hyphens or not colons or not periods:
        raise ValueError("the graded row needs at least one '-', ':' and '.'")
    width = max(c.width_ratio for c in hyphens)
    touching = [c.index for c in hyphens if c.touches_neighbour]
    period = sum(c.mass for c in periods) / len(periods)
    colon = min(c.mass for c in colons) / period
    verdict = GlyphVerdict(width, touching, colon)
    if width >= MAX_HYPHEN_WIDTH:
        verdict.failures.append(
            f"a hyphen's ink spans {width:.0%} of its cell "
            f"(limit {MAX_HYPHEN_WIDTH:.0%}): it reads as a dash"
        )
    if touching:
        verdict.failures.append(
            f"hyphens at columns {', '.join(map(str, touching))} run into their neighbours"
        )
    if colon < MIN_COLON_TO_PERIOD:
        verdict.failures.append(
            f"a colon carries {colon:.2f}x the ink of one period "
            f"(minimum {MIN_COLON_TO_PERIOD}): it paints faint"
        )
    return verdict
