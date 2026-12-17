"""Hand one product run to UI-expert reviewer agents (#5538).

:func:`prepare_review` turns a finished run directory into ``<run>/review/``::

    review/
      review-brief.md        product context + every surface: screenshot, expected
                             screen, the step's machine grade and evidence
      review-request.json    what the coordinator feeds to reviewer agents: one
                             entry per surface with a self-contained prompt, the
                             screenshot list and where the reviewer writes findings
      contact/<surface>.png  every screenshot of one surface on one sheet
      findings/              reviewers write <surface>.json here (schema:
                             review_schema.FINDING_JSON_SCHEMA)

Screenshots are grouped by *surface* (the second segment of the step id,
``checklist.<surface>.<detail>``, or an explicit ``surface`` in the manifest), so
one reviewer sees one family of screens. After the reviewers ran,
:mod:`.review_merge` validates, dedupes and renders their findings.

A loop round (#5817, :mod:`.review_loop`: the run links ``review/previous-run``)
reviews only its looped surfaces, and each prompt carries the previous round's
grade and findings (the reviewer gives a verdict on each), the grade trend and
the PRs that touched the surface since the previous run, so the coordinator can
pick a reviewer who did not build or fix it.

Plain file I/O, unit-tested in the normal lane (``tests/test_product_run_review.py``,
``tests/test_product_run_review_loop.py``).
"""

from __future__ import annotations

import datetime
import json
from pathlib import Path
from typing import Any, Callable, Optional

from . import review_loop
from .capture_guard import HARNESS_ERROR
from .recorder import _write_atomic, safe_step_id
from .review_images import contact_sheet_file
from .review_schema import (
    FINDING_FIELDS,
    FINDING_JSON_SCHEMA,
    GRADE_MEANING,
    GRADING_ORDER,
    KIND_MEANING,
    SEVERITY_MEANING,
    VERDICT_MEANING,
)

REPO = Path(__file__).resolve().parents[4]

REVIEW_SCHEMA = 1
REQUEST_KIND = "termihub-product-run-ui-review"
MERGE_COMMAND = "python3 scripts/internal/product-run-review.py merge {run_dir}"

PRODUCT_CONTEXT = (
    "termiHub is a cross-platform desktop terminal hub (Tauri 2 + React) for developers and "
    "embedded/ops engineers: local shells, SSH (jump hosts, keys, agents), serial, telnet, a "
    "remote agent, SFTP file browsing, port forwarding, RDP/VNC and monitoring, in a "
    "VS Code-inspired layout (activity bar, sidebar, tabs, split views, status bar). It is "
    "pre-release and held to a safety-critical quality bar: every screen must be unambiguous, "
    "readable in all four themes (Dark, Light, Solarized Dark, Solarized Light) and usable at "
    "the 800x600 minimum window size. Its design system: shared primitives (Button, Input, "
    "Field, Select, Modal, Toggle, Toast), tokens only, sentence-case labels, one primary "
    "action per footer."
)

LOOK_FOR = (
    "Looks: alignment and spacing, truncation and overflow (cut-off or wrapping text, clipped "
    "controls), contrast (WCAG 2.2: 4.5:1 text, 3:1 non-text), emphasis (is the most important "
    "thing the most prominent? one primary action?), density (cramped or wasted space), "
    "consistency with the rest of the app (heights, radii, icon sizes, casing).",
    "Usefulness: elements that do not earn their place (useless, redundant, decorative noise), "
    "wrong emphasis, missing affordances or feedback, confusing or inconsistent wording, and "
    "whether the screen actually serves what the step is about.",
)

INDEPENDENCE = (
    "Independence: you must not have built, fixed or reviewed-to-fix this surface. If you "
    "worked on it (or on one of the PRs listed for it), stop and say so instead of grading."
)

NOT_FINDINGS = (
    "Harness artefacts are not findings: the clearly labelled seeded fake crash report, the "
    "'product-run' / 'question-shell' prompts and the seeded connection names, the test window "
    "being pinned on top, and a step whose screenshot shows its *failure* state (judge the "
    "screen, the grade is already recorded)."
)


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _read_json(path: Path) -> Optional[dict]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def surface_of(shot: dict[str, Any]) -> str:
    """The surface a screenshot belongs to (see the module docstring)."""
    explicit = shot.get("surface")
    if isinstance(explicit, str) and explicit.strip():
        return safe_step_id(explicit.strip())
    parts = [p for p in str(shot.get("step", "")).split(".") if p]
    if len(parts) >= 3:
        return safe_step_id(parts[1])
    return safe_step_id(parts[0]) if parts else "misc"


def surface_title(surface: str, shots: list[dict[str, Any]]) -> str:
    phases = sorted({str(s.get("phase") or "") for s in shots} - {""})
    name = surface.replace("-", " ").replace("_", " ")
    return f"{name[:1].upper()}{name[1:]}" + (f" ({', '.join(phases)})" if phases else "")


def _window(shot: dict[str, Any]) -> str:
    css = shot.get("window_css") or {}
    capture = f"{shot['width']}x{shot['height']} px" if shot.get("width") else "?"
    if css.get("width"):
        return f"{capture} capture, viewport {css.get('width')} x {css.get('height')}"
    return f"{capture} capture"


def _shot_entry(shot: dict[str, Any], step: dict[str, Any], run_dir: Path) -> dict[str, Any]:
    return {
        "file": shot["file"],
        "path": str((run_dir / shot["file"]).resolve()),
        "step": shot.get("step"),
        "phase": shot.get("phase") or step.get("phase"),
        "label": shot.get("label"),
        "title": shot.get("title") or step.get("title"),
        "expect": shot.get("expect") or step.get("expect") or "",
        "status": step.get("status"),
        "reason": step.get("reason"),
        "evidence": list(step.get("evidence") or []),
        "theme": shot.get("theme"),
        "window": _window(shot),
        "source": shot.get("source"),
        "subject": shot.get("expect_testid"),
        "subject_unchecked": bool(shot.get("subject_unchecked")),
    }


def subject_line(shot: dict[str, Any]) -> str:
    """Whether the capture's subject was checked in frame before it was taken (#8059).

    A capture without a declared subject may show a screen that does not
    contain what the step is about; the reviewer reports that instead of grading
    the screen behind it.
    """
    if shot.get("subject"):
        return f"subject `{shot['subject']}` was checked in frame before the capture"
    if shot.get("subject_unchecked"):
        return "subject not declared: check the screen shows what the step is about"
    return "subject: not recorded"


def is_wrong_screen_failure(shot: dict[str, Any], step: dict[str, Any]) -> bool:
    """A failure capture of a step the wrong-screen guard failed (#5857).

    It shows a screen the step is not about, so it is kept for debugging but
    never sent to a reviewer.
    """
    reason = str(step.get("reason") or "")
    return shot.get("label") == "failure" and reason.startswith(HARNESS_ERROR)


def group_shots(run_dir: Path) -> dict[str, list[dict[str, Any]]]:
    """Screenshots of the run, grouped by surface in run order (with their step's grade)."""
    manifest = _read_json(run_dir / "shots" / "manifest.json") or {"shots": []}
    record = _read_json(run_dir / "results.json") or _read_json(run_dir / "status.json") or {}
    steps = {s["id"]: s for s in record.get("steps", []) if isinstance(s, dict) and "id" in s}
    groups: dict[str, list[dict[str, Any]]] = {}
    for shot in manifest.get("shots", []):
        if not isinstance(shot, dict) or not shot.get("file"):
            continue
        if not (run_dir / shot["file"]).is_file():
            continue
        step = steps.get(shot.get("step"), {})
        if is_wrong_screen_failure(shot, step):
            continue
        entry = _shot_entry(shot, step, run_dir)
        groups.setdefault(surface_of(shot), []).append(entry)
    return groups


def _schema_lines() -> list[str]:
    lines = [f"- `{name}`: {desc}" for name, (desc, _allowed) in FINDING_FIELDS.items()]
    lines += [f"- severity {k}: {v}" for k, v in SEVERITY_MEANING.items()]
    lines += [f"- kind `{k}`: {v}" for k, v in KIND_MEANING.items()]
    return lines


def _grade_lines() -> list[str]:
    lines = ["Grade the whole surface 1-5 (`grade`, an integer) with a one-or-two-sentence "
             "`grade_reason`. Usability first, in this order:"]
    lines += [f"{n}. {item}" for n, item in enumerate(GRADING_ORDER, 1)]
    lines += [f"- grade {g}: {m}" for g, m in sorted(GRADE_MEANING.items(), reverse=True)]
    return lines


def _loop_lines(ctx: Optional[dict[str, Any]]) -> list[str]:
    """The previous round's grade + findings and the PRs since then (loop rounds)."""
    if not ctx:
        return []
    trend = " -> ".join("-" if g is None else str(g) for g in ctx.get("trend") or []) or "-"
    lines = [
        f"Loop round: this surface was graded {ctx.get('previous_grade')} in the previous "
        f"round (trend {trend}); the target is {ctx.get('target_grade')}. Judge this round's "
        "screens on their own, then give a verdict on every previous finding in `previous`: "
        '[{"id": "R-001", "verdict": "fixed", "note": "..."}], verdict one of:',
        *[f"- `{v}`: {m}" for v, m in VERDICT_MEANING.items()],
        "Previous findings:",
    ]
    for f in ctx.get("previous_findings") or []:
        fix = f.get("recommendation") or f.get("suggestion") or ""
        lines.append(f"- {f.get('id')} {f.get('severity')} {f.get('kind')}: {f.get('finding')}"
                     f" (recommended: {fix})")
    if not ctx.get("previous_findings"):
        lines.append("- (none)")
    prs = ctx.get("touched_prs") or []
    lines.append("Changes since the previous round that touched this surface (best effort):")
    lines += [f"- {'#' + str(p['pr']) if p.get('pr') else p['commit'][:10]}: {p['subject']}"
              for p in prs] or ["- (none found)"]
    return lines


def _shot_lines(shots: list[dict[str, Any]], *, absolute: bool) -> list[str]:
    lines = []
    for n, s in enumerate(shots, 1):
        label = f" [{s['label']}]" if s.get("label") else ""
        lines.append(f"{n}. `{s['path'] if absolute else s['file']}`{label} - step `{s['step']}`")
        lines.append(f"   - should show: {s['expect'] or s['title'] or '(not stated)'}")
        lines.append(f"   - theme {s['theme'] or '?'}, window {s['window']}, source {s['source']}")
        lines.append(f"   - {subject_line(s)}")
        grade = f"{s['status']}" + (f" ({s['reason']})" if s.get("reason") else "")
        lines.append(f"   - machine grade: {grade}")
        for ev in s["evidence"][:6]:
            lines.append(f"     - {ev}")
    return lines


def reviewer_prompt(
    *,
    surface: str,
    title: str,
    shots: list[dict[str, Any]],
    contact: Optional[str],
    output: str,
    loop: Optional[dict[str, Any]] = None,
) -> str:
    """The self-contained brief one reviewer agent gets for one surface."""
    previous_key = '"previous": [ ... ], ' if loop else ""
    lines = [
        f"You are a senior UI/UX expert reviewing the '{title}' surface of termiHub from "
        "screenshots of an automated product run. Analyse looks AND usefulness, usability "
        "first; the maintainer will not look at the screens, your review replaces that.",
        "",
        INDEPENDENCE,
        "",
        "Product: " + PRODUCT_CONTEXT,
        "",
        "Look for:",
        *[f"- {item}" for item in LOOK_FOR],
        "",
        NOT_FINDINGS,
        "",
        "Screens (open every file with the Read tool; they are PNGs):",
        *(
            [f"- contact sheet of all of them, in this order: `{contact}`"] if contact else []
        ),
        *_shot_lines(shots, absolute=True),
        "",
        "Rules: read-only — do not edit any file except your output, do not file issues, do not "
        "run the app. Report only what you can see on these screenshots; at most 12 findings, "
        "most severe first; merge near-duplicates yourself. An empty list is a valid answer.",
        "",
        *_grade_lines(),
        "",
        *([*_loop_lines(loop), ""] if loop else []),
        f"Write your result as JSON to `{output}`:",
        f'{{"surface": "{surface}", "reviewer": "ui-review-{surface}", "grade": 3, '
        f'"grade_reason": "...", {previous_key}"findings": [ ... ]}}',
        "Each finding has exactly these string fields (all required):",
        *_schema_lines(),
        f"`surface` must be \"{surface}\"; `screenshot` is the run-relative path (`shots/...`) "
        "shown in backticks above minus the run directory.",
        "Finish by replying with the grade and the number of findings per severity.",
    ]
    return "\n".join(lines) + "\n"


def _brief(run: dict[str, Any], surfaces: list[dict[str, Any]], review_dir: Path) -> str:
    counts = ", ".join(f"{n} {k}" for k, n in (run.get("summary") or {}).items() if n)
    lines = [
        f"# UI review brief: product run {run.get('run_id', '?')}",
        "",
        f"Run state {run.get('state', '?')} ({counts or 'no steps'}). "
        f"Generated {run.get('generated_at')}.",
        "",
        "## Product",
        "",
        PRODUCT_CONTEXT,
        "",
        "## Reviewer independence",
        "",
        INDEPENDENCE + " The coordinator picks reviewers who authored none of the PRs listed "
        "per surface below.",
        "",
        "## What to review",
        "",
        *[f"- {item}" for item in LOOK_FOR],
        f"- {NOT_FINDINGS}",
        "",
        "## Grade",
        "",
        *_grade_lines(),
        "",
        "## Findings schema",
        "",
        *_schema_lines(),
        "",
        "## Surfaces",
    ]
    for entry in surfaces:
        lines += [
            "",
            f"### {entry['title']} (`{entry['surface']}`, {len(entry['shots'])} screenshot(s))",
            "",
        ]
        if entry["contact_sheet"]:
            lines += [f"Contact sheet: `{entry['contact_sheet']}`", ""]
        lines += _shot_lines(entry["shots"], absolute=False)
        if entry.get("loop"):
            lines += ["", *_loop_lines(entry["loop"])]
        lines += ["", f"Findings go to `{entry['output']}`."]
    lines += [
        "",
        "## After the review",
        "",
        "`" + MERGE_COMMAND.format(run_dir=review_dir.parent) + "`",
        "",
    ]
    return "\n".join(lines)


def prepare_review(
    run_dir: Path,
    *,
    contact_sheets: bool = True,
    clock: Callable[[], str] = _now,
    repo: Path = REPO,
    git: Optional[Callable[..., Optional[str]]] = None,
) -> dict[str, Any]:
    """Write ``<run>/review/`` (see the module docstring); returns the request.

    A loop round reviews only its looped surfaces; ``repo`` / ``git`` are where
    the PRs that touched a surface are looked up (best effort).
    """
    run_dir = Path(run_dir).resolve()
    record = _read_json(run_dir / "results.json") or _read_json(run_dir / "status.json")
    if record is None:
        raise FileNotFoundError(f"no product run at {run_dir} (no results.json / status.json)")
    review_dir = run_dir / "review"
    (review_dir / "findings").mkdir(parents=True, exist_ok=True)
    loop = review_loop.loop_context(run_dir, repo=repo, **({"git": git} if git else {}))
    groups = group_shots(run_dir)
    skipped_surfaces: list[str] = []
    if loop:
        skipped_surfaces = [s for s in groups if s not in loop["surfaces"]]
        groups = {s: shots for s, shots in groups.items() if s in loop["surfaces"]}
    surfaces = []
    for surface, shots in groups.items():
        title = surface_title(surface, shots)
        surface_loop = (
            {**loop["per_surface"].get(surface, {}), "target_grade": loop["target_grade"]}
            if loop
            else None
        )
        contact, skipped = None, []
        if contact_sheets:
            sheet = review_dir / "contact" / f"{surface}.png"
            skipped = contact_sheet_file([Path(s["path"]) for s in shots], sheet)
            contact = sheet.relative_to(run_dir).as_posix() if sheet.is_file() else None
        output = review_dir / "findings" / f"{surface}.json"
        surfaces.append(
            {
                "id": f"ui-review-{surface}",
                "surface": surface,
                "title": title,
                "themes": sorted({s["theme"] for s in shots if s.get("theme")}),
                "windows": sorted({s["window"] for s in shots}),
                "contact_sheet": contact,
                "contact_sheet_skipped": skipped,
                "output": output.relative_to(run_dir).as_posix(),
                "shots": shots,
                "loop": surface_loop,
                "touched_prs": (surface_loop or {}).get("touched_prs", []),
                "prompt": reviewer_prompt(
                    surface=surface,
                    title=title,
                    shots=shots,
                    contact=str(run_dir / contact) if contact else None,
                    output=str(output),
                    loop=surface_loop,
                ),
            }
        )
    generated = clock()
    request = {
        "schema": REVIEW_SCHEMA,
        "kind": REQUEST_KIND,
        "run_id": record.get("run_id"),
        "run_dir": str(run_dir),
        "run_state": record.get("state"),
        "summary": record.get("summary") or {},
        "generated_at": generated,
        "product_context": PRODUCT_CONTEXT,
        "how_to": {
            "spawn": "one read-only reviewer agent per entry of `reviewers`, prompt = its "
            "`prompt`; each writes its `output` file (run-relative). The reviewer must be "
            "independent: not the agent that built or fixed the surface (see `touched_prs`)",
            "merge": MERGE_COMMAND.format(run_dir=run_dir),
        },
        "finding_schema": FINDING_JSON_SCHEMA,
        "independence": INDEPENDENCE,
        "loop": (
            {k: v for k, v in loop.items() if k != "per_surface"}
            | {"not_reviewed": skipped_surfaces}
            if loop
            else None
        ),
        "reviewers": surfaces,
    }
    _write_atomic(review_dir / "review-request.json", json.dumps(request, indent=2) + "\n")
    brief = _brief({**record, "generated_at": generated}, surfaces, review_dir)
    _write_atomic(review_dir / "review-brief.md", brief)
    return request
