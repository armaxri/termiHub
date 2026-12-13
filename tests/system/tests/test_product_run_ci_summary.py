"""The product run's CI job summary (#7310): pure rendering, no app."""

from __future__ import annotations

import json

from termihub_harness.product_run import ci_summary


def _doc(steps):
    counts: dict[str, int] = {}
    for step in steps:
        counts[step["status"]] = counts.get(step["status"], 0) + 1
    return {"run_id": "20261211T101500Z", "state": "finished", "summary": counts, "steps": steps}


def test_a_green_run_is_one_line_of_counts():
    text = ci_summary.render(_doc([{"id": "a", "title": "A", "status": "pass"}] * 3))
    assert text.splitlines() == ["### Product run 20261211T101500Z: finished", "", "3 pass"]


def test_open_steps_are_listed_failures_first_with_their_reason():
    text = ci_summary.render(
        _doc(
            [
                {"id": "pi", "title": "Raspberry Pi", "status": "not-tested", "reason": "no host"},
                {"id": "ok", "title": "Fine", "status": "pass"},
                {"id": "touch", "title": "Touch ID", "status": "human", "reason": "unattended"},
                {"id": "save", "title": "Save | reconnect", "status": "fail", "reason": "a\nb"},
            ]
        )
    )
    rows = [line for line in text.splitlines() if line.startswith("| ") and "---" not in line]
    assert rows == [
        "| Status | Step | Reason |",
        "| fail | Save \\| reconnect | a b |",
        "| human | Touch ID | unattended |",
        "| not-tested | Raspberry Pi | no host |",
    ]
    assert "1 not-tested, 1 pass, 1 human, 1 fail" in text
    assert "Fine" not in text


def test_a_step_without_a_title_or_reason_and_an_unknown_status_still_render():
    text = ci_summary.render(_doc([{"id": "x-1", "status": "aborted"}]))
    assert "| aborted | x-1 |  |" in text


def test_a_long_reason_is_cut():
    text = ci_summary.render(
        _doc([{"id": "x", "title": "X", "status": "fail", "reason": "r" * 1000}])
    )
    row = next(line for line in text.splitlines() if line.startswith("| fail"))
    assert len(row) < ci_summary.REASON_LIMIT + 40 and row.rstrip(" |").endswith("…")


def test_an_aborted_run_without_steps_says_so():
    text = ci_summary.render({"run_id": "r", "state": "aborted", "summary": {}, "steps": []})
    assert text.splitlines() == ["### Product run r: aborted", "", "no steps"]


def test_the_command_prints_the_summary_of_a_results_file(tmp_path, capsys):
    path = tmp_path / "results.json"
    path.write_text(json.dumps(_doc([{"id": "a", "title": "A", "status": "pass"}])), "utf-8")
    assert ci_summary.main([str(path)]) == 0
    assert capsys.readouterr().out.startswith("### Product run 20261211T101500Z: finished")
    assert ci_summary.main([]) == 2
