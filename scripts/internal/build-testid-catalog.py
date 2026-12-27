#!/usr/bin/env python3
"""Generate a queryable ``data-testid`` catalog for system-test authors (#899).

Stale or dynamic ``data-testid`` selectors are the single most common authoring
error when porting tests to the Python bridge harness: the old WebdriverIO specs
predate UI refactors, and many ids are dynamic (``file-row-${name}``,
``${testIdPrefix}-download``) so a literal grep misses them. This script scans
``app/src/**`` for every ``data-testid`` and writes a checked-in catalog so an author
can confirm an id exists without spelunking component source.

Each id is classified as:

* **literal**  — a fixed string (``connection-editor-save``).
* **dynamic**  — a template with interpolation; rendered as a ``*`` glob pattern
  (``file-row-*``, ``*-download``) plus the raw template for context.
* **indirect** — supplied by a prop/variable at the call site
  (``data-testid={option.testId}``); the expression is recorded so the author
  knows the real id is defined elsewhere.

Usage::

    python scripts/internal/build-testid-catalog.py            # (re)write the catalog
    python scripts/internal/build-testid-catalog.py --stdout    # print, don't write

The catalog lives at ``tests/system/testid-catalog.md`` and is a **local,
regenerated artifact** — it is git-ignored, not committed. It used to be a
checked-in file guarded by a ``--check`` freshness gate in CI, but a single
global generated file goes stale on *every* branch the moment any testid changes
on ``develop``, so an unrelated PR's ``--check`` would fail until it merged
``develop`` (#1528, the same churn per-branch fragments removed for
``CHANGELOG.md``). Instead of diffing a committed file, CI now regenerates the
catalog from source and verifies coverage in
``tests/system/tests/test_testid_catalog.py``. Regenerate locally whenever you
want a fresh reference (the autoformat hook also refreshes it after ``.ts``/
``.tsx`` edits).

Requires: Python 3.8+ (standard library only).
"""

from __future__ import annotations

import argparse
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
SRC_DIR = REPO_ROOT / "app" / "src"
CATALOG_PATH = REPO_ROOT / "tests" / "system" / "testid-catalog.md"
TEMPLATES_CONFIG = REPO_ROOT / "tests" / "system" / "testid-templates.json"
TEMPLATES_SCRIPT = REPO_ROOT / "scripts" / "internal" / "testid_templates.py"

# Files whose ``data-testid`` references are assertions/fixtures/plumbing, not
# app UI. ``testbridge`` builds ``[data-testid="…"]`` selectors at runtime rather
# than defining ids, so its matches are false positives.
_SKIP_SUFFIXES = (".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx", ".d.ts")
_SKIP_DIR_PARTS = {"__tests__", "test", "__mocks__", "testbridge"}

_COLLAPSE = re.compile(r"\*+")  # runs of glob stars
_EQ = re.compile(r"\s*=\s*")  # the `=` between attribute name and value
_IDENT = re.compile(r"[A-Za-z0-9_$]")  # a JS identifier character

# The coarse "this text may carry a test id" gate. Every sink form below —
# ``data-testid``, any ``*TestId`` name, any ``*_TEST_ID`` constant,
# ``*TestIdPrefix``, and ``setAttribute("data-testid", …)`` — contains this pattern, and
# ``scan_testids`` skips text without it, so a new sink that does not contain it
# would be dropped from the catalog (and fail the harness tests). The autoformat
# hook (``scripts/internal/regen-testid-catalog.mjs``) uses this exact pattern
# to decide when to regenerate; a unit test pins the two together (#1526).
_TRIGGER = re.compile(r"[Tt]est[Ii]d|TEST_ID")

# A test-id *sink*: the literal ``data-testid`` DOM attribute, or any prop /
# variable / object key whose name ends in ``TestId`` (``testId``, ``nameTestId``,
# ``toggleTestId``, ``footerTestId``, ``modalTestId`` …). The shared sidebar shell
# was the first to forward ids through such props (#1431); many more components
# followed, so every ``*TestId`` name is recognised generically (#3044). The
# lookbehind (which also rejects ``-``) stops ``testId`` matching the tail of
# ``nameTestId`` and ``testid`` matching the tail of ``data-testid``; a sink name
# must not continue into another identifier, so ``rowTestIdPrefix`` (handled by
# ``_PREFIX_SINK``) and ``getByTestId(`` never match. An optional closing quote
# admits the object-property form ``{ "data-testid": "…" }``.
#
# ``UPPER_SNAKE_CASE`` constants ending in ``_TEST_ID``
# (``export const TRASH_UNDO_TEST_ID = "file-trash-undo"``) are sinks too: their
# declaration names the id the app renders wherever the constant is passed on
# (#9696).
_SINK_NAME = r"""(?:[A-Za-z0-9_$]*[Tt]est[Ii]d|(?:[A-Z0-9_$]*_)?TEST_ID)"""
_SINK = re.compile(
    r"""(?<![A-Za-z0-9_$-])(?:data-testid|""" + _SINK_NAME + r""")"""
    r"""(?![A-Za-z0-9_$-])["']?"""
)
# A string constant holding a test id, in either naming form:
# ``const undoTestId = "…"`` / ``export const TRASH_UNDO_TEST_ID = "…"``. Its value
# resolves the constant where an id is built from it (``${TRASH_SHOW_TEST_ID}-link``,
# ``data-testid={INDICATOR_TEST_ID}``), see :func:`resolve_constants` (#9696).
_CONST_DECL = re.compile(
    r"""(?<![A-Za-z0-9_$.])(export\s+)?const\s+(""" + _SINK_NAME + r""")"""
    r"""(?![A-Za-z0-9_$])\s*(?::\s*string\s*)?=\s*(?=["'])"""
)
_IDENT_ONLY = re.compile(r"^[A-Za-z_$][A-Za-z0-9_$]*$")
_INTERP_IDENT = re.compile(r"\$\{\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\}")
# ``*TestIdPrefix`` props supply the static stem of per-row ids the component
# renders as ``${prefix}-${index}`` (``rowTestIdPrefix="dns-result"`` → rows
# ``dns-result-0``…). The rendered template collapses to the useless ``*-*``
# glob, so the concrete family is recovered from the caller's literal stem.
_PREFIX_SINK = re.compile(
    r"""(?<![A-Za-z0-9_$-])[A-Za-z0-9_$]*[Tt]est[Ii]d[Pp]refix(?![A-Za-z0-9_$])"""
)
# A component that also renders its ``testIdPrefix`` stem as an id of its own
# (``data-testid={testIdPrefix}``: a submenu trigger, a group's wrapper), so a
# caller's ``testIdPrefix="stem"`` renders ``stem`` itself as well as
# ``stem-*`` (#8709: the gear menu's ``settings-menu-move-all-tabs`` trigger).
_STEM_RENDER = re.compile(r"data-testid=\{testIdPrefix\}")
_COMPONENT_DEF = re.compile(r"export\s+(?:default\s+)?function\s+([A-Z][A-Za-z0-9_]*)")
_JSX_OPEN = re.compile(r"<([A-Z][A-Za-z0-9_]*)")
# Imperative ``el.setAttribute("data-testid", …)`` (e.g. the terminal renderer).
_SETATTR = re.compile(r"""setAttribute\(\s*(["'])data-testid\1\s*,\s*""")
_COLON = re.compile(r"\s*:\s*")  # the `:` between an object key and its value
_TEMPLATE = re.compile(r"`([^`]*)`")  # a template literal inside an expression
# A testid mined from inside a larger expression must look like one (lowercase
# kebab, ``*`` glob segments allowed) so e.g. an embedded label template is not
# cataloged as an id.
_TESTID_SHAPE = re.compile(r"^[a-z0-9*]+(?:-[a-z0-9*]+)+$")


# ---------------------------------------------------------------------------
# Scanning
# ---------------------------------------------------------------------------


def iter_source_files(src_dir: Path = SRC_DIR):
    """Yield app ``.ts`` / ``.tsx`` files, skipping tests, mocks, and decls."""
    for path in sorted(src_dir.rglob("*")):
        if path.suffix not in (".ts", ".tsx"):
            continue
        if path.name.endswith(_SKIP_SUFFIXES):
            continue
        if _SKIP_DIR_PARTS & set(path.relative_to(src_dir).parts[:-1]):
            continue
        yield path


def _read_quoted(text: str, start: int) -> "tuple[str, int]":
    """Read a quoted string starting at ``text[start]`` (the quote char).

    Returns ``(inner_without_quotes, index_past_closing_quote)``.
    """
    quote = text[start]
    i = start + 1
    out = []
    while i < len(text):
        ch = text[i]
        if ch == "\\" and i + 1 < len(text):
            out.append(text[i + 1])
            i += 2
            continue
        if ch == quote:
            return "".join(out), i + 1
        out.append(ch)
        i += 1
    return "".join(out), i


def _read_braced(text: str, start: int) -> "tuple[str, int]":
    """Read a balanced ``{...}`` JSX expression starting at ``text[start]`` (``{``).

    Returns ``(inner_without_outer_braces, index_past_closing_brace)``. Brace
    counting is sufficient for testid expressions: every ``${`` in a template
    literal has a matching ``}``, and these expressions contain no brace-bearing
    object/regex literals in practice.
    """
    depth = 0
    i = start
    while i < len(text):
        ch = text[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start + 1 : i], i + 1
        i += 1
    return text[start + 1 :], i


def _read_value(text: str, p: int, braces: bool) -> "tuple[tuple[str, str] | None, int]":
    """Read a testid value starting at ``text[p]``.

    Returns ``((origin, value), end)`` or ``(None, p)`` when no value starts
    there. ``origin`` is ``"quoted"`` (the literal string content) or ``"expr"``
    (a template literal, or — when ``braces`` — the inner of a JSX ``{...}``).
    Bare identifiers are not read: in object-key / call-argument position their
    extent is ambiguous, and in JSX position they are always braced anyway.
    """
    if p >= len(text):
        return None, p
    ch = text[p]
    if ch in "\"'":
        val, end = _read_quoted(text, p)
        return ("quoted", val), end
    if ch == "`":
        end = _template_end(text, p)
        return ("expr", text[p:end]), end
    if braces and ch == "{":
        inner, end = _read_braced(text, p)
        return ("expr", inner.strip()), end
    return None, p


def _template_end(text: str, start: int) -> int:
    """Index just past the template literal opening at ``text[start]`` (a backtick).

    ``${...}`` interpolations are skipped as balanced braces, so a template nested
    inside one (``a${c ? "" : `-${i}`}``) does not end the outer literal early.
    """
    i = start + 1
    while i < len(text):
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "`":
            return i + 1
        if ch == "$" and text[i + 1 : i + 2] == "{":
            _, i = _read_braced(text, i + 1)
            continue
        i += 1
    return i


def _object_key_position(text: str, start: int) -> bool:
    """Whether ``text[start]`` begins an object key (after ``{``/``,`` or at BOF).

    Guards the ``key: value`` form against ternaries (``c ? fooTestId : "x"``)
    and type annotations, which also put a ``:`` after a ``*TestId`` name.
    """
    i = start - 1
    while i >= 0 and text[i].isspace():
        i -= 1
    if i >= 0 and text[i] in "\"'":  # quoted key: step over the opening quote
        i -= 1
        while i >= 0 and text[i].isspace():
            i -= 1
    return i < 0 or text[i] in "{,"


def _embedded_templates(expr: str) -> "list[tuple[str, str]]":
    """Templates with interpolation embedded in a larger testid expression.

    ``data-testid={x ?? `${base}-dont-ask-again`}`` is indirect as a whole, but
    its fallback template still names a rendered id family. Only testid-shaped
    templates are kept.
    """
    out: "list[tuple[str, str]]" = []
    token = expr.strip()
    if token[:1] in ("`", "\"", "'"):
        return out  # the whole expression is one string; classified directly
    for tmpl in _TEMPLATE.findall(token):
        if "${" in tmpl and _TESTID_SHAPE.match(to_pattern(tmpl)):
            out.append(("expr", "`" + tmpl + "`"))
    return out


def stem_rendering_components(texts) -> "frozenset[str]":
    """Names of the components that render ``data-testid={testIdPrefix}``.

    Every component a file exports counts once the file renders the stem: the
    files that do define one component each.
    """
    names: "set[str]" = set()
    for text in texts:
        if _STEM_RENDER.search(text):
            names.update(_COMPONENT_DEF.findall(text))
    return frozenset(names)


def _enclosing_component(text: str, pos: int) -> str:
    """The name of the JSX element whose props hold ``pos`` (last ``<Name`` before it)."""
    last = ""
    for m in _JSX_OPEN.finditer(text, 0, pos):
        last = m.group(1)
    return last


def scan_testids(
    text: str, stem_components: "frozenset[str]" = frozenset()
) -> "list[tuple[str, str]]":
    """Return ``(origin, value)`` for every test-id sink in ``text``.

    Recognised forms (#899, #1431, #3044):

    * ``data-testid=`` / ``<anything>TestId=`` JSX attributes and assignments,
      with a quoted, template, or ``{...}`` value;
    * object properties ``{ "data-testid": … }`` / ``{ fooTestId: … }`` with a
      quoted or template value;
    * ``setAttribute("data-testid", …)`` with a quoted or template value;
    * ``*TestIdPrefix`` props — origin ``"prefix"``, value the literal stem;
      a ``testIdPrefix`` passed to one of ``stem_components`` (see
      :func:`stem_rendering_components`) also yields the stem as a literal;
    * templates embedded in a sink's ``{...}`` expression (e.g. a ``??``
      fallback), in addition to the whole expression itself.

    Keeping the origin lets classification tell a literal string from a bare
    expression — the quotes are gone by then.
    """
    out: "list[tuple[str, str]]" = []
    if not _TRIGGER.search(text):
        return out
    for m in _SINK.finditer(text):
        eq = _EQ.match(text, m.end())
        if eq and text[eq.end() : eq.end() + 1] != "=":  # not `==` / `===`
            found, _ = _read_value(text, eq.end(), braces=True)
            if found:
                out.append(found)
                if found[0] == "expr" and not found[1].startswith("`"):
                    out.extend(_embedded_templates(found[1]))
            continue
        colon = _COLON.match(text, m.end())
        if colon and _object_key_position(text, m.start()):
            found, _ = _read_value(text, colon.end(), braces=False)
            if found:
                out.append(found)
    for m in _SETATTR.finditer(text):
        found, _ = _read_value(text, m.end(), braces=False)
        if found:
            out.append(found)
    for m in _PREFIX_SINK.finditer(text):
        sep = _EQ.match(text, m.end()) or _COLON.match(text, m.end())
        if not sep:
            continue
        p = sep.end()
        if text[p : p + 1] == "{":
            p = _skip_ws(text, p + 1)
        found, _ = _read_value(text, p, braces=False)
        stem = None
        if found and found[0] == "quoted":
            stem = found[1]
        elif found and "${" not in found[1]:
            stem = found[1].strip("`")
        if stem is None:
            continue
        out.append(("prefix", stem))
        if (
            m.group(0) == "testIdPrefix"
            and _enclosing_component(text, m.start()) in stem_components
        ):
            out.append(("quoted", stem))
    return out


def testid_constants(text: str) -> "tuple[dict[str, str], dict[str, str]]":
    """Return ``(local, exported)`` test-id string constants declared in ``text``.

    Both naming forms count: ``const undoTestId = "…"`` and
    ``export const TRASH_UNDO_TEST_ID = "…"`` (#9696). ``local`` holds every such
    constant of the file; ``exported`` only the ``export``ed ones, which other
    files import. A name declared twice with different values is ambiguous and
    left out.
    """
    local: "dict[str, str]" = {}
    exported: "dict[str, str]" = {}
    clashes: "set[str]" = set()
    if not _TRIGGER.search(text):
        return local, exported
    for m in _CONST_DECL.finditer(text):
        value, _ = _read_quoted(text, m.end())
        name = m.group(2)
        if local.get(name, value) != value:
            clashes.add(name)
        local[name] = value
        if m.group(1):
            exported[name] = value
    for name in clashes:
        local.pop(name, None)
        exported.pop(name, None)
    return local, exported


def resolve_constants(
    origin: str, value: str, consts: "dict[str, str]"
) -> "tuple[str, str] | None":
    """Substitute known test-id constants into a scanned ``expr`` value.

    ``data-testid={INDICATOR_TEST_ID}`` resolves to the constant's literal and
    ``testId: `${TRASH_SHOW_TEST_ID}-link``` to ``file-trash-show-link``, for the
    ``*TestId`` and ``*_TEST_ID`` forms alike (#9696). Returns the resolved
    ``(origin, value)``, or ``None`` when nothing in ``value`` is a known constant.
    """
    if origin != "expr" or not consts:
        return None
    token = value.strip()
    if _IDENT_ONLY.match(token):
        return ("quoted", consts[token]) if token in consts else None
    if not token.startswith("`"):
        return None
    hit = False

    def _sub(m: "re.Match[str]") -> str:
        nonlocal hit
        name = m.group(1)
        if name not in consts:
            return m.group(0)
        hit = True
        return consts[name]

    resolved = _INTERP_IDENT.sub(_sub, token)
    return ("expr", resolved) if hit else None


def _skip_ws(text: str, i: int) -> int:
    while i < len(text) and text[i].isspace():
        i += 1
    return i


# ---------------------------------------------------------------------------
# Classification
# ---------------------------------------------------------------------------


def to_pattern(template: str) -> str:
    """Render a template string into a ``*``-glob pattern (``file-row-*``).

    Each ``${...}`` becomes ``*``; interpolations are matched as balanced braces
    so one containing a nested template (``${i ? `-${i}` : ""}``) collapses whole.
    """
    out = []
    i = 0
    while i < len(template):
        if template.startswith("${", i):
            _, i = _read_braced(template, i + 1)
            out.append("*")
            continue
        out.append(template[i])
        i += 1
    return _COLLAPSE.sub("*", "".join(out))


def _classify_string(value: str) -> "tuple[str, str, str]":
    """Classify a known string value (literal text, possibly with ``${...}``)."""
    if "${" in value:
        pattern = to_pattern(value)
        # A pattern with no static text (just "*") is effectively indirect.
        if pattern.strip("*") == "":
            return "indirect", value, value
        return "dynamic", pattern, value
    return "literal", value, value


def classify_testid(origin: str, value: str) -> "tuple[str, str, str]":
    """Classify a scanned testid into ``(kind, key, raw_template)``.

    ``kind`` is ``"literal"``, ``"dynamic"``, or ``"indirect"``; ``key`` is the
    catalog entry (exact id, ``*`` pattern, or call-site expression).
    """
    token = value.strip()

    if origin == "prefix":
        # A ``*TestIdPrefix`` stem: the component renders ``${stem}-<suffix>``
        # ids (row indexes, or fixed suffixes like ``-download``).
        stem = token.rstrip("-")
        if not stem:
            return "indirect", token, token
        return "dynamic", stem + "-*", stem + "-${…}"

    if origin == "quoted":
        return _classify_string(token)

    # origin == "expr": the inner of a JSX {...}.
    if token and token[0] == "`":
        inner = token[1:-1] if token.endswith("`") else token[1:]
        return _classify_string(inner)
    if token and token[0] in "\"'":
        inner, _ = _read_quoted(token, 0)
        return _classify_string(inner)

    # A bare JSX expression: data-testid={dataTestId} / {option.testId}.
    return "indirect", token, token


# ---------------------------------------------------------------------------
# Catalog assembly + rendering
# ---------------------------------------------------------------------------


def collect(src_dir: Path = SRC_DIR) -> "dict[str, dict]":
    """Walk the source tree and bucket testids by kind.

    Each bucket maps ``key -> {"files": set[str], "raw": set[str]}``.
    """
    buckets: "dict[str, dict]" = {
        "literal": {},
        "dynamic": {},
        "indirect": {},
    }
    sources: "list[tuple[str, str]]" = []
    for path in iter_source_files(src_dir):
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        sources.append((path.relative_to(REPO_ROOT).as_posix(), text))
    stem_components = stem_rendering_components(text for _, text in sources)
    # Exported test-id constants resolve in any file (they are imported by
    # name); a name exported with two different values resolves nowhere.
    exported: "dict[str, str]" = {}
    ambiguous: "set[str]" = set()
    file_consts: "dict[str, dict[str, str]]" = {}
    for rel, text in sources:
        local, exp = testid_constants(text)
        file_consts[rel] = local
        for name, value in exp.items():
            if exported.get(name, value) != value:
                ambiguous.add(name)
            exported[name] = value
    for name in ambiguous:
        exported.pop(name)

    def _add(rel: str, origin: str, value: str) -> None:
        kind, key, template = classify_testid(origin, value)
        entry = buckets[kind].setdefault(key, {"files": set(), "raw": set()})
        entry["files"].add(rel)
        entry["raw"].add(template)

    for rel, text in sources:
        consts = {**exported, **file_consts[rel]}
        for origin, value in scan_testids(text, stem_components):
            if not value:
                continue
            _add(rel, origin, value)
            resolved = resolve_constants(origin, value, consts)
            if resolved is not None:
                _add(rel, *resolved)
    return buckets


def _code(text: str) -> str:
    """A markdown code span; a double-backtick span when ``text`` has a backtick."""
    if "`" in text:
        return f"`` {text} ``"
    return f"`{text}`"


def _files(entry: dict) -> str:
    return ", ".join(f"`{f}`" for f in sorted(entry["files"]))


def _section(title: str, description: "list[str]", headers: "list[str]") -> "list[str]":
    """Scaffold for a catalog section: heading, prose, and the table header row."""
    return [
        "",
        f"## {title}",
        "",
        *description,
        "",
        "| " + " | ".join(headers) + " |",
        "| " + " | ".join("-" * len(h) for h in headers) + " |",
    ]


def _values(cls: dict, glob: str) -> str:
    """The catalog's "values" cell: how the drift guard treats a glob (#5341)."""
    kind = cls["kind"].get(glob, "unclassified")
    if kind == "registry":
        members = cls["members"].get(glob)
        if members is None:
            return "registry (unresolved — plain glob)"
        return f"registry: {', '.join(members)}"
    if kind == "dynamic":
        return f"dynamic: {cls['reason'][glob]}"
    if kind == "stem":
        return "caller stem"
    return "unclassified"


def classify_templates(buckets: "dict[str, dict]") -> dict:
    """Classify the dynamic globs per ``tests/system/testid-templates.json``."""
    spec = importlib.util.spec_from_file_location("testid_templates", TEMPLATES_SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    config = module.load_config(TEMPLATES_CONFIG)
    return module.classify(sorted(buckets["dynamic"]), config, REPO_ROOT)


def render(buckets: "dict[str, dict]", templates: "dict | None" = None) -> str:
    """Render the buckets into the deterministic catalog markdown.

    ``templates`` (from :func:`classify_templates`) adds a *values* column to
    the dynamic section: the registry members a glob expands to, or why it is
    left as a plain glob.
    """
    literal = buckets["literal"]
    dynamic = buckets["dynamic"]
    indirect = buckets["indirect"]

    lines = [
        "# `data-testid` catalog",
        "",
        "<!-- GENERATED by scripts/internal/build-testid-catalog.py — DO NOT EDIT BY HAND. -->",
        "",
        "Every `data-testid` rendered by the app, scanned from `app/src/**`. Use it to",
        "confirm a selector exists (and its exact form) without reading component",
        "source — the #1 authoring error when porting system tests (#899).",
        "",
        "- **Regenerate:** `python scripts/internal/build-testid-catalog.py`",
        "- **Not committed:** a local, git-ignored artifact; CI regenerates and "
        "verifies coverage instead of diffing it (#1528).",
    ]

    lines += _section(
        "Literal test IDs", ["Fixed strings — match exactly."], ["testid", "source"]
    )
    for key in sorted(literal):
        lines.append(f"| `{key}` | {_files(literal[key])} |")

    headers = ["pattern", "example template", "source"]
    if templates is not None:
        headers.insert(2, "values")
    lines += _section(
        "Dynamic test IDs",
        [
            "Built from a template; `*` marks an interpolated segment. Match on the",
            "static prefix/suffix (e.g. a row keyed by name renders `file-row-<name>`).",
            "*values*: `registry` globs accept only the listed members (the drift",
            "guard checks it); `dynamic` and `caller stem` accept any suffix. Edit",
            "`tests/system/testid-templates.json` to classify a glob (#5341).",
        ],
        headers,
    )
    for key in sorted(dynamic):
        example = sorted(dynamic[key]["raw"])[0]
        cells = [_code(key), _code(example), _files(dynamic[key])]
        if templates is not None:
            cells.insert(2, _values(templates, key))
        lines.append("| " + " | ".join(cells) + " |")

    lines += _section(
        "Indirect test IDs",
        [
            "Supplied by a prop/variable at the call site — the real id is defined",
            "where the component is used, not at the `data-testid` site.",
        ],
        ["expression", "source"],
    )
    for key in sorted(indirect):
        lines.append(f"| {_code('{' + key + '}')} | {_files(indirect[key])} |")

    lines.append("")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main(argv: "list[str] | None" = None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate the data-testid catalog for system-test authors."
    )
    parser.add_argument(
        "--stdout",
        action="store_true",
        help="print the catalog to stdout instead of writing the file.",
    )
    args = parser.parse_args(argv)

    buckets = collect()
    content = render(buckets, classify_templates(buckets))

    if args.stdout:
        sys.stdout.write(content)
        return 0

    # Force LF newlines so regenerating on Windows (e.g. from the autoformat
    # hook, #1084) does not rewrite the file with CRLF and create a spurious
    # diff — the repo normalizes the catalog to LF via .gitattributes anyway.
    with open(CATALOG_PATH, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(content)
    print(f"Wrote {CATALOG_PATH.relative_to(REPO_ROOT).as_posix()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
