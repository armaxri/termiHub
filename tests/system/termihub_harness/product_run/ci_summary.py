"""Markdown summary of a product run for a CI job page (#7310).

``.github/workflows/product-run.yml`` runs the product run unattended on a
runner; nobody watches its progress page there. This turns the run's
``results.json`` into the job summary: the counts per status, then every step
that did not pass with its reason, failures first.

Usage: ``python -m termihub_harness.product_run.ci_summary <results.json>``
(prints Markdown to stdout).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Mapping

#: Statuses in the order they are listed; anything else follows, by name.
_ORDER = ("fail", "human", "not-tested")

#: A reason longer than this is cut: the full text is in ``results.json``.
REASON_LIMIT = 300


def _cell(text: Any) -> str:
    """One table cell: a single line, with the column separator escaped."""
    flat = " ".join(str(text or "").split())
    if len(flat) > REASON_LIMIT:
        flat = flat[: REASON_LIMIT - 1] + "…"
    return flat.replace("|", "\\|")


def render(doc: Mapping[str, Any]) -> str:
    """The Markdown summary of one ``results.json`` document."""
    summary = doc.get("summary") or {}
    counts = ", ".join(f"{n} {status}" for status, n in summary.items() if n) or "no steps"
    lines = [
        f"### Product run {doc.get('run_id', '?')}: {doc.get('state', '?')}",
        "",
        counts,
    ]
    open_steps = [s for s in doc.get("steps") or [] if s.get("status") != "pass"]
    if not open_steps:
        return "\n".join(lines) + "\n"

    def rank(step: Mapping[str, Any]) -> tuple[int, str]:
        status = str(step.get("status"))
        return (_ORDER.index(status) if status in _ORDER else len(_ORDER), status)

    lines += ["", "| Status | Step | Reason |", "| --- | --- | --- |"]
    for step in sorted(open_steps, key=rank):
        name = _cell(step.get("title") or step.get("id"))
        lines.append(f"| {_cell(step.get('status'))} | {name} | {_cell(step.get('reason'))} |")
    return "\n".join(lines) + "\n"


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    sys.stdout.write(render(json.loads(Path(argv[0]).read_text(encoding="utf-8"))))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
