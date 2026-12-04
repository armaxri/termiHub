"""Unit tests for the terminal glyph geometry grade (#6380).

The reported Windows row (``tests/visual/fixtures/issue-6380-windows-row.png``,
cropped from the issue's screenshot: MesloLGS at 100 %, 8 px cells) must fail
for both symptoms, and synthetic rows pin each verdict on its own.
"""

from __future__ import annotations

import struct
import zlib
from pathlib import Path

import pytest

from termihub_harness.glyph_geometry import (
    UnpaintedRow,
    grade_glyphs,
    measure_row,
)
from termihub_harness.window_capture import Frame

FIXTURE = (
    Path(__file__).resolve().parents[3] / "tests" / "visual" / "fixtures" / "issue-6380-windows-row.png"
)
ROW_TEXT = 'INFO:     127.0.0.1:50927 - "GET'
BG = (18, 20, 25)
FG = (221, 225, 236)


def _decode_rgb_png(data: bytes) -> Frame:
    """Decode an 8-bit RGB, non-interlaced PNG (the fixture's format)."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos, idat, width, height = 8, b"", 0, 0
    while pos < len(data):
        (length,) = struct.unpack(">I", data[pos : pos + 4])
        kind, body = data[pos + 4 : pos + 8], data[pos + 8 : pos + 8 + length]
        if kind == b"IHDR":
            width, height, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", body)
            assert (depth, color, interlace) == (8, 2, 0), "fixture must be 8-bit RGB"
        elif kind == b"IDAT":
            idat += body
        pos += 12 + length
    raw, stride, bpp = zlib.decompress(idat), width * 3, 3
    out = bytearray()
    prev = bytearray(stride)
    for y in range(height):
        f, line = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1 : (y + 1) * (stride + 1)])
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if f == 1:
                line[x] = (line[x] + a) & 0xFF
            elif f == 2:
                line[x] = (line[x] + b) & 0xFF
            elif f == 3:
                line[x] = (line[x] + (a + b) // 2) & 0xFF
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pred = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                line[x] = (line[x] + pred) & 0xFF
        out += line
        prev = line
    return Frame(width, height, bytes(out))


def _row(cells: list[set[tuple[int, int]]], cell: int = 8, height: int = 16) -> Frame:
    """A row of ``len(cells)`` cells, each with its ink pixels (cell-relative)."""
    width = cell * len(cells)
    buf = bytearray(bytes(BG) * (width * height))
    for i, ink in enumerate(cells):
        for x, y in ink:
            j = (y * width + i * cell + x) * 3
            buf[j : j + 3] = bytes(FG)
    return Frame(width, height, bytes(buf))


def _dot(x: int, y: int, w: int = 2, h: int = 2) -> set[tuple[int, int]]:
    return {(x + dx, y + dy) for dx in range(w) for dy in range(h)}


DIGIT = {(x, y) for x in (1, 6) for y in range(3, 13)} | {(x, y) for x in range(1, 7) for y in (3, 12)}
NARROW_HYPHEN = {(x, 8) for x in range(2, 6)}
WIDE_HYPHEN = {(x, 8) for x in range(0, 8)}
#: As in the reported row: a 3x2 period, colon dots hinted to 2x2 (full) or 2x1 (faint).
PERIOD = _dot(3, 11, w=3)
FULL_COLON = _dot(3, 5) | _dot(3, 11)
FAINT_COLON = _dot(3, 5, h=1) | _dot(3, 11, h=1)


def test_reported_windows_row_fails_for_both_symptoms():
    row = _decode_rgb_png(FIXTURE.read_bytes())
    assert row.width == len(ROW_TEXT) * 8
    cells = measure_row(row, ROW_TEXT, 8, BG)
    hyphen, colon, period = (
        cells[ROW_TEXT.index("-")],
        cells[ROW_TEXT.rindex(":")],
        cells[ROW_TEXT.index(".")],
    )
    # All 8 columns of the cell, 84 % of its width counting their coverage.
    assert hyphen.ink_columns == 8
    assert hyphen.width_ratio > 0.8
    assert colon.mass < period.mass
    verdict = grade_glyphs(cells)
    assert any("reads as a dash" in f for f in verdict.failures)
    assert any("paints faint" in f for f in verdict.failures)


def test_a_narrow_hyphen_and_full_colon_pass():
    text = "0-0:0."
    row = _row([DIGIT, NARROW_HYPHEN, DIGIT, FULL_COLON, DIGIT, PERIOD])
    verdict = grade_glyphs(measure_row(row, text, 8, BG))
    assert verdict.failures == []
    assert verdict.hyphen_width_ratio == pytest.approx(0.5)
    assert verdict.colon_to_period == pytest.approx(8 / 6)


def test_a_cell_wide_hyphen_reads_as_a_dash_and_touches_its_neighbours():
    text = "0-0:."
    row = _row([DIGIT | {(7, 8)}, WIDE_HYPHEN, DIGIT | {(0, 8)}, FULL_COLON, PERIOD])
    verdict = grade_glyphs(measure_row(row, text, 8, BG))
    assert verdict.hyphen_width_ratio == 1
    assert verdict.touching_hyphens == [1]
    assert len(verdict.failures) == 2


def test_a_colon_lighter_than_a_period_paints_faint():
    text = "-:."
    row = _row([NARROW_HYPHEN, FAINT_COLON, PERIOD])
    verdict = grade_glyphs(measure_row(row, text, 8, BG))
    assert verdict.colon_to_period == pytest.approx(4 / 6)
    assert verdict.failures == [
        "a colon carries 0.67x the ink of one period (minimum 1.0): it paints faint"
    ]


def test_an_unpainted_row_is_not_graded():
    with pytest.raises(UnpaintedRow):
        measure_row(Frame.filled(48, 16, BG), "-:.---", 8, BG)


def test_the_row_must_hold_each_graded_glyph():
    cells = measure_row(_row([DIGIT, NARROW_HYPHEN]), "0-", 8, BG)
    with pytest.raises(ValueError, match="needs at least one"):
        grade_glyphs(cells)


def test_a_neighbours_overhang_is_not_the_hyphens_ink():
    """The Windows CI row with the fixed face: `x` overhangs into the `-` cell of `/x-y`.

    Counted per cell, that faint column read as a 63 % hyphen touching its
    neighbour; it is the `x`'s ink, with a blank column before the hyphen.
    """
    sample = '2026-12-04 09:33:26 INFO: a-b-c 127.0.0.1:50927 - "GET /x-y HTTP/1.1"'
    row = _decode_rgb_png(FIXTURE.with_name("issue-6380-windows-dejavu-row.png").read_bytes())
    cells = measure_row(row, sample, 8, (15, 17, 23))
    hyphen = cells[sample.index("x-y") + 1]
    assert hyphen.ink_columns == 4
    assert hyphen.width_ratio == pytest.approx(0.45, abs=0.01)
    assert not hyphen.touches_neighbour
    assert grade_glyphs(cells).failures == []
