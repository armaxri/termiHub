#!/usr/bin/env python3
"""Static ``data-testid`` drift guard for the Python system-test harness.

The Python bridge harness (``tests/system/``) drives the app by ``data-testid``
selectors. When a component's testid is renamed or removed in ``app/src/**`` but the
harness still references the old id, the harness breaks — historically caught
only by a coverage check and the slow nightly integration lane, i.e. late.

This guard closes that gap with a **purely static** per-PR check (no app build,
no Docker, stdlib only):

1. **Source side** — reuse ``scripts/internal/build-testid-catalog.py`` to scan ``app/src/**``
   for every rendered ``data-testid`` (literals, ``*``-glob dynamic patterns, and
   indirect call-site expressions). This is the exact same scan that produces the
   testid catalog, so the guard and the catalog can never disagree.
2. **Harness side** — AST-walk the harness Python and collect every testid the
   harness *references*: string literals passed to a bridge ``Driver`` selector
   method (``click``/``type``/``exists``/``context_menu``/…), resolving simple
   module-/class-level string constants (e.g. ``SAVE = "file-editor-save"``); plus
   the static prefixes of ``f"..."`` testid builders (``f"file-row-{name}"`` →
   ``file-row-``).
3. **Drift** — a referenced literal that is neither an exact source literal nor a
   match for any source ``*``-glob is drift; a referenced builder-prefix that no
   source testid begins with is drift. Either fails the guard.
4. **Registry-backed templates** (#5341) — ``tests/system/testid-templates.json``
   names the globs whose interpolated value comes from a literal union or const
   array (``settings-nav-*`` over ``CATEGORIES``). ``scripts/internal/testid_templates.py``
   expands their members, so such a glob covers only ``settings-nav-<member>``:
   a typo'd or removed member is drift. Globs declared ``dynamic`` (file names,
   indexes) and ``*``-leading caller stems still match any suffix. A harness id
   that relies on any *other* glob, and a registry entry that cannot be
   resolved, are reported (plain glob fallback) — never passed silently.

Only selector-call arguments are treated as references, so a fabricated testid in
a harness *unit* test (e.g. a ``scan_testids`` snippet in
``test_testid_catalog.py``, or a ``StubDriver`` fixture) is never mistaken for a
real reference — those strings are never passed to a live selector method.

The same run also binds two more kinds of harness literal to the app (#7310):
the UI copy the harness compares with rendered text, and the store keys it
reads with ``get_state``. See ``scripts/internal/harness_binding.py``.

It also checks every ``get_attribute(<testid>, "<attr>")`` read against the
element that carries the testid: a read of an attribute that element never
sets (``title`` on a ``StatusBarTip`` item, which keeps its text on
``data-tooltip``) fails (#8794). See ``scripts/internal/harness_attribute_reads.py``.

Usage::

    python scripts/internal/check-testid-drift.py          # exit 1 on drift, print a report
    python scripts/internal/check-testid-drift.py --list    # also list the resolved refs

Requires: Python 3.8+ (standard library only).
"""

from __future__ import annotations

import argparse
import ast
import fnmatch
import importlib.util
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(
    subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], text=True
    ).strip()
)
HARNESS_DIR = REPO_ROOT / "tests" / "system"
CATALOG_SCRIPT = REPO_ROOT / "scripts" / "internal" / "build-testid-catalog.py"
TEMPLATES_SCRIPT = REPO_ROOT / "scripts" / "internal" / "testid_templates.py"
TEMPLATES_CONFIG = HARNESS_DIR / "testid-templates.json"

# ``Driver`` methods (tests/system/termihub_harness/bridge.py) whose FIRST
# positional argument is a ``data-testid`` selector. ``drag_to`` takes two
# selectors (from + to); both positions are checked.
_SELECTOR_METHODS_ARG0 = {
    "click",
    "double_click",
    "type",
    "select",
    "context_menu",
    "exists",
    "get_text",
    "get_value",
    "get_attribute",
    "is_disabled",
    "drag",
    "sample_canvas",
    "wait_for",
    "wait_for_gone",
}
_SELECTOR_METHODS_TWO = {"drag_to"}
_SELECTOR_METHODS = _SELECTOR_METHODS_ARG0 | _SELECTOR_METHODS_TWO

# Harness files that are unit tests of the harness itself: they fabricate testids
# (scanner snippets, StubDriver fixtures) that intentionally need not exist in
# ``app/src/**``. They contain no live selector calls, but skip them explicitly so a
# future stub selector cannot leak a false reference into the guard.
_SKIP_FILES = {
    "tests/test_testid_catalog.py",
    "tests/test_test_inventory.py",
    "tests/test_ui_helpers.py",
    "tests/test_testid_drift.py",
    "tests/test_harness_binding.py",
    "tests/test_harness_attribute_reads.py",
    "tests/fake_app.py",
}
_SKIP_DIR_PARTS = {".venv", "__pycache__", "artifacts", ".pytest_cache"}

# A referenced string is only considered a candidate testid if it is "testid
# shaped": lowercase kebab with at least one hyphen. This keeps non-selector
# noise (state paths like ``editorStatus``, enum args like ``"menu"``) from ever
# being treated as a testid, independent of the selector-call gate.
_TESTID_SHAPE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)+$")
# A builder prefix must retain real static text (a trailing hyphen + >=3 chars).
_MIN_PREFIX = 3


# ---------------------------------------------------------------------------
# Source side — reuse the catalog generator's scan
# ---------------------------------------------------------------------------


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


def _load_catalog_module():
    return _load_module("build_testid_catalog", CATALOG_SCRIPT)


templates = _load_module("testid_templates", TEMPLATES_SCRIPT)
builder_calls = _load_module(
    "testid_builder_calls", REPO_ROOT / "scripts" / "internal" / "testid_builder_calls.py"
)
harness_binding = _load_module(
    "harness_binding", REPO_ROOT / "scripts" / "internal" / "harness_binding.py"
)
attribute_reads = _load_module(
    "harness_attribute_reads", REPO_ROOT / "scripts" / "internal" / "harness_attribute_reads.py"
)


def classify_globs(dynamic_globs: "list[str]", config: "dict | None" = None) -> dict:
    """Classify source globs per ``testid-templates.json`` (see module docstring)."""
    if config is None:
        config = templates.load_config(TEMPLATES_CONFIG)
    return templates.classify(dynamic_globs, config, REPO_ROOT)


def source_testids() -> "tuple[set[str], list[str], list[str]]":
    """Return ``(literals, dynamic_globs, static_prefixes)`` scanned from app/src/**.

    ``literals`` are exact ids; ``dynamic_globs`` are ``*``-glob patterns
    (``file-row-*``); ``static_prefixes`` are the leading static segment of every
    literal and dynamic pattern (used to validate harness builder prefixes).

    The catalog scan covers every testid form the app uses — JSX attributes, any
    ``*TestId`` prop, object-property keys, ``setAttribute``, ``*TestIdPrefix``
    families and templates embedded in a larger expression (#3044) — so the
    guard needs no supplementary source scan of its own.
    """
    mod = _load_catalog_module()
    buckets = mod.collect()
    literals = set(buckets["literal"].keys())
    dynamic_globs = sorted(buckets["dynamic"].keys())
    static_prefixes = set()
    for key in literals:
        static_prefixes.add(key)
    for glob in dynamic_globs:
        head = glob.split("*", 1)[0]
        if head:
            static_prefixes.add(head)
    return literals, dynamic_globs, sorted(static_prefixes)


# ---------------------------------------------------------------------------
# Harness side — AST extraction of referenced testids
# ---------------------------------------------------------------------------


def iter_harness_files():
    """Yield harness ``.py`` files that may reference *real-app* testids.

    Skips harness self-tests (explicit list) and any file that drives the
    ``FakeApp`` plumbing double — those fabricate testids (``theme-select``,
    ``connection-item-abc``) that intentionally need not exist in ``app/src/**``.
    ``FakeApp`` importers are detected statically so the skip stays accurate as
    plumbing suites are added.
    """
    for path in sorted(HARNESS_DIR.rglob("*.py")):
        rel = path.relative_to(HARNESS_DIR).as_posix()
        if _SKIP_DIR_PARTS & set(path.relative_to(HARNESS_DIR).parts):
            continue
        if rel in _SKIP_FILES:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        if "fake_app" in text or "FakeApp" in text:
            continue
        yield path


def _const_map(tree: ast.AST) -> "dict[str, str]":
    """Map simple ``NAME = "literal"`` / class ``ATTR = "literal"`` to their value.

    Keyed by the bare name so both ``NAME`` and ``self.NAME`` / ``Cls.NAME``
    references resolve. Covers the dominant harness pattern of declaring testids
    as module- or class-level string constants (``SAVE = "file-editor-save"``).
    """
    const: "dict[str, str]" = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            if isinstance(node.value, ast.Constant) and isinstance(
                node.value.value, str
            ):
                for target in node.targets:
                    if isinstance(target, ast.Name):
                        const[target.id] = node.value.value
        elif isinstance(node, ast.AnnAssign):
            if (
                isinstance(node.value, ast.Constant)
                and isinstance(node.value.value, str)
                and isinstance(node.target, ast.Name)
            ):
                const[node.target.id] = node.value.value
    return const


def _joinedstr_prefix(node: ast.JoinedStr) -> str:
    """The leading static text of an f-string, up to the first interpolation."""
    if not node.values:
        return ""
    first = node.values[0]
    if isinstance(first, ast.Constant) and isinstance(first.value, str):
        return first.value
    return ""


def _resolve_arg(node: ast.AST, const: "dict[str, str]"):
    """Resolve a selector argument to ``("literal", value)`` / ``("prefix", value)``.

    Returns ``None`` when the argument is not statically a testid (a bare
    variable, a builder call, an attribute miss, etc.).
    """
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return ("literal", node.value)
    if isinstance(node, ast.Name) and node.id in const:
        return ("literal", const[node.id])
    if isinstance(node, ast.Attribute) and node.attr in const:
        return ("literal", const[node.attr])
    if isinstance(node, ast.JoinedStr):
        prefix = _joinedstr_prefix(node)
        if prefix:
            return ("prefix", prefix)
    return None


def extract_references(path: Path):
    """Return ``(literals, prefixes)`` referenced as selectors in one harness file."""
    literals: "set[str]" = set()
    prefixes: "set[str]" = set()
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    const = _const_map(tree)

    # ``assert not driver.exists("x")`` deliberately references an id expected to
    # be ABSENT (a removed feature). Collect those negated-``exists`` calls so
    # their argument is not counted as a "must exist" reference. A positively
    # used id (waited-for elsewhere) still records normally from its other call.
    negated_calls: "set[int]" = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            op = node.operand
            if (
                isinstance(op, ast.Call)
                and isinstance(op.func, ast.Attribute)
                and op.func.attr in ("exists", "wait_for_gone")
            ):
                negated_calls.add(id(op))

    def _record(node: ast.AST) -> None:
        resolved = _resolve_arg(node, const)
        if resolved is None:
            return
        kind, value = resolved
        if kind == "literal" and _TESTID_SHAPE.match(value):
            literals.add(value)
        elif kind == "prefix" and value.endswith("-") and len(value) >= _MIN_PREFIX:
            prefixes.add(value)

    for node in ast.walk(tree):
        # Selector-method calls: ``<x>.click("...")`` / ``<x>.drag_to(a, b)``.
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            method = node.func.attr
            if id(node) in negated_calls:
                continue
            if method in _SELECTOR_METHODS_ARG0 and node.args:
                _record(node.args[0])
            elif method in _SELECTOR_METHODS_TWO:
                for arg in node.args[:2]:
                    _record(arg)
        # Testid *builder* functions (``def *testid*(...) -> str: return f"...-{x}"``)
        # contribute their static prefix even when only ever called with a
        # variable argument, so a builder-prefix rename is still caught.
        if isinstance(node, ast.FunctionDef) and "testid" in node.name.lower():
            for sub in ast.walk(node):
                if isinstance(sub, ast.Return) and isinstance(
                    sub.value, ast.JoinedStr
                ):
                    prefix = _joinedstr_prefix(sub.value)
                    if prefix.endswith("-") and len(prefix) >= _MIN_PREFIX:
                        prefixes.add(prefix)
    return literals, prefixes


def harness_references():
    """Aggregate ``(literal_refs, prefix_refs)`` across all harness files.

    Each maps ``value -> sorted list of referencing files`` for reporting.
    Literal refs include the concrete ids built by helper calls with a literal
    argument (``open_settings_category("appearance")`` →
    ``settings-nav-appearance``, see ``scripts/internal/testid_builder_calls.py``).
    """
    literal_refs: "dict[str, set[str]]" = {}
    prefix_refs: "dict[str, set[str]]" = {}
    parsed = []
    for path in iter_harness_files():
        rel = path.relative_to(REPO_ROOT).as_posix()
        lits, prefs = extract_references(path)
        for lit in lits:
            literal_refs.setdefault(lit, set()).add(rel)
        for pref in prefs:
            prefix_refs.setdefault(pref, set()).add(rel)
        parsed.append((rel, ast.parse(path.read_text(encoding="utf-8"))))
    helpers = builder_calls.merge(
        [
            builder_calls.function_templates(
                tree, _SELECTOR_METHODS_ARG0, _SELECTOR_METHODS_TWO
            )
            for _, tree in parsed
        ]
    )
    for rel, tree in parsed:
        for lit in builder_calls.call_literals(tree, helpers, _const_map(tree)):
            if _TESTID_SHAPE.match(lit):
                literal_refs.setdefault(lit, set()).add(rel)
    return literal_refs, prefix_refs


# ---------------------------------------------------------------------------
# Drift computation
# ---------------------------------------------------------------------------


def _specific_glob(glob: str) -> bool:
    """Whether a ``*``-glob has a real static anchor, not just wildcards/separators.

    Fully-interpolated source ids (``data-testid={`${a}-${b}`}``) collapse to
    globs like ``*-*`` / ``*-*-*`` that ``fnmatch``-match *any* hyphenated string,
    which would mask every literal rename. Treat a glob as coverage only when
    something alphanumeric survives removing the ``*``s and separators.
    """
    static = glob.replace("*", "")
    return any(ch.isalnum() for ch in static)


def _covering_globs(testid: str, specific_globs: "list[str]") -> "list[str]":
    return [g for g in specific_globs if fnmatch.fnmatchcase(testid, g)]


def _literal_covered(
    testid: str,
    literals: "set[str]",
    specific_globs: "list[str]",
    expanded: "dict[str, set[str]] | None" = None,
) -> bool:
    """Whether some source id can render ``testid``.

    ``expanded`` maps registry-backed globs to their concrete ids: such a glob
    covers only those ids, not every suffix.
    """
    if testid in literals:
        return True
    expanded = expanded or {}
    for glob in _covering_globs(testid, specific_globs):
        if glob not in expanded or testid in expanded[glob]:
            return True
    return False


def _prefix_covered(prefix: str, static_prefixes: "list[str]") -> bool:
    # Covered when some source id begins with this builder prefix, or the prefix
    # extends a shorter static source prefix (a builder for a longer id). Both
    # directions keep the check lenient on legitimately-nested ids while still
    # failing when the whole prefix is renamed away.
    for src in static_prefixes:
        if len(src) < _MIN_PREFIX:
            continue
        if src.startswith(prefix) or prefix.startswith(src):
            return True
    return False


def analyze(config: "dict | None" = None) -> dict:
    """Run the whole guard and return every finding.

    Keys: ``literal_drift`` / ``prefix_drift`` (sorted ``(value, [files])``),
    ``registry_misses`` (``{testid: [registry globs it is not a member of]}``,
    explains literal drift), ``unclassified`` (``{glob: [harness ids that only
    it covers]}``, plain-glob fallback) and ``problems`` (config entries that
    could not be resolved or are stale), plus ``classification`` itself.
    """
    literals, dynamic_globs, static_prefixes = source_testids()
    literal_refs, prefix_refs = harness_references()
    cls = classify_globs(dynamic_globs, config)
    expanded = templates.expansions(cls["members"])

    specific_globs = [g for g in dynamic_globs if _specific_glob(g)]
    literal_drift = []
    registry_misses: "dict[str, list[str]]" = {}
    unclassified: "dict[str, list[str]]" = {}
    for tid, files in sorted(literal_refs.items()):
        if not _literal_covered(tid, literals, specific_globs, expanded):
            literal_drift.append((tid, sorted(files)))
            misses = [g for g in _covering_globs(tid, specific_globs) if g in expanded]
            if misses:
                registry_misses[tid] = misses
            continue
        if tid in literals:
            continue
        covering = _covering_globs(tid, specific_globs)
        classified = [g for g in covering if cls["kind"][g] != templates.UNCLASSIFIED]
        if not classified:
            for glob in covering:
                unclassified.setdefault(glob, []).append(tid)
    prefix_drift = sorted(
        (pref, sorted(files))
        for pref, files in prefix_refs.items()
        if not _prefix_covered(pref, static_prefixes)
    )
    return {
        "literal_drift": literal_drift,
        "prefix_drift": prefix_drift,
        "registry_misses": registry_misses,
        "unclassified": unclassified,
        "problems": list(cls["problems"]),
        "classification": cls,
        "literal_refs": literal_refs,
        "prefix_refs": prefix_refs,
    }


def find_drift():
    """Return ``(literal_drift, prefix_drift)`` — the uncovered harness references.

    Each is a sorted list of ``(value, [files])`` tuples. Empty lists mean no
    drift. This is the importable core the pytest guard and the CLI both use.
    """
    result = analyze()
    return result["literal_drift"], result["prefix_drift"]


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _print_drift(literal_drift, prefix_drift, registry_misses=None, cls=None) -> None:
    registry_misses = registry_misses or {}
    print("testid drift detected — the harness references ids absent from app/src/**:")
    if literal_drift:
        print("\n  Missing literal test IDs:")
        for tid, files in literal_drift:
            print(f"    - {tid}")
            for glob in registry_misses.get(tid, []):
                members = ", ".join((cls or {}).get("members", {}).get(glob, []))
                source = (cls or {}).get("source", {}).get(glob, "?")
                print(f"        {glob} is registry-backed by {source}; members: {members}")
            for f in files:
                print(f"        referenced in {f}")
    if prefix_drift:
        print("\n  Missing dynamic builder prefixes:")
        for pref, files in prefix_drift:
            print(f"    - {pref}*")
            for f in files:
                print(f"        referenced in {f}")
    print(
        "\nRename or restore the id in app/src/**, or update the harness reference. "
        "Regenerate the catalog with `python scripts/internal/build-testid-catalog.py`."
    )


def _print_notes(result: dict) -> None:
    """Report the plain-glob fallbacks (#5341): never let them pass silently."""
    for problem in result["problems"]:
        print(f"WARNING: {problem} — falling back to plain glob matching.")
    unclassified = result["unclassified"]
    if unclassified:
        print(
            "NOTE: these harness ids match only a plain glob that is neither "
            "registry-backed nor declared dynamic in tests/system/testid-templates.json:"
        )
        for glob in sorted(unclassified):
            print(f"  {glob}: {', '.join(sorted(unclassified[glob]))}")


def analyze_binding() -> "harness_binding.Report":
    """Run the UI-copy and store-key guard (#7310) over the real trees."""
    files = {
        path.relative_to(REPO_ROOT).as_posix(): path.read_text(encoding="utf-8")
        for path in iter_harness_files()
    }
    keys, unresolved = harness_binding.load_store_keys(REPO_ROOT / "app" / "src")
    return harness_binding.evaluate(
        harness_binding.scan_harness(files),
        harness_binding.load_app_copy(REPO_ROOT),
        keys,
        unresolved,
    )


def analyze_attribute_reads() -> "attribute_reads.Report":
    """Check the harness's literal ``get_attribute`` reads (#8794) over the real trees."""
    files = {
        path.relative_to(REPO_ROOT).as_posix(): path.read_text(encoding="utf-8")
        for path in iter_harness_files()
    }
    return attribute_reads.evaluate(files, attribute_reads.load_elements(REPO_ROOT))


def main(argv: "list[str] | None" = None) -> int:
    parser = argparse.ArgumentParser(
        description="Static data-testid drift guard for the system-test harness."
    )
    parser.add_argument(
        "--list",
        action="store_true",
        help="print all resolved harness testid references, then the verdict.",
    )
    args = parser.parse_args(argv)

    result = analyze()
    literal_refs, prefix_refs = result["literal_refs"], result["prefix_refs"]
    if args.list:
        print(f"Resolved {len(literal_refs)} literal + {len(prefix_refs)} prefix refs:")
        for tid in sorted(literal_refs):
            print(f"  literal  {tid}")
        for pref in sorted(prefix_refs):
            print(f"  prefix   {pref}*")
        print()

    _print_notes(result)
    failed = False
    if result["literal_drift"] or result["prefix_drift"]:
        _print_drift(
            result["literal_drift"],
            result["prefix_drift"],
            result["registry_misses"],
            result["classification"],
        )
        failed = True
    else:
        expanded = len(result["classification"]["members"])
        print(
            f"OK — {len(literal_refs)} literal + {len(prefix_refs)} builder-prefix "
            f"harness testid references all present in app/src/** "
            f"({expanded} registry-backed templates expanded)."
        )

    # UI copy and store keys (#7310): the same contract, two more kinds of literal.
    binding = analyze_binding()
    if binding.ok:
        print(
            f"OK — {binding.copy_refs} UI-copy literals the harness compares with rendered "
            f"text can be rendered by the app, and {binding.state_refs} get_state() paths "
            f"name a field of the app store ({binding.exempt} marked `# unbound:`)."
        )
    else:
        print("HARNESS BINDING DRIFT — the harness names app text or state that is gone:")
        for line in harness_binding.format_report(binding):
            print(line)
        failed = True

    # Attribute reads (#8794): the element with the testid must set the attribute.
    reads = analyze_attribute_reads()
    for line in attribute_reads.format_notes(reads):
        print(line)
    if reads.ok:
        print(
            f"OK — {reads.reads} literal get_attribute() reads name an attribute the "
            f"element can set ({reads.exempt} exempted)."
        )
    else:
        print("HARNESS ATTRIBUTE DRIFT — the harness reads an attribute the element never sets:")
        for line in attribute_reads.format_report(reads):
            print(line)
        failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
