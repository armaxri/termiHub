#!/usr/bin/env python3
"""Generate a test-inventory + coverage-gap report for the Python harness (#1950).

The `data-testid` catalog (``scripts/internal/build-testid-catalog.py``) answers *"does
this selector exist?"* — a **selector** index. It does not answer the question a
reviewer or release manager actually asks: *"what do we verify for feature X
(automated **and** manual), and which features have* **zero** *coverage?"* Tests
are discoverable only by the ``test_<feature>.py`` filename convention plus
``pytest --collect-only``; the markers are just ``integration`` / ``manual``.
There is no single **test -> feature** inventory. This script builds one.

It **statically introspects** the harness test modules with the stdlib ``ast``
module — the same stdlib-only approach as ``build-testid-catalog.py`` — rather
than importing them or running ``pytest --collect-only``. That is deliberate: the
report then generates on any machine, with no harness ``.venv``, no installed
dependencies, and no app build (``pytest --collect-only`` needs all three because
it imports every test module). The trade-off is that parametrized cases are
counted once, at the base test function.

For each collected test it records:

* **test id** — the pytest node id relative to ``tests/system``
  (``tests/test_ssh.py::TestSsh::test_connect``).
* **feature** (category) — an explicit ``@pytest.mark.category("ssh")`` marker
  when present (on the item, its class, or the module ``pytestmark``), else the
  ``test_<feature>.py`` filename stem with the ``test_`` prefix stripped.
* **lane** — ``manual`` (operator-guided), ``integration`` (launches the real
  built app/agent — **excluded from the per-PR gate**, which runs ``pytest -m
  "not integration"``), or ``automated`` (the fast machinery suite that runs on
  every PR). Conflating integration with automated is what let this report lie
  with "0 coverage gaps 🎉" while the SSH/SFTP/tunnel core went unexercised on
  the merge gate (#2050).
* **platforms** — ``linux`` / ``macos`` / ``windows``. The harness runs on all
  three by default; a recognized ``skipif`` marker (e.g. ``skip_on_non_windows``,
  ``sys.platform == 'darwin'``) narrows the set. Best-effort and documented as
  such: an unrecognized ``skipif`` leaves the default untouched.

It then emits a Markdown **and** JSON report grouped by feature, and a
**"features with no coverage"** section: entries in the curated ``FEATURE_AREAS``
map that have no automated **and** no manual test. That curated list is the
source of truth for *"what features do we track"* — a feature only shows up as a
gap once it is listed there, so maintainers add an entry when they add a feature
(mirroring how the testid catalog is only as complete as its scan). Categories
that match no known feature are surfaced too, so the map cannot silently drift.

Usage::

    python scripts/internal/build-test-inventory.py             # (re)write .md + .json
    python scripts/internal/build-test-inventory.py --stdout     # print markdown, no write
    python scripts/internal/build-test-inventory.py --json       # print json, no write
    python scripts/internal/build-test-inventory.py --check-baseline   # ratchet gate
    python scripts/internal/build-test-inventory.py --update-baseline  # shrink-only update

**Ratchet (#3755).** ``tests/system/test-inventory-baseline.json`` is a
committed list of today's gaps: the feature areas the per-PR merge gate does not
exercise (``per_pr_gaps``) and the areas with no test at all
(``coverage_gaps``). Two more lists make the ratchet see features the curated
map does not know yet (#7325): the test categories that belong to no feature
area (``unmapped_categories``: a test file for a new feature must be mapped,
which adds its area), and the change fragments that add a feature without
naming its system test (``untested_feature_fragments``, see
:func:`fragment_problem` and ``docs/changes/README.md``). ``--check-baseline`` fails (exit 1) when either list gains
an area that the baseline does not already name, so a new zero-coverage area
cannot land silently. ``--update-baseline`` only ever *removes* areas that are
now covered; it never adds one. Accepting a new gap on purpose means editing the
baseline by hand in the same PR, where a reviewer sees it.

The reports live at ``tests/system/test-inventory.{md,json}`` and are **local,
regenerated artifacts** — git-ignored, not committed, for the same reason as the
testid catalog (#1528): a single committed file goes stale on every branch the
moment any test changes on ``develop``. CI regenerates them in a non-blocking
step and the grouping/gap logic is verified in
``tests/system/tests/test_test_inventory.py``.

Requires: Python 3.9+ (standard library only).
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(
    subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], text=True
    ).strip()
)
SYSTEM_DIR = REPO_ROOT / "tests" / "system"
TESTS_DIR = SYSTEM_DIR / "tests"
MD_PATH = SYSTEM_DIR / "test-inventory.md"
JSON_PATH = SYSTEM_DIR / "test-inventory.json"
# Committed ratchet baseline (#3755): the gap lists CI may not grow past.
BASELINE_PATH = SYSTEM_DIR / "test-inventory-baseline.json"
# Change fragments (``docs/changes/README.md``): a fragment with an
# ``### Added`` section announces a feature (#7325).
CHANGES_DIR = REPO_ROOT / "docs" / "changes"
# The gap lists the ratchet grades, each keyed as in :func:`build_report`.
RATCHET_KEYS = (
    "per_pr_gaps",
    "coverage_gaps",
    "unmapped_categories",
    "untested_feature_fragments",
)

ALL_PLATFORMS = ("linux", "macos", "windows")

# The CI lanes a test can fall into, and the one that actually gates a merge.
# ``automated`` is the only lane the per-PR system-test job runs (it invokes
# ``pytest -m "not integration"``, and ``manual`` is skipped without --manual);
# ``integration`` runs only in the nightly/manual system-test lanes. See #2050.
LANES = ("automated", "integration", "manual")
PER_PR_LANE = "automated"

# Curated map of feature area -> category substrings that count as covering it.
# This is the source of truth for "what features do we track": a feature only
# appears in the coverage-gap section once it is listed here, so a maintainer
# adding a genuinely new feature adds a row (mirroring the app's subsystems in
# .claude/CLAUDE.md and the harness `*Ui` mixins). A category "covers" a feature
# when the category name contains any of the feature's substrings.
FEATURE_AREAS: "dict[str, tuple[str, ...]]" = {
    # release_smoke_appimage (#7348): a local shell started from the shipped
    # AppImage gets the host's environment, not the image's (#7305).
    # default_shell (#7919): Settings ▸ Default shell ▸ Other shell… opens
    # that program in New terminal.
    "local shell": (
        "local_shell",
        "shell_commands",
        "enter_submits",
        "release_smoke_appimage",
        "default_shell",
    ),
    "ssh": ("ssh", "hostkey", "host_key", "known_hosts"),
    "serial": ("serial",),
    "telnet": ("telnet",),
    "sftp": ("sftp",),
    "file browser": ("file_browser", "files_ui", "external_files", "product_run_file"),
    # services_order_folders (#9310): the Services list's order and folders of
    # SSH tunnels and file servers (#9278).
    "tunnels": ("tunnel", "services_order"),
    "monitoring": ("monitoring",),
    "credential store": ("credential",),
    "embedded servers": ("embedded_services", "transfer", "ftp_insecure", "services_order"),
    # monitor_folders (#9954): the Monitors list's folders, multi-select and
    # bulk actions in the Network tools sidebar (#9935).
    "network tools": ("network_tools", "monitor_folders"),
    "workspace / automation": ("workflow", "workspace", "automation", "schedule"),
    "remote agent": ("agent", "product_run_raspberry_pi"),
    "connection editor": (
        "connection_editor",
        "connection_crud",
        "connection_forms",
    ),
    "tabs": ("tab_management", "tab_horizontal"),
    "split views": ("split_views",),
    "settings": ("settings",),
    "clipboard": ("clipboard",),
    "editor": ("editor",),
    "export / import": ("export_import", "export_pick", "import_migration_preferences"),
    "themes / rendering": (
        "theme",
        "display",
        "visual_rendering",
        "native_capture",
        "native_paint",
        "solarized",
        "accent_text",
        "tint",
        "paint_grade",
        "webgl",
        "renderer",
    ),
    "password prompt": ("password_prompt",),
    "config recovery": ("config_recovery",),
    "terminal": ("terminal",),
    # list_multi_select (#9699): range, toggle, count line, bulk move and bulk
    # delete with one Undo in Automations, Workspaces and Services (#9685, #9698).
    "sidebar": ("sidebar", "list_multi_select"),
    "shells (windows/wsl/git bash)": ("windows_shells", "wsl", "git_bash"),
    # product_run_finder_drop (#5093): a real Finder drag onto a split pane on
    # the Retina display (and its pure helpers).
    "input routing": ("input_routing", "os_input_pointer", "os_file_drop", "finder_drop"),
    "native dialogs": ("native_dialogs",),
    "external app": ("external_app",),
    # Areas added to the map in #7325: each
    # shipped with tests, but a feature in one of them could lose all of them
    # without the ratchet noticing.
    "remote desktop": ("rdp", "vnc", "remote_desktop", "product_run_desktop"),
    "updates": ("update_check", "update_rehearsal", "update_states", "updater"),
    "plugins": ("plugin",),
    "favorites": ("favorites",),
    "bulk edit": ("bulk_edit",),
    "transfer view": ("transfer_view", "transfer_pane"),
    "window restore": (
        "restart_restore",
        "session_restore",
        "restore_scroll",
        "restore_undo",
        "restore_storage",
        "history_restart",
        "window_layout",
        # The dragged sidebar / section / Transfers sizes after a restart (#10163).
        "layout_sizes",
    ),
    "multi-window": ("multi_window", "tearoff"),
    "backup / restore": ("backup",),
    "portable mode": ("portable",),
    "crash reports": ("crash",),
    # docker_initial_command (#9521): a Docker session's initial command and
    # shell hook (command marks) against real containers (#9504).
    "shell integration": (
        "shell_integration",
        "command_marks",
        "psreadline",
        "docker_initial_command",
    ),
    "notifications": ("toast",),
}

# Categories that are harness self-tests / plumbing, not app feature areas.
# Excluded from the "unmapped categories" drift guard so that list surfaces only
# genuine feature categories missing a FEATURE_AREAS mapping.
MACHINERY_CATEGORIES = frozenset(
    {
        "app_lifecycle",
        "artifacts",
        "cross_platform",
        "dev_local",
        "fixtures",
        "guided_helpers",
        "manual_mode",
        "mixins",
        "orchestrator",
        "performance",
        "protocol",
        "roundtrip",
        "runner_script",
        "screenshot",
        "test_inventory",
        "test_script",
        "testid_catalog",
        "ui_helpers",
        "ui_state",
        # Harness fixtures, stand-ins and guards graded without the app.
        "app_leaks",
        "blackhole",
        "boot_phases",
        "bridge_protocol_contract",
        "build_agents_artifact_guard",
        "build_system_test_agent",
        "colors",
        "container_images",
        "coverage_collection",
        "deadlines",
        "december_ui_helpers",
        "dns_stub",
        "egress",
        "executable_stub",
        "external_shims",
        "glyph_geometry",
        "hang_guard",
        "harness_attribute_reads",
        "harness_binding",
        "harness_mixin_calls",
        "https_probe",
        "js_errors",
        "leaked_menu_sweep",
        "local_http",
        "manual_corpus",
        "native_dnd_helpers",
        "os_appearance",
        "os_store",
        "output_stream",
        "pixel_grades",
        "process_sampler",
        "product_run",
        "product_run_capture_guard",
        "product_run_capture_subjects",
        "product_run_ci_summary",
        "product_run_machinery",
        "product_run_phase3_machinery",
        "product_run_raspberry_pi_helpers",
        "product_run_review",
        "product_run_review_loop",
        "product_run_session",
        "product_run_settle",
        "profile_defaults",
        "projection",
        "quit_click_and_late_close",
        "real_host_helpers",
        "relaunch",
        "rerun_budget",
        "rerun_dead_driver",
        "rerun_finalizers",
        "rerun_hung_webview",
        "rerun_isolation",
        "server_sockets",
        "shell_artifacts",
        "shell_fs",
        "skip_guard",
        # test_smoke_selection.py bounds the post-merge smoke subset (#7310).
        "smoke_selection",
        "store_versions",
        # test_stress_repeat.py: the stress-repeat driver and its loads (#6361).
        "stress_repeat",
        "system_timing_script",
        "testid_drift",
        "throttle_proxy",
        "tool_preflight",
        "wait_reports",
        "window_capture",
        "xdnd_helpers",
    }
)

# Test files that are harness plumbing / stand-ins, not feature suites. They
# contain no `test_<feature>` behavior to inventory.
_SKIP_FILES = {"fake_app.py", "conftest.py"}


# ---------------------------------------------------------------------------
# AST helpers — resolve pytest marks without importing the modules
# ---------------------------------------------------------------------------


def _attr_chain(node: ast.AST) -> "list[str]":
    """Return the dotted-name parts of an attribute/name chain, outer-last.

    ``pytest.mark.skipif`` -> ``["pytest", "mark", "skipif"]``; a bare
    ``ast.Name`` -> ``[name]``; anything else -> ``[]``.
    """
    parts: "list[str]" = []
    cur = node
    while isinstance(cur, ast.Attribute):
        parts.append(cur.attr)
        cur = cur.value
    if isinstance(cur, ast.Name):
        parts.append(cur.id)
    else:
        return []
    parts.reverse()
    return parts


def _literal(node: ast.AST):
    """Best-effort literal value of ``node``; ``None`` if not a constant."""
    try:
        return ast.literal_eval(node)
    except (ValueError, TypeError, SyntaxError):
        return None


class Mark:
    """A resolved pytest mark: its ``name`` plus decision-relevant fields."""

    __slots__ = ("name", "category", "skip_text")

    def __init__(self, name: str, category: "str | None", skip_text: str):
        self.name = name
        self.category = category  # arg of @pytest.mark.category("x"), if any
        self.skip_text = skip_text  # condition+reason source of a skipif, else ""


def parse_mark(node: ast.AST, symbols: "dict[str, Mark]") -> "Mark | None":
    """Resolve a decorator/pytestmark element into a :class:`Mark`.

    Handles ``pytest.mark.<name>`` (attribute or call), ``pytest.mark.category``
    with its string arg, ``pytest.mark.skipif`` with its condition/reason text,
    and a bare ``ast.Name`` referencing a module-level mark (``skip_on_non_windows
    = pytest.mark.skipif(...)``) via ``symbols``.
    """
    # A bare name: look it up in the module symbol table.
    if isinstance(node, ast.Name):
        return symbols.get(node.id)

    call_args: "list[ast.AST]" = []
    call_keywords: "list[ast.keyword]" = []
    func = node
    if isinstance(node, ast.Call):
        func = node.func
        call_args = list(node.args)
        call_keywords = list(node.keywords)

    parts = _attr_chain(func)
    # Expect the chain to end in `pytest.mark.<name>` (be lenient about aliases:
    # accept any `*.mark.<name>` shape).
    if len(parts) < 2 or "mark" not in parts:
        return None
    name = parts[-1]

    category = None
    if name == "category" and call_args:
        category = _literal(call_args[0])
        if category is not None:
            category = str(category)

    skip_text = ""
    if name == "skipif":
        chunks: "list[str]" = []
        if call_args:
            chunks.append(_unparse(call_args[0]))
        for kw in call_keywords:
            if kw.arg == "reason":
                chunks.append(_unparse(kw.value))
        skip_text = " ".join(chunks)

    return Mark(name, category, skip_text)


def _unparse(node: ast.AST) -> str:
    try:
        return ast.unparse(node)
    except Exception:  # pragma: no cover - unparse is available on 3.9+
        return ""


def _marks_from(nodes, symbols: "dict[str, Mark]") -> "list[Mark]":
    out: "list[Mark]" = []
    for n in nodes or []:
        mark = parse_mark(n, symbols)
        if mark is not None:
            out.append(mark)
    return out


def _pytestmark_value(node: ast.AST) -> "list[ast.AST]":
    """The mark expressions from a ``pytestmark = ...`` assignment value."""
    if isinstance(node, (ast.List, ast.Tuple)):
        return list(node.elts)
    return [node]


def _build_symbols(tree: ast.Module) -> "dict[str, Mark]":
    """Module-level ``NAME = pytest.mark.<...>`` assignments, resolvable by name.

    Lets a decorator like ``@skip_on_non_windows`` be understood as the skipif
    mark it aliases.
    """
    symbols: "dict[str, Mark]" = {}
    for stmt in tree.body:
        if not isinstance(stmt, ast.Assign):
            continue
        mark = parse_mark(stmt.value, symbols)
        if mark is None:
            continue
        for target in stmt.targets:
            if isinstance(target, ast.Name):
                symbols[target.id] = mark
    return symbols


# ---------------------------------------------------------------------------
# Classification of a single test into lane / platforms / category
# ---------------------------------------------------------------------------


def _restriction_for(mark: Mark) -> "set[str] | None":
    """Platforms a ``skipif`` mark leaves the test running on (``None`` = unknown).

    Best-effort recognition of the concrete platform gates used in the harness,
    handling both polarities:

    * "skip unless <platform>" — ``not _IS_WINDOWS``, ``sys.platform != 'win32'``,
      a ``…-only`` reason — restricts the test **to** that platform.
    * "skip on <platform>" — ``sys.platform == 'darwin'`` — **drops** that
      platform.

    An unrecognized condition returns ``None`` so the default (all platforms) is
    kept rather than guessed wrong.
    """
    if mark.name != "skipif":
        return None
    text = mark.skip_text.lower()

    # 1) An "<platform>-only" reason is the strongest, least ambiguous signal.
    for platform, tokens in (
        ("windows", ("windows-only", "windows only")),
        ("linux", ("linux-only", "linux only")),
        ("macos", ("macos-only", "macos only", "mac-only", "mac only", "darwin only")),
    ):
        if any(tok in text for tok in tokens):
            return {platform}

    # 2) "skip unless <platform>" conditions -> restrict to that platform.
    if (
        "non_windows" in text
        or "non-windows" in text
        or "not _is_windows" in text
        or "not is_windows" in text
        or "!= 'win32'" in text
        or '!= "win32"' in text
    ):
        return {"windows"}
    if (
        "not _is_macos" in text
        or "not is_macos" in text
        or "not _is_mac" in text
        or "!= 'darwin'" in text
        or '!= "darwin"' in text
    ):
        return {"macos"}
    if (
        "not _is_linux" in text
        or "not is_linux" in text
        or "!= 'linux'" in text
        or '!= "linux"' in text
    ):
        return {"linux"}
    # WSL / Git Bash gates only ever apply to Windows-only shell suites.
    if "wsl" in text or "git_bash" in text or "git bash" in text:
        return {"windows"}

    # 3) "skip ON <platform>" equality conditions -> drop that platform.
    dropped: "set[str]" = set()
    if "== 'darwin'" in text or '== "darwin"' in text or "'darwin'" in text:
        dropped.add("macos")
    if "== 'win32'" in text or '== "win32"' in text:
        dropped.add("windows")
    if "== 'linux'" in text or '== "linux"' in text:
        dropped.add("linux")
    if dropped:
        return set(ALL_PLATFORMS) - dropped
    return None


def lane_for(marks: "list[Mark]") -> str:
    """The CI lane a test runs in: ``manual`` / ``integration`` / ``automated``.

    The three lanes gate very differently, and conflating them is what let this
    report lie (#2050):

    * ``manual`` — an operator-guided test (``@pytest.mark.manual``); skipped
      unless ``--manual`` + a TTY. Never runs in CI. The hand-triggered product
      run (``@pytest.mark.product_run``, #5518) and the dispatched in-app update
      rehearsal (``@pytest.mark.update_rehearsal``, #6275) count here too.
    * ``integration`` — launches the real built app/agent
      (``@pytest.mark.integration``). **Excluded from the per-PR gate**, which
      runs ``pytest -m "not integration"``; it runs only in the dedicated
      nightly/manual system-test lanes. Green per-PR CI proves nothing about it.
    * ``automated`` — everything else: the fast machinery suite that actually
      runs on **every PR** and is therefore the real merge-gate safety net.

    Precedence ``manual`` > ``integration`` > ``automated`` mirrors how pytest
    selects: a manual test is gated manual even when also integration-marked.
    """
    names = {m.name for m in marks}
    # The on-demand product run (#5518) is hand-triggered like a guided-manual
    # test and never runs in a CI lane (deselected without --product-run).
    if names & {"manual", "product_run", "update_rehearsal"}:
        return "manual"
    if "integration" in names:
        return "integration"
    return "automated"


def platforms_for(marks: "list[Mark]") -> "list[str]":
    """Platform set for a test, narrowed by recognized ``skipif`` marks."""
    platforms = set(ALL_PLATFORMS)
    for mark in marks:
        restriction = _restriction_for(mark)
        if restriction is not None:
            platforms &= restriction
    return [p for p in ALL_PLATFORMS if p in platforms]


def category_for(marks: "list[Mark]", filename: str) -> str:
    """Explicit ``category`` mark, else the ``test_<feature>.py`` filename stem."""
    for mark in marks:
        if mark.name == "category" and mark.category:
            return mark.category
    stem = Path(filename).stem
    if stem.startswith("test_"):
        stem = stem[len("test_") :]
    return stem


# ---------------------------------------------------------------------------
# Collection
# ---------------------------------------------------------------------------


def _iter_test_functions(tree: ast.Module):
    """Yield ``(node_id_suffix, decorator_nodes, class_decorator_nodes)`` items.

    Follows pytest's default collection: module-level ``def test_*`` functions and
    ``def test_*`` methods inside ``class Test*``.
    """
    for stmt in tree.body:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if stmt.name.startswith("test"):
                yield (stmt.name, stmt.decorator_list, [])
        elif isinstance(stmt, ast.ClassDef) and stmt.name.startswith("Test"):
            for sub in stmt.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    if sub.name.startswith("test"):
                        node_id = f"{stmt.name}::{sub.name}"
                        yield (node_id, sub.decorator_list, stmt.decorator_list)


def collect_file(path: Path) -> "list[dict]":
    """Collect the test records from one test module.

    Each record is ``{"id", "feature", "lane", "platforms", "file"}``. Module-,
    class-, and function-level marks all apply to a method (as pytest merges
    them), so they are combined before classification.
    """
    try:
        text = path.read_text(encoding="utf-8")
        tree = ast.parse(text, filename=str(path))
    except (OSError, UnicodeDecodeError, SyntaxError):
        return []

    symbols = _build_symbols(tree)

    module_marks: "list[Mark]" = []
    for stmt in tree.body:
        if isinstance(stmt, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == "pytestmark" for t in stmt.targets
        ):
            module_marks = _marks_from(_pytestmark_value(stmt.value), symbols)

    rel = path.relative_to(SYSTEM_DIR).as_posix()
    records: "list[dict]" = []
    for node_suffix, deco, class_deco in _iter_test_functions(tree):
        marks = (
            module_marks
            + _marks_from(class_deco, symbols)
            + _marks_from(deco, symbols)
        )
        records.append(
            {
                "id": f"{rel}::{node_suffix}",
                "feature": category_for(marks, path.name),
                "lane": lane_for(marks),
                "platforms": platforms_for(marks),
                "file": rel,
            }
        )
    return records


def collect(tests_dir: Path = TESTS_DIR) -> "list[dict]":
    """Collect every harness test record, sorted by node id."""
    records: "list[dict]" = []
    for path in sorted(tests_dir.glob("test_*.py")):
        if path.name in _SKIP_FILES:
            continue
        records.extend(collect_file(path))
    records.sort(key=lambda r: r["id"])
    return records


# ---------------------------------------------------------------------------
# Grouping + gap logic (unit-tested in test_test_inventory.py)
# ---------------------------------------------------------------------------


def group_by_feature(records: "list[dict]") -> "dict[str, dict]":
    """Group records by feature into per-feature automated/manual buckets.

    Returns ``feature -> {"automated": int, "manual": int, "platforms": set,
    "tests": [record, ...]}``.
    """
    groups: "dict[str, dict]" = {}
    for rec in records:
        group = groups.setdefault(
            rec["feature"],
            {
                "automated": 0,
                "integration": 0,
                "manual": 0,
                "platforms": set(),
                "tests": [],
            },
        )
        group[rec["lane"]] += 1
        group["platforms"].update(rec["platforms"])
        group["tests"].append(rec)
    return groups


def coverage(records: "list[dict]", feature_areas=FEATURE_AREAS) -> "dict[str, dict]":
    """Automated/manual test counts per curated feature area.

    A category covers an area when the category name contains one of the area's
    substrings. Returns ``area -> {"automated": int, "manual": int,
    "categories": [str, ...]}``.
    """
    result = {
        area: {"automated": 0, "integration": 0, "manual": 0, "categories": set()}
        for area in feature_areas
    }
    for rec in records:
        feature = rec["feature"]
        for area, needles in feature_areas.items():
            if any(needle in feature for needle in needles):
                result[area][rec["lane"]] += 1
                result[area]["categories"].add(feature)
    return result


def coverage_gaps(records: "list[dict]", feature_areas=FEATURE_AREAS) -> "list[str]":
    """Curated feature areas with **no test at all**, in any lane.

    The strongest gap: not automated, not integration, not manual — the feature
    is entirely untracked. (An area covered only by nightly ``integration`` or
    operator ``manual`` tests is *not* a total gap here — see
    :func:`per_pr_gaps` for the merge-gate view, which is the one #2050 is about.)
    """
    cov = coverage(records, feature_areas)
    return [
        area
        for area in feature_areas
        if cov[area]["automated"] == 0
        and cov[area]["integration"] == 0
        and cov[area]["manual"] == 0
    ]


def per_pr_gaps(records: "list[dict]", feature_areas=FEATURE_AREAS) -> "list[str]":
    """Feature areas the **per-PR merge gate** never exercises (#2050).

    The per-PR system-test lane runs ``pytest -m "not integration"``, so only the
    ``automated`` lane (:data:`PER_PR_LANE`) gates a merge. An area covered
    *only* by ``integration`` (nightly) and/or ``manual`` (operator) tests
    therefore has **zero** merge-gate coverage: a regression in it can merge with
    green CI. That is the dangerous gap the old "0 coverage gaps 🎉" headline hid
    by counting integration tests as coverage.
    """
    cov = coverage(records, feature_areas)
    return [area for area in feature_areas if cov[area][PER_PR_LANE] == 0]


def unmapped_categories(records: "list[dict]", feature_areas=FEATURE_AREAS) -> "list[str]":
    """Feature categories that match no curated feature area (map drift guard).

    Harness self-test / plumbing categories (``MACHINERY_CATEGORIES``) are
    excluded, so the result surfaces only genuine feature categories that lack a
    ``FEATURE_AREAS`` mapping.
    """
    unmapped: "set[str]" = set()
    for rec in records:
        feature = rec["feature"]
        if feature in MACHINERY_CATEGORIES:
            continue
        if not any(
            needle in feature
            for needles in feature_areas.values()
            for needle in needles
        ):
            unmapped.add(feature)
    return sorted(unmapped)


# ---------------------------------------------------------------------------
# Change fragments: a new feature names its system test (#7325)
# ---------------------------------------------------------------------------

_ADDED_HEADING = re.compile(r"^###\s+Added\s*$", re.MULTILINE)
_SYSTEM_TEST = re.compile(r"<!--\s*system-test:\s*(.*?)\s*-->", re.DOTALL)
_SYSTEM_TEST_GAP = re.compile(r"<!--\s*system-test-gap:\s*(.*?)\s*-->", re.DOTALL)
_ISSUE_REF = re.compile(r"#\d+")


def fragment_problem(text: str, repo_root: Path = REPO_ROOT) -> "str | None":
    """Why a change fragment's feature is not tied to a system test, or ``None``.

    Only a fragment with an ``### Added`` section announces a feature. It must
    carry one of two markers (HTML comments, so they never reach the
    changelog):

    * ``<!-- system-test: tests/system/tests/test_x.py -->``: the suite(s) that
      drive the feature in the real app, comma-separated. Each file must exist
      (a ``::Class::test`` suffix is allowed and ignored).
    * ``<!-- system-test-gap: #1234 why no real-app test exists -->``: an
      accepted gap, with the issue that tracks it and a reason.
    """
    if not _ADDED_HEADING.search(text):
        return None
    named = _SYSTEM_TEST.search(text)
    gap = _SYSTEM_TEST_GAP.search(text)
    if named:
        paths = [p.strip().split("::", 1)[0] for p in named.group(1).split(",") if p.strip()]
        if not paths:
            return "its system-test marker names no file"
        outside = [p for p in paths if not p.startswith("tests/system/tests/")]
        if outside:
            return (
                "its system-test marker names a file outside tests/system/tests: "
                + ", ".join(outside)
            )
        missing = [p for p in paths if not (repo_root / p).is_file()]
        if missing:
            return (
                "its system-test marker names a file that does not exist: "
                + ", ".join(missing)
            )
        return None
    if gap:
        reason = gap.group(1)
        if not _ISSUE_REF.search(reason):
            return "its system-test-gap marker names no issue (#N)"
        if len(_ISSUE_REF.sub("", reason).split()) < 3:
            return "its system-test-gap marker gives no reason"
        return None
    return "it adds a feature (### Added) but names no system test and no accepted gap"


def untested_feature_fragments(
    changes_dir: Path = CHANGES_DIR, repo_root: Path = REPO_ROOT
) -> "list[str]":
    """The change fragments that add a feature without naming its system test.

    Repo-relative posix paths, sorted. ``README.md`` is the directory's own
    documentation, not a fragment.
    """
    found: "list[str]" = []
    if not changes_dir.is_dir():
        return found
    for path in sorted(changes_dir.rglob("*.md")):
        if path.parent == changes_dir and path.name == "README.md":
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if fragment_problem(text, repo_root) is not None:
            try:
                found.append(path.relative_to(repo_root).as_posix())
            except ValueError:
                found.append(path.as_posix())
    return found


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------


def _fmt_platforms(platforms) -> str:
    ordered = [p for p in ALL_PLATFORMS if p in set(platforms)]
    if len(ordered) == len(ALL_PLATFORMS):
        return "all"
    return ", ".join(ordered) if ordered else "none"


def build_report(records: "list[dict]", changes_dir: Path = CHANGES_DIR) -> dict:
    """Assemble the JSON-serializable report structure."""
    groups = group_by_feature(records)
    cov = coverage(records)
    features = []
    for feature in sorted(groups):
        group = groups[feature]
        features.append(
            {
                "feature": feature,
                "automated": group["automated"],
                "integration": group["integration"],
                "manual": group["manual"],
                "platforms": _fmt_platforms(group["platforms"]),
                "tests": group["tests"],
            }
        )
    return {
        "total_tests": len(records),
        "total_features": len(groups),
        "features": features,
        "per_pr_gaps": per_pr_gaps(records),
        "coverage_gaps": coverage_gaps(records),
        "unmapped_categories": unmapped_categories(records),
        "untested_feature_fragments": untested_feature_fragments(changes_dir),
        "feature_areas": {
            area: {
                "automated": cov[area]["automated"],
                "integration": cov[area]["integration"],
                "manual": cov[area]["manual"],
                "categories": sorted(cov[area]["categories"]),
            }
            for area in sorted(FEATURE_AREAS)
        },
    }


def render_markdown(records: "list[dict]") -> str:
    report = build_report(records)
    lane_totals = {lane: 0 for lane in LANES}
    for feature in report["features"]:
        for lane in LANES:
            lane_totals[lane] += feature[lane]
    lines = [
        "# Test inventory & coverage-gap report",
        "",
        "<!-- GENERATED by scripts/internal/build-test-inventory.py — DO NOT EDIT BY HAND. -->",
        "",
        "Every collected system-harness test mapped to its **feature**, **lane** "
        "(automated / integration / manual), and **platforms** — plus the feature "
        "areas the **per-PR merge gate does not exercise** (#1950, #2050).",
        "",
        "- **Regenerate:** `python scripts/internal/build-test-inventory.py`",
        "- **Not committed:** a local, git-ignored artifact; CI regenerates it "
        "(non-blocking) instead of diffing a file that goes stale per-branch (#1528).",
        "",
        f"- **Tests:** {report['total_tests']}  ·  "
        f"**Features:** {report['total_features']}",
        f"- **Lanes:** {lane_totals['automated']} automated (run on every PR)  ·  "
        f"{lane_totals['integration']} integration (nightly/manual only — **not** "
        f"on the per-PR gate)  ·  {lane_totals['manual']} manual",
        f"- **Merge-gate gaps:** {len(report['per_pr_gaps'])} feature area(s) with "
        f"no per-PR automated test  ·  **Untested areas:** "
        f"{len(report['coverage_gaps'])}",
        "",
        "## Feature areas the per-PR merge gate does not exercise",
        "",
    ]
    if report["per_pr_gaps"]:
        lines += [
            "These curated feature areas have **no `automated` test on the per-PR "
            'gate** (which runs `pytest -m "not integration"`). They are covered '
            "only by `integration` (nightly) and/or `manual` (operator) tests, so "
            "a regression in them can merge with green CI. This is the risk the "
            'old "0 coverage gaps" headline hid by counting integration tests as '
            "coverage (#2050).",
            "",
        ]
        for area in report["per_pr_gaps"]:
            fa = report["feature_areas"][area]
            lines.append(
                f"- **{area}** — {fa['integration']} integration, "
                f"{fa['manual']} manual, **0 per-PR automated**"
            )
    else:
        lines.append(
            "None — every curated feature area has at least one automated test on "
            "the per-PR gate. 🎉"
        )
    lines.append("")

    lines += ["## Feature areas with no test at all", ""]
    if report["coverage_gaps"]:
        lines += [
            "Curated feature areas (`FEATURE_AREAS` in the generator) with **no "
            "test in any lane** (automated, integration, or manual):",
            "",
        ]
        lines += [f"- **{area}**" for area in report["coverage_gaps"]]
    else:
        lines.append(
            "None — every curated feature area has at least one test in some lane."
        )
    lines.append("")

    if report["unmapped_categories"]:
        lines += [
            "## Categories not mapped to a feature area",
            "",
            "These test categories match no `FEATURE_AREAS` entry — add a mapping "
            "so their feature is tracked for coverage:",
            "",
        ]
        lines += [f"- `{cat}`" for cat in report["unmapped_categories"]]
        lines.append("")

    lines += [
        "## Inventory by feature",
        "",
        "| test id | feature | lane | platforms |",
        "| --- | --- | --- | --- |",
    ]
    for feature in report["features"]:
        for test in feature["tests"]:
            lines.append(
                f"| `{test['id']}` | {feature['feature']} | {test['lane']} | "
                f"{_fmt_platforms(test['platforms'])} |"
            )
    lines.append("")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Ratchet against the committed baseline (#3755)
# ---------------------------------------------------------------------------


def load_baseline(path: Path = BASELINE_PATH) -> dict:
    """Read the committed gap baseline; each ratchet key maps to a list of areas."""
    data = json.loads(path.read_text(encoding="utf-8"))
    for key in RATCHET_KEYS:
        if not isinstance(data.get(key), list):
            raise ValueError(f"{path.name}: '{key}' must be a list of feature areas")
    return data


def compare_to_baseline(report: dict, baseline: dict) -> "dict[str, dict[str, list[str]]]":
    """Per ratchet key: areas that are new gaps and areas that have been closed.

    ``new`` is what fails the gate (a gap the baseline does not name); ``closed``
    is a baseline entry that is no longer a gap, which ``--update-baseline`` drops.
    """
    result = {}
    for key in RATCHET_KEYS:
        current = set(report[key])
        allowed = set(baseline[key])
        result[key] = {
            "new": sorted(current - allowed),
            "closed": sorted(allowed - current),
        }
    return result


def shrink_baseline(baseline: dict, report: dict) -> dict:
    """The baseline with every closed gap removed. Never adds an area."""
    updated = dict(baseline)
    for key in RATCHET_KEYS:
        current = set(report[key])
        updated[key] = sorted(area for area in baseline[key] if area in current)
    return updated


def write_baseline(baseline: dict, path: Path = BASELINE_PATH) -> None:
    # LF newlines, as for the reports below, so Windows does not rewrite it.
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(baseline, handle, indent=2, sort_keys=True)
        handle.write("\n")


RATCHET_LABELS = {
    "per_pr_gaps": "feature areas the per-PR merge gate does not exercise",
    "coverage_gaps": "feature areas with no test at all",
    "unmapped_categories": "test categories that belong to no feature area",
    "untested_feature_fragments": (
        "change fragments that add a feature without naming a system test"
    ),
}

# What to do about a new entry, per ratchet key.
RATCHET_FIXES = {
    "per_pr_gaps": "add a per-PR (non-integration) test for the area",
    "coverage_gaps": "add a test for the area",
    "unmapped_categories": (
        "map the test file's category to a FEATURE_AREAS entry in "
        "scripts/internal/build-test-inventory.py (add the area when the feature is new), or "
        "to MACHINERY_CATEGORIES when it tests the harness itself"
    ),
    "untested_feature_fragments": (
        "name the feature's real-app test in the fragment, "
        "`<!-- system-test: tests/system/tests/test_x.py -->`, or accept the gap with "
        "`<!-- system-test-gap: #N reason -->` (see docs/changes/README.md)"
    ),
}


def run_ratchet(records: "list[dict]", update: bool, path: Path = BASELINE_PATH) -> int:
    """Grade the gaps against the baseline (or shrink it). Returns the exit code."""
    report = build_report(records)
    baseline = load_baseline(path)
    diff = compare_to_baseline(report, baseline)
    try:
        rel = path.relative_to(REPO_ROOT).as_posix()
    except ValueError:
        rel = str(path)

    if update:
        updated = shrink_baseline(baseline, report)
        if updated != baseline:
            write_baseline(updated, path)
            print(f"Shrank {rel}: removed the gaps that are now covered.")
        else:
            print(f"{rel} is already minimal; nothing to remove.")
        baseline = updated

    failed = False
    for key in RATCHET_KEYS:
        new, closed = diff[key]["new"], diff[key]["closed"]
        print(
            f"{RATCHET_LABELS[key]}: {len(report[key])} now, "
            f"{len(baseline[key])} allowed by the baseline"
        )
        for area in new:
            failed = True
            print(f"::error::new gap in {key}: '{area}' ({RATCHET_LABELS[key]})")
        if new:
            print(f"  to fix: {RATCHET_FIXES[key]}")
        if closed and not update:
            print(
                f"  closed since the baseline: {', '.join(closed)} "
                "(lock it in: python3 scripts/internal/build-test-inventory.py --update-baseline)"
            )
    if failed:
        print(
            "Test-inventory ratchet FAILED: fix each new gap as said above, or, if a gap "
            f"is deliberate, add it to {rel} by hand in this PR so a reviewer sees it. "
            "--update-baseline never adds a gap."
        )
        return 1
    print("Test-inventory ratchet passed: no new coverage gap.")
    return 0


def main(argv: "list[str] | None" = None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate the harness test-inventory + coverage-gap report."
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--stdout",
        action="store_true",
        help="print the markdown report to stdout instead of writing files.",
    )
    group.add_argument(
        "--json",
        action="store_true",
        help="print the JSON report to stdout instead of writing files.",
    )
    group.add_argument(
        "--check-baseline",
        action="store_true",
        help="fail when a coverage gap is not in tests/system/test-inventory-baseline.json.",
    )
    group.add_argument(
        "--update-baseline",
        action="store_true",
        help="remove now-covered gaps from the baseline (never adds one).",
    )
    args = parser.parse_args(argv)

    records = collect()

    if args.check_baseline or args.update_baseline:
        return run_ratchet(records, update=args.update_baseline)

    if args.json:
        json.dump(build_report(records), sys.stdout, indent=2, sort_keys=True)
        sys.stdout.write("\n")
        return 0
    if args.stdout:
        sys.stdout.write(render_markdown(records))
        return 0

    # Force LF newlines so regenerating on Windows does not rewrite the files
    # with CRLF and create a spurious diff (matches build-testid-catalog.py).
    with open(MD_PATH, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(render_markdown(records))
    with open(JSON_PATH, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(build_report(records), handle, indent=2, sort_keys=True)
        handle.write("\n")
    print(f"Wrote {MD_PATH.relative_to(REPO_ROOT).as_posix()}")
    print(f"Wrote {JSON_PATH.relative_to(REPO_ROOT).as_posix()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
