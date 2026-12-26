"""Grades for the one Automation history panel (#5818, slice 9).

Since slice 9 there is one history, in the Automations sidebar since slice 6: every run
record from ``automation-runs.json``, rows with the name and, in words, the
outcome, the time and the terminal (#6026); who started it and the steps are behind the
row. Who started a run reads one of five labels. These pure functions grade what the
live phase reads back from the app, and are tested app-free.
"""

from __future__ import annotations

import re
from typing import Any, Iterable, Mapping

from .grades import row_leftover_text

#: The unified origin label of every recorded origin (``historyFormat.ts``).
ORIGIN_LABELS: dict[str, str] = {
    "manual": "You",
    "palette": "You",
    "hotkey": "Hotkey",
    "on-connect": "Trigger",
    "on-disconnect": "Trigger",
    "on-output-match": "Trigger",
    "scheduled": "Schedule",
    "run-by-automation": "Another automation",
}

#: How a run started, the last part of every row's second line, filtered or not
#: (#6259, #6318; ``automationRunTrigger`` in ``historyFormat.ts``). It describes
#: the run, it is not a setting, so the row may show it, and every row must.
ORIGIN_TAGS: dict[str, str] = {
    "manual": "by you",
    "palette": "from palette",
    "hotkey": "by hotkey",
    "on-connect": "on connect",
    "on-disconnect": "on disconnect",
    "on-output-match": "on output match",
    "scheduled": "by a schedule",
    "run-by-automation": "by another automation",
}


def origin_tag(origin: str, started_by_name: str = "", schedule: str = "") -> str:
    """The trigger a row of ``origin`` ends in; ``""`` for an unknown origin."""
    if origin == "run-by-automation" and started_by_name:
        return f"by {started_by_name}"
    if origin == "scheduled" and schedule:
        return f"by schedule \u201c{schedule}\u201d"
    return ORIGIN_TAGS.get(origin, "")


#: The outcome wording of each stored status (US spelling for ``cancelled``).
STATUS_LABELS: dict[str, str] = {
    "completed": "Completed",
    "failed": "Failed",
    "cancelled": "Stopped",
}

#: A step counter ("3/3", "2 steps", "2 of 3 steps"): never on a row at rest.
STEP_COUNT = re.compile(r"\b\d+\s*/\s*\d+\b|\b\d+\s+(?:of\s+\d+\s+)?steps?\b", re.I)


def _runs(stored: Any) -> list[dict[str, Any]]:
    return [r for r in stored if isinstance(r, dict)] if isinstance(stored, list) else []


def new_runs(stored: Any, before_ids: Iterable[str]) -> list[dict[str, Any]]:
    """The runs recorded since ``before_ids`` was taken, in stored order."""
    seen = set(before_ids)
    return [r for r in _runs(stored) if r.get("id") not in seen]


def record_problems(runs: Any, expected: Mapping[str, str]) -> list[str]:
    """Each automation in ``expected`` has exactly one new record with its origin.

    ``runs`` are the records new to this step, ``expected`` maps an automation
    id to the origin its one record must carry.
    """
    problems: list[str] = []
    for automation_id, origin in expected.items():
        mine = [r for r in _runs(runs) if r.get("automationId") == automation_id]
        if len(mine) != 1:
            problems.append(f"{len(mine)} records for {automation_id}, want 1")
        elif mine[0].get("origin") != origin:
            problems.append(
                f"the record for {automation_id} says {mine[0].get('origin')!r}, want {origin!r}"
            )
    return problems


def run_target(run: "dict[str, Any]") -> str:
    """The terminal a run record names: its ``targetLabel``, else its first ``targetLabels``."""
    label = run.get("targetLabel") or ""
    if not label:
        labels = run.get("targetLabels") or []
        label = labels[0] if labels else ""
    return str(label)


def row_outcome_label(status: str, continued_failures: int = 0) -> str:
    """The outcome a row's line says: "1 step failed" for a completed run whose
    failures were tolerated, its warning icon saying "Completed" (#9095)."""
    if status == "completed" and continued_failures > 0:
        return f"{continued_failures} step{'' if continued_failures == 1 else 's'} failed"
    return STATUS_LABELS.get(status, status)


def row_problems(
    row_text: str,
    name: str,
    status: str,
    time_text: str,
    target: str = "",
    origin: str = "",
    started_by_name: str = "",
    continued_failures: int = 0,
) -> list[str]:
    """A history row at rest: the name, the outcome in words, the time and the terminal.

    With ``target`` given, the row must name the run's terminal ("on <target>",
    #7246), so two runs of one automation that ended together read apart.

    With ``origin`` given, the row must also say how the run started
    (``origin_tag``), filtered or not (#6318), before its outcome (#6700): that
    trigger, and only that one, is allowed on the row. Any other words still
    fail as settings text.
    """
    problems: list[str] = []
    shown = " ".join(row_text.split())
    if name not in shown:
        problems.append(f"the row does not name {name!r}: {shown!r}")
    counts = STEP_COUNT.findall(shown)
    if counts:
        problems.append(f"the row shows a step count {counts}: {shown!r}")
    outcome = row_outcome_label(status, continued_failures)
    if outcome not in shown:
        problems.append(f"the row does not say {outcome!r}: {shown!r}")
    if target and target not in shown:
        problems.append(f"the row does not name {target!r}: {shown!r}")
    # The row names its terminal as "on <name>", "+N" for a fan-out (#7246).
    target_piece = target
    if target:
        on_target = re.search(r"\bon " + re.escape(target) + r"(?: \+\d+)?", shown)
        if on_target:
            target_piece = on_target.group(0)
    tag = origin_tag(origin, started_by_name) if origin else ""
    if tag and tag not in shown:
        problems.append(f"the row does not say {tag!r}: {shown!r}")
    # How it started leads the line, not the outcome every row shares (#6700).
    after_name = shown[shown.find(name) + len(name):] if name in shown else shown
    if tag and tag in after_name and outcome in after_name:
        if after_name.find(outcome) < after_name.find(tag):
            problems.append(f"the row leads with {outcome!r}, not {tag!r}: {shown!r}")
    left = row_leftover_text(shown, [outcome, name, time_text, target_piece, tag])
    # Separators (", " before an outcome said only to assistive tech, " · ")
    # are not settings text: only words or numbers are.
    if any(ch.isalnum() for ch in left):
        problems.append(f"settings text on the row: {left!r}")
    return problems


def tag_prefix_problems(prefix: Mapping[str, Any], row: Mapping[str, Any]) -> list[str]:
    """The trigger's "by" / "from" is never cut at a narrow sidebar (#6326).

    ``prefix`` is ``measure_element`` of ``automation-run-tag-prefix-<id>``,
    ``row`` of the row's toggle: the prefix shows all its words, inside the row.
    A row too narrow for its whole second line leaves the trigger part out
    whole (#8076: the line never wraps, the full line is in its tooltip); that
    part renders no box at all, unlike a prefix squeezed to nothing beside a
    name that still shows (#6326).
    """
    problems: list[str] = []
    text = (prefix.get("text") or "").strip()
    if not text:
        return ["the row says nothing of how the run started"]
    p = prefix.get("rect") or {}
    if p and float(p.get("width") or 0) == 0 and float(p.get("height") or 0) == 0:
        return []
    if float(prefix.get("scrollWidth") or 0) > float(prefix.get("clientWidth") or 0) + 1:
        problems.append(f"the trigger's {text!r} is cut")
    p, r = prefix.get("rect") or {}, row.get("rect") or {}
    if p and r:
        right = float(p["x"]) + float(p["width"])
        if float(p["width"]) < 1 or right > float(r["x"]) + float(r["width"]) + 1:
            problems.append(f"the trigger's {text!r} is outside the row")
    return problems


def outcome_word_problems(shown: str, status: str, continued_failures: int = 0) -> list[str]:
    """Every row says its outcome in visible words, not only by colour (#6214)."""
    want = row_outcome_label(status, continued_failures)
    text = " ".join(shown.split())
    if not text.startswith(want):
        return [f"the row's visible outcome reads {text!r}, want {want!r}"]
    return []


def origin_label(origin: str, started_by_name: str = "") -> str | None:
    """What "Started by" reads for ``origin``; ``None`` for an unknown origin.

    Since #6211 a run another automation started names that automation
    (``startedByName``) instead of "Another automation", when it was recorded.
    """
    if origin == "run-by-automation" and started_by_name:
        return started_by_name
    return ORIGIN_LABELS.get(origin)


def origin_problems(shown: str, origin: str, started_by_name: str = "") -> list[str]:
    """A disclosed run names who started it: the calling automation, else the unified label."""
    want = origin_label(origin, started_by_name)
    if want is None:
        return [f"unknown origin {origin!r}"]
    text = " ".join(shown.split())
    if not text.startswith(want):
        return [f"origin reads {text!r}, want {want!r}"]
    if origin == "palette" and "command palette" not in text:
        return [f"a palette run does not say so: {text!r}"]
    return []


def caller_link_problems(
    run: Mapping[str, Any], has_link: bool, listed_ids: Iterable[str]
) -> list[str]:
    """A nested run links to the run that started it while that run is recorded (#6211).

    The ``automation-run-caller-{id}`` link is there exactly when the run names its
    caller (``startedByName``) and the caller's run (``startedByRunId``) is in
    ``listed_ids``: the whole history, since a filter that hides the caller no longer
    drops the link but clears itself when it is followed (#6259).
    """
    caller = run.get("startedByRunId")
    want = bool(
        run.get("origin") == "run-by-automation"
        and run.get("startedByName")
        and caller
        and caller in set(listed_ids)
    )
    if want and not has_link:
        return [f"{run.get('id')} names its caller without a link to run {caller}"]
    if has_link and not want:
        return [f"{run.get('id')} links to a caller run that is not recorded"]
    return []


def clear_confirm_problems(confirm_label: str, offers_wider: bool, count: int) -> list[str]:
    """A filtered clear's confirmation clears what it says, and nothing wider (#6318).

    Its danger button says how many runs go ("Clear 3 runs", the header's
    "Clear runs…" counted), and it offers no "Clear all history…" next to it.
    """
    problems: list[str] = []
    runs = "1 run" if count == 1 else f"{count} runs"
    want = f"Clear {runs}"
    label = " ".join(confirm_label.split())
    if label != want:
        problems.append(f"the confirm button reads {label!r}, want {want!r}")
    if offers_wider:
        problems.append("the filtered confirmation also offers to clear every automation")
    return problems


def time_kept_problems(filtered: Mapping[str, str], full: Mapping[str, str]) -> list[str]:
    """A run's time reads the same filtered as in the full list (#6318)."""
    return [
        f"{rid} reads {when!r} filtered, {full[rid]!r} in the full list"
        for rid, when in filtered.items()
        if rid in full and when != full[rid]
    ]


def filtered_problems(listed_ids: Iterable[str], runs: Any, automation_id: str) -> list[str]:
    """The filtered list holds exactly that automation's runs."""
    want = {r.get("id") for r in _runs(runs) if r.get("automationId") == automation_id}
    got = set(listed_ids)
    problems: list[str] = []
    if got - want:
        problems.append(f"runs of other automations listed: {sorted(got - want)}")
    if want - got:
        problems.append(f"runs of the automation missing: {sorted(want - got)}")
    return problems
