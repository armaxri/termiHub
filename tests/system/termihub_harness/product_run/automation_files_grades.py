"""Grade automations as files and in the command palette (#5818, slice 11).

The functions here grade exported files, what a live run reads over the bridge
and what it stores; each returns a list of problems, empty when the surface
passes. No app needed.
"""

from __future__ import annotations

import json
import re
from typing import Any, Mapping, Optional, Sequence

IMPORT_BUTTON = "import-migration-automations-import-btn"
EXPORT_BUTTON = "import-migration-automations-export-btn"
#: The export picker's Export (#8203): the button opens the picker, all ticked.
EXPORT_SUBMIT = "automation-export-submit"
IMPORT_DIALOG = "automation-import-dialog"
IMPORT_COPIES = "automation-import-copies"
CHOICE_DIALOG = "automation-import-choice-dialog"
CHOICE_CONFIRM = "automation-import-choice-confirm"
CHOICE_REPLACE_NOTE = "automation-import-choice-replace-note"
#: Stamped or chosen by the import, so never compared.
IMPORT_OWNED = ("id", "name", "createdAt", "updatedAt", "triggersEnabled", "legacy")


def export_problems(text: str, names: Sequence[str]) -> list[str]:
    """An export is one versioned list that holds every named automation."""
    try:
        file = json.loads(text)
    except ValueError as exc:
        return [f"the export is not JSON: {exc}"]
    problems = []
    if file.get("version") != 1:
        problems.append(f"the export's version is {file.get('version')!r}")
    extra = sorted(set(file) - {"version", "automations"})
    if extra:
        problems.append(f"the export also holds {extra}")
    got = [a.get("name") for a in file.get("automations") or []]
    problems += [f"{name!r} is not in the export" for name in names if name not in got]
    return problems


def _clean(value: Any) -> Any:
    """``value`` without the parts every import changes: a script file reference."""
    if isinstance(value, list):
        return [_clean(v) for v in value]
    if isinstance(value, Mapping):
        return {k: _clean(v) for k, v in value.items() if k != "sourcePath"}
    return value


def round_trip_problems(
    original: Mapping[str, Any], copy: Optional[Mapping[str, Any]]
) -> list[str]:
    """The imported copy has everything the original has, and nothing else changed."""
    if copy is None:
        return ["the automation was not imported"]
    problems = []
    for key in sorted((set(original) | set(copy)) - set(IMPORT_OWNED)):
        want, got = _clean(original.get(key)), copy.get(key)
        if want != got:
            problems.append(f"{key} is {got!r}, not {want!r}")
    return problems


def disarmed_problems(automation: Optional[Mapping[str, Any]], marker: Optional[str]) -> list[str]:
    """An imported automation with triggers is stored and shown with its triggers off."""
    problems = []
    if (automation or {}).get("triggersEnabled") is not False:
        problems.append("it is stored armed")
    if marker is None:
        problems.append("its row shows no marker")
    elif not marker.strip().startswith("Triggers off"):
        problems.append(f"its row reads {marker!r}, not 'Triggers off …'")
    return problems


def copies_summary_problems(summary: Optional[str], copies: int) -> list[str]:
    """The import result says how many already existed and came in as "(imported)" copies."""
    if summary is None:
        return ["the import result does not say that copies were made"]
    want = f"{copies} already existed"
    problems = []
    if want not in summary:
        problems.append(f"its summary reads {summary!r}, not {want!r}")
    if "(imported)" not in summary:
        problems.append("its summary does not name the “(imported)” copies")
    return problems


def choice_problems(
    asked: bool, checked: Mapping[str, Optional[str]], saved_before_answer: bool
) -> list[str]:
    """An import of names that exist asks first, saves nothing yet, and chose "Add as copy".

    ``checked`` maps each name to its checked choice (``copy``/``skip``/``replace``).
    """
    if not asked:
        return ["the import did not ask what to do with the automations that exist"]
    problems = []
    if saved_before_answer:
        problems.append("it saved before the question was answered")
    for name, choice in checked.items():
        if choice != "copy":
            problems.append(f"{name!r} starts as {choice!r}, not 'copy'")
    return problems


def replace_note_problems(note: Optional[str], names: Sequence[str]) -> list[str]:
    """Choosing Replace says, before it saves, which automations it overwrites."""
    if note is None:
        return ["choosing Replace does not say what it overwrites"]
    problems = [f"its note does not name {n!r}" for n in names if f"“{n}”" not in note]
    if "overwrites" not in note:
        problems.append(f"its note reads {note!r}, without 'overwrites'")
    return problems


def replaced_problems(
    before: Optional[Mapping[str, Any]],
    after: Optional[Mapping[str, Any]],
    file_entry: Mapping[str, Any],
) -> list[str]:
    """The replaced automation keeps its id and name, holds the file's steps, triggers off."""
    if before is None or after is None:
        return ["the automation to replace is not in the library"]
    problems = []
    if after.get("id") != before.get("id"):
        problems.append(f"its id changed from {before.get('id')!r} to {after.get('id')!r}")
    if after.get("name") != before.get("name"):
        problems.append(f"its name changed to {after.get('name')!r}")
    if _clean(after.get("steps")) != _clean(file_entry.get("steps")):
        problems.append("its steps are not the file's")
    if after.get("triggers") and after.get("triggersEnabled") is not False:
        problems.append("it is stored armed")
    return problems


def skipped_problems(
    before: Optional[Mapping[str, Any]], after: Optional[Mapping[str, Any]], copies: int
) -> list[str]:
    """A skipped automation is left as it was, and no copy of it is added."""
    problems = []
    if before is None or after is None:
        problems.append("the skipped automation is not in the library")
    elif _clean(after) != _clean(before):
        problems.append("the skipped automation changed")
    if copies:
        problems.append(f"{copies} copies of the skipped automation were added")
    return problems


def called_problems(
    caller: Optional[Mapping[str, Any]], callee: Optional[Mapping[str, Any]]
) -> list[str]:
    """The imported caller's Run automation steps run the imported callee."""
    steps = [s for s in (caller or {}).get("steps") or [] if s.get("kind") == "run-automation"]
    if not steps:
        return ["the caller has no Run automation step"]
    want = (callee or {}).get("id")
    return [
        f"a step runs {step.get('automationId')!r}, not the imported {want!r}"
        for step in steps
        if want is None or step.get("automationId") != want
    ]


def palette_problems(row: Optional[str], name: str, terminal: str) -> list[str]:
    """A palette row leads with the name and ends with what Enter does (#6700).

    "Deploy … Run in prod-web": the name first, then "Run in" the terminal; no
    kind word and no step count (#5519).
    """
    if row is None:
        return [f"{name!r} is not found"]
    problems = []
    if not row.startswith(name):
        problems.append(f"the row reads {row!r}")
    if f"Run in {terminal}" not in row:
        problems.append(f"the row does not say it runs in {terminal!r}: {row!r}")
    if re.search(r"\b\d+ steps?\b", row):
        problems.append(f"the row shows a step count: {row!r}")
    for word in ("macro", "workflow"):
        if word in row.replace(name, "").lower():
            problems.append(f"the row says {word!r}")
    return problems
