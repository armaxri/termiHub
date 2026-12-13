"""The pytest plugin each stress-repeat session loads (#6361).

``termihub_harness.stress_repeat`` runs every repeat as its own pytest session
with ``-p termihub_harness.stress_plugin``. The plugin folds each test's phase
reports into one outcome (a failure in any phase wins, then a skip), keeps the
first failure line, notes a ``[#6361]`` retype in the captured output, and at
session end writes them, keyed by exact node id, to the JSON file named by
:data:`REPORT_ENV`. Only the controller writes: xdist workers send their
reports to it. Without :data:`REPORT_ENV` the plugin does nothing.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict, Optional

#: The plugin writes the session's per-test outcomes to this file.
REPORT_ENV = "TERMIHUB_STRESS_REPORT"

#: What the harness prints when it typed a lost line again (#6361,
#: ``ui.terminal.type_until_shown``): a repeat that passed only thanks to a
#: retype counts as ``retyped``.
RETYPE_MARK = "[#6361]"


_outcomes: Dict[str, Dict[str, Any]] = {}


def _phase_outcome(report: Any) -> Optional[str]:
    """The outcome one phase report contributes, or ``None`` for a pass."""
    if report.failed:
        return "failed"
    if report.skipped:
        return "skipped"
    return None


def pytest_runtest_logreport(report: Any) -> None:
    """Fold each phase into its test's outcome: a failure in any phase wins."""
    if not os.environ.get(REPORT_ENV):
        return
    entry = _outcomes.setdefault(
        report.nodeid, {"outcome": "passed", "message": "", "retyped": False}
    )
    phase = _phase_outcome(report)
    if phase == "failed":
        entry["outcome"] = "failed"
        if not entry["message"]:
            entry["message"] = _failure_message(report)
    elif phase == "skipped" and entry["outcome"] == "passed":
        entry["outcome"] = "skipped"
        entry["message"] = _skip_message(report)
    captured = getattr(report, "capstderr", "") + getattr(report, "capstdout", "")
    if RETYPE_MARK in captured:
        entry["retyped"] = True


def _failure_message(report: Any) -> str:
    crash = getattr(getattr(report, "longrepr", None), "reprcrash", None)
    text = getattr(crash, "message", None) or str(getattr(report, "longrepr", "") or "")
    return (
        f"{report.when}: {text.strip().splitlines()[0] if text.strip() else 'failed'}"[
            :300
        ]
    )


def _skip_message(report: Any) -> str:
    longrepr = getattr(report, "longrepr", None)
    if isinstance(longrepr, tuple) and len(longrepr) == 3:
        return str(longrepr[2])[:300]
    return str(longrepr or "")[:300]


def pytest_sessionfinish(session: Any, exitstatus: int) -> None:
    """Write the outcomes (the controller only: xdist workers report to it)."""
    path = os.environ.get(REPORT_ENV)
    if not path or hasattr(session.config, "workerinput"):
        return
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps({"exitstatus": int(exitstatus), "tests": _outcomes}, indent=2),
        encoding="utf-8",
    )
