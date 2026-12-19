"""App-free tests of the hovered / selected file-row grade (#8126).

The live grade runs in the product run's files phase
(``test_product_run_files.py``, steps ``files.row-hover`` and
``files.row-selected``); these grade fixed readings and a fake bridge, and run
in the normal lane.
"""

from __future__ import annotations

from typing import Any, Optional

from termihub_harness.product_run.file_rows import (
    SIZE_HEADER,
    describe,
    file_row_problems,
    menu_testid,
    read_file_row,
)

NAME = "alpha.txt"


def _box(x: float, width: float, text: str = "", **over: Any) -> dict[str, Any]:
    box = {"text": text, "rect": {"x": x, "y": 10.0, "width": width, "height": 18.0},
           "visible": True, "overflows": False}
    box.update(over)
    return box


def _reading(**over: Any) -> dict[str, Any]:
    """The #8112 layout: name, Modified, Size, then the "…" button, all apart."""
    r = {
        "text": f"{NAME}2m6 B",
        "items": [_box(30, 120, NAME), _box(160, 30, "2m"), _box(196, 40, "6 B")],
        "menu": _box(240, 22),
        "selected": "false",
        "size_column": True,
    }
    r.update(over)
    return r


def test_grade_apart_columns_pass():
    assert file_row_problems(_reading(), NAME, state="hovered") == []
    assert file_row_problems(_reading(selected="true"), NAME, state="selected", selected=True) == []


def test_grade_permissions_over_the_name_and_size_fails():
    # The #8112 failing shape: the mode drawn on the row, over the size cell.
    r = _reading(
        text=f"{NAME}2m-rw-r--r--",
        items=[_box(30, 120, NAME), _box(160, 30, "2m"), _box(140, 96, "-rw-r--r--")],
    )
    problems = file_row_problems(r, NAME, state="hovered")
    assert any("permissions text ('-rw-r--r--')" in p for p in problems)
    assert any("shows no size" in p for p in problems)
    assert any("name and '-rw-r--r--' overlap" in p for p in problems)


def test_grade_octal_mode_cell_fails():
    r = _reading(items=[*_reading()["items"], _box(200, 20, "644")], text=f"{NAME}2m6 B644")
    assert any("permissions text ('644')" in p for p in file_row_problems(r, NAME, state="hovered"))


def test_grade_menu_over_the_size_fails():
    problems = file_row_problems(_reading(menu=_box(220, 22)), NAME, state="hovered")
    assert problems == ["hovered: '6 B' and '…' overlap by 16.0px"]


def test_grade_missing_menu_and_name_fail():
    problems = file_row_problems(
        _reading(menu=None, items=[_box(30, 120, "alpha"), _box(196, 40, "6 B")]),
        NAME, state="selected",
    )
    assert any("does not name its file" in p for p in problems)
    assert any("no '…' button" in p for p in problems)


def test_grade_cut_name_fails_but_middle_cut_name_passes():
    cut = _reading(items=[_box(30, 120, NAME, overflows=True), _box(196, 40, "6 B")])
    assert any("cut short" in p for p in file_row_problems(cut, NAME, state="hovered"))
    # A middle-cut name is a head and a tail box: cut by design, still spelled.
    middle = _reading(
        items=[_box(30, 60, "alpha", overflows=True), _box(90, 40, ".txt"), _box(196, 40, "6 B")]
    )
    assert file_row_problems(middle, NAME, state="hovered") == []


def test_grade_hidden_size_column_needs_no_size():
    r = _reading(items=[_box(30, 120, NAME)], text=NAME, size_column=False)
    assert file_row_problems(r, NAME, state="hovered") == []


def test_grade_selection_state():
    problems = file_row_problems(_reading(), NAME, state="selected", selected=True)
    assert problems == ["selected: aria-selected is 'false', expected true"]


class _Driver:
    def __init__(self, menu: bool = True) -> None:
        self.menu = menu

    def exists(self, test_id: str) -> bool:
        return test_id != menu_testid(NAME) or self.menu

    def measure_element(self, test_id: str, descendants: Optional[str] = None) -> dict[str, Any]:
        if test_id == f"file-row-{NAME}":
            assert descendants == "text"
            items = [_box(30, 120, NAME), _box(0, 0, "x", visible=False), _box(196, 40, "6 B")]
            return {**_box(0, 270, f"{NAME}6 B"), "items": items}
        if test_id == SIZE_HEADER:
            return _box(196, 40, "Size")
        return _box(240, 22)

    def get_attribute(self, test_id: str, name: str) -> Optional[str]:
        return "true" if name == "aria-selected" else None


def test_read_file_row_keeps_visible_boxes_and_the_menu():
    r = read_file_row(_Driver(), NAME)
    assert [i["text"] for i in r["items"]] == [NAME, "6 B"]
    assert r["menu"] is not None and r["size_column"] and r["selected"] == "true"
    assert file_row_problems(r, NAME, state="selected", selected=True) == []
    assert describe(r) == "'alpha.txt'@30-150, '6 B'@196-236, '…'@240-262; selected=true"
    assert read_file_row(_Driver(menu=False), NAME)["menu"] is None
