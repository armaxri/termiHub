"""Bind the system-test harness's UI-copy and store-key literals to the app (#7310).

``check-testid-drift.py`` binds the harness's ``data-testid`` selectors to
``app/src/**``. Two more kinds of literal tie the harness to the app, and until now
nothing checked them before a merge:

* **UI copy** — a string the harness compares with *rendered text*
  (``driver.get_text(...) == "failed after 2 tries"``). When the app's wording
  changes on purpose, the harness goes red in a later nightly, never in the PR
  that changed it (four such episodes in six days).
* **Store keys** — ``driver.get_state("<key>")`` names a field of the app store.
  A renamed or removed field resolves to nothing at run time only.

Both checks are **static**: no app build, no Docker, stdlib only.
``check-testid-drift.py`` runs them with the test-id check.

Copy
----
A *text source* is ``<driver>.get_text(...)``, ``<driver>.get_attribute(x, a)``
with ``a`` one of :data:`TEXT_ATTRIBUTES`, a harness function that returns one
of those (found by name, to a fixpoint), or a local variable assigned from one.
A string literal is a *copy reference* when it is compared with a text source:
``==`` / ``!=`` / ``in`` / ``not in``, ``.startswith`` / ``.endswith``, also via
a module- or class-level constant, a tuple of literals, or the static parts of
an f-string.

A copy reference is **bound** when the app can render it. In order:

1. the literal, with whitespace collapsed, occurs in a non-test source of the
   app (``app/src/**`` TypeScript, and the Rust of ``src-tauri``, ``core`` and
   ``agent``, whose messages the UI shows); comments do not count;
2. it matches a message *template* of the app: a string with ``{name}`` or
   ``${expr}`` placeholders, such as the catalog's ``"To save: {list}."``;
3. it is counted copy: ``"3 items"`` where the source reads ``{count} items``
   (each number stands where the source has a placeholder);
4. for copy the app builds from parts, every piece of it between digits and
   punctuation breaks is a phrase (two words, or one long word) that occurs
   there. Single common words bind nothing.

Text the app does not own (a name the test typed, a shell's output) is marked::

    assert "refused" in self.driver.get_text(ERR)  # unbound: sshd's own message
    WORKSPACE = "Morning layout"  # unbound: the name this test gives its workspace

The marker sits on the line of the literal, or on the line that defines the
constant it is compared through. ``# unbound: <reason>`` needs a reason. A
marker that exempts nothing is itself reported, so markers cannot pile up.

Store keys
----------
The first segment of every ``get_state("<path>")`` literal (and of the static
head of an f-string path) must be a member of ``AppState``: the members of the
slice interfaces it extends, its own members, and the composed-layout fields
the test bridge adds (``ComposedLayoutState``). The same ``# unbound:`` marker
exempts a path that is meant not to resolve.

Requires Python 3.9+ (standard library only). No ``from __future__ import
annotations`` here: ``check-testid-drift.py`` loads this file by path, outside
``sys.modules``, where a dataclass cannot resolve string annotations.
"""

import ast
import io
import re
import tokenize
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Iterator, Optional

#: Attributes whose value is user-facing copy. `data-tooltip` holds a status-bar
#: item's shared-Tooltip text (#8716), which replaced its native `title`.
TEXT_ATTRIBUTES = frozenset(
    {"aria-label", "title", "data-tooltip", "placeholder", "aria-description", "alt"}
)

#: ``# unbound: <reason>`` on the line of a literal.
MARKER = re.compile(r"#\s*unbound:\s*(.*)$")

#: A literal is copy-shaped when it has a word of three letters.
_COPY_SHAPE = re.compile(r"[A-Za-z]{3}")

#: Pieces of built copy are split at digits and at the punctuation that
#: interpolation usually sits next to.
_PIECE_BREAK = re.compile(r"[0-9]+|[\"'`(){}\[\]:;,/]|\s[-–—]\s|\.\.\.|…")

_TEST_FILE = re.compile(r"\.(test|spec)\.[tj]sx?$")
_SOURCE_SUFFIXES = {".ts", ".tsx"}

#: Rust crates whose messages reach the UI, relative to the repository root.
BACKEND_DIRS = ("app/src-tauri/src", "crates/core/src", "crates/agent/src")

_ENTITIES = {"&apos;": "'", "&quot;": '"', "&amp;": "&", "&lt;": "<", "&gt;": ">", "&nbsp;": " "}

#: ``/* */`` blocks and ``//`` comments (not the ``//`` of a URL).
_CODE_COMMENT = re.compile(r"/\*.*?\*/|(?<![:\w\"'`/])//[^\n]*", re.S)

#: A string continued with ``" +`` on the next line reads as one sentence.
_CONCAT = re.compile(r"[\"'`]\s*\+\s*[\"'`]")

_QUOTED = re.compile(
    r"\"((?:[^\"\\\n]|\\.)*)\"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`", re.S
)
_PLACEHOLDER = re.compile(r"\$\{[^{}]*\}|\{[A-Za-z_][\w.]*\}")

#: A template must keep this much static text, or it would match anything.
_MIN_TEMPLATE_STATIC = 8


def _norm(text: str) -> str:
    return " ".join(text.split())


# ── App side: copy ───────────────────────────────────────────────────────────


def iter_app_sources(src_dir: Path) -> Iterator[Path]:
    """The non-test TypeScript sources under ``app/src/``."""
    for path in sorted(src_dir.rglob("*")):
        if path.suffix not in _SOURCE_SUFFIXES or not path.is_file():
            continue
        rel = path.relative_to(src_dir).as_posix()
        if _TEST_FILE.search(rel) or rel.startswith("test/"):
            continue
        if rel.startswith("types/generated/") or rel.startswith("testbridge/"):
            continue
        yield path


def iter_backend_sources(repo_root: Path) -> Iterator[Path]:
    """The non-test Rust sources of the crates in :data:`BACKEND_DIRS`."""
    for directory in BACKEND_DIRS:
        base = repo_root / directory
        if not base.is_dir():
            continue
        for path in sorted(base.rglob("*.rs")):
            name = path.name
            if name.endswith("_tests.rs") or name.startswith("tests_") or name == "tests.rs":
                continue
            if {"tests", "testdata"} & set(path.relative_to(base).parts):
                continue
            yield path


def strip_comments(text: str) -> str:
    return _CODE_COMMENT.sub(" ", text)


def copy_corpus(texts: Iterable[str]) -> str:
    """One whitespace-normalised haystack of everything the app can render."""
    parts = []
    for text in texts:
        text = strip_comments(text)
        for entity, char in _ENTITIES.items():
            text = text.replace(entity, char)
        parts.append(_norm(_CONCAT.sub("", text)))
    return "\n".join(parts)


def copy_templates(texts: Iterable[str]) -> list:
    """A regex per app string that has ``{name}`` / ``${expr}`` placeholders."""
    patterns: dict = {}
    for text in texts:
        text = _CONCAT.sub("", strip_comments(text))
        for match in _QUOTED.finditer(text):
            body = next(group for group in match.groups() if group is not None)
            if not _PLACEHOLDER.search(body):
                continue
            static = _PLACEHOLDER.split(_norm(body))
            if sum(len(part.strip()) for part in static) < _MIN_TEMPLATE_STATIC:
                continue
            if not any(_COPY_SHAPE.search(part) for part in static):
                continue
            source = ".+?".join(re.escape(part) for part in static)
            if source not in patterns:
                patterns[source] = re.compile(source, re.S)
    return list(patterns.values())


@dataclass
class AppCopy:
    """What the app can render: the haystack and its message templates."""

    corpus: str
    templates: list = field(default_factory=list)
    _lowered: Optional[str] = None

    def lowered(self) -> str:
        if self._lowered is None:
            self._lowered = self.corpus.lower()
        return self._lowered

    @classmethod
    def from_texts(cls, texts: Iterable[str]) -> "AppCopy":
        texts = list(texts)
        return cls(copy_corpus(texts), copy_templates(texts))


def load_app_copy(repo_root: Path) -> AppCopy:
    paths = [*iter_app_sources(repo_root / "app" / "src"), *iter_backend_sources(repo_root)]
    return AppCopy.from_texts(p.read_text(encoding="utf-8") for p in paths)


def copy_pieces(literal: str) -> list:
    """The pieces of ``literal`` that must each occur in the app's sources."""
    pieces = [_norm(p) for p in _PIECE_BREAK.split(literal)]
    return [p for p in pieces if _COPY_SHAPE.search(p)]


def is_bound_copy(literal: str, app: AppCopy, folded: bool = False) -> bool:
    """True when the app's sources can render ``literal``.

    ``folded``: the harness lower- or upper-cased the text before comparing, so
    case is not part of the contract.
    """
    text = _norm(literal)
    if folded:
        return text.lower() in app.lowered()
    if text in app.corpus:
        return True
    if any(template.search(text) for template in app.templates):
        return True
    if _counted_copy(text, app.corpus):
        return True
    pieces = copy_pieces(literal)
    # An unsplit literal is the whole text again (rule 1 already said no). Each
    # piece must be a phrase: single words ("failed", "attempt") occur somewhere
    # in any app, so they would bind a sentence the app never renders.
    return (
        bool(pieces)
        and pieces != [text]
        and all(_is_phrase(piece) and piece in app.corpus for piece in pieces)
    )


def _counted_copy(text: str, corpus: str) -> bool:
    """``"3 items"`` is bound by a source that reads ``{count} items``.

    Each number of the literal must stand where the source has a placeholder
    (``${n}`` in a template literal, ``{n}`` in JSX or a catalog message).
    """
    parts = re.split(r"[0-9]+", text)
    if len(parts) < 2 or not any(_COPY_SHAPE.search(part) for part in parts):
        return False
    pattern = r"\$?\{[^{}]*\}".join(re.escape(part) for part in parts)
    return re.search(pattern, corpus) is not None


def _is_phrase(piece: str) -> bool:
    """Two words, or one long enough to be specific."""
    return " " in piece or len(piece) >= 10


# ── App side: store keys ─────────────────────────────────────────────────────

_MEMBER = re.compile(r"^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\s*(?:\?\s*)?[:(<]")

#: The interfaces whose members ``getState`` serves (app/src/testbridge/TestBridge.tsx).
STATE_ROOTS = ("AppState", "ComposedLayoutState")


def _interface(text: str, name: str) -> Optional[tuple]:
    """``(extends, body)`` of ``interface <name>`` in ``text``, else ``None``."""
    m = re.search(rf"\binterface\s+{re.escape(name)}\b([^{{]*)\{{", text)
    if m is None:
        return None
    extends = [
        e.strip().split("<", 1)[0]
        for e in m.group(1).replace("extends", "", 1).split(",")
        if e.strip()
    ]
    depth, i = 1, m.end()
    while i < len(text) and depth:
        depth += {"{": 1, "}": -1}.get(text[i], 0)
        i += 1
    return extends, text[m.end() : i - 1]


def _members(body: str) -> set:
    """The member names declared at the top level of an interface body."""
    names: set = set()
    depth = 0
    at_member_start = True
    for line in body.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if depth == 0 and at_member_start:
            m = _MEMBER.match(line)
            if m:
                names.add(m.group(1))
        for ch in line:
            if ch in "{([":
                depth += 1
            elif ch in "})]":
                depth -= 1
        # A member ends with `;` or `,`; a wrapped type continues it.
        at_member_start = depth == 0 and stripped.endswith((";", ","))
    return names


def store_keys(sources: dict, roots: Iterable[str]) -> tuple:
    """Members of the ``roots`` interfaces and of everything they extend.

    ``sources`` maps a file name to its text. Returns ``(keys, unresolved)``,
    where ``unresolved`` names the interfaces no source declares.
    """
    stripped = [strip_comments(text) for text in sources.values()]
    keys: set = set()
    unresolved: list = []
    seen: set = set()
    todo = list(roots)
    while todo:
        name = todo.pop()
        if name in seen:
            continue
        seen.add(name)
        found = None
        for text in stripped:
            found = _interface(text, name)
            if found is not None:
                break
        if found is None:
            unresolved.append(name)
            continue
        extends, body = found
        keys |= _members(body)
        todo.extend(extends)
    return keys, sorted(unresolved)


def load_store_keys(src_dir: Path) -> tuple:
    sources = {
        p.relative_to(src_dir).as_posix(): p.read_text(encoding="utf-8")
        for p in iter_app_sources(src_dir)
        if p.relative_to(src_dir).parts[0] == "store"
    }
    return store_keys(sources, STATE_ROOTS)


# ── Harness side ─────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Reference:
    """One literal of the harness that names something in the app."""

    #: "copy", "copy-folded" (the text was lower- or upper-cased first) or "state"
    kind: str
    value: str
    path: str
    line: int
    #: where the literal is written, when it is compared through a constant
    defined: int = 0


@dataclass
class FileScan:
    references: list = field(default_factory=list)
    #: line -> reason of every ``# unbound:`` marker in the file
    markers: dict = field(default_factory=dict)


def marker_lines(source: str) -> dict:
    """``{line: reason}`` for every ``# unbound: <reason>`` comment."""
    found: dict = {}
    try:
        for token in tokenize.generate_tokens(io.StringIO(source).readline):
            if token.type == tokenize.COMMENT:
                m = MARKER.search(token.string)
                if m:
                    found[token.start[0]] = m.group(1).strip()
    except (tokenize.TokenError, IndentationError):
        pass
    return found


def _call_name(node: ast.AST) -> Optional[str]:
    if not isinstance(node, ast.Call):
        return None
    if isinstance(node.func, ast.Attribute):
        return node.func.attr
    if isinstance(node.func, ast.Name):
        return node.func.id
    return None


def _is_text_call(node: ast.AST, text_functions: frozenset) -> bool:
    name = _call_name(node)
    if name is None:
        return False
    if name == "get_text":
        return True
    if name == "get_attribute":
        attr = node.args[1] if len(node.args) > 1 else None
        return (
            isinstance(attr, ast.Constant)
            and isinstance(attr.value, str)
            and attr.value in TEXT_ATTRIBUTES
        )
    return name in text_functions


#: String methods that keep rendered text rendered text.
_TEXT_METHODS = frozenset({"strip", "lstrip", "rstrip", "lower", "upper", "casefold"})


def _returns_text(node: ast.AST, known: frozenset) -> bool:
    """True when ``node`` *is* rendered text, not a verdict computed from it."""
    if _is_text_call(node, known):
        return True
    if isinstance(node, ast.IfExp):
        return _returns_text(node.body, known) or _returns_text(node.orelse, known)
    if isinstance(node, ast.BoolOp) and isinstance(node.op, ast.Or):  # get_text(x) or ""
        return _returns_text(node.values[0], known)
    if (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr in _TEXT_METHODS
    ):
        return _returns_text(node.func.value, known)
    return False


def text_function_names(trees: Iterable[ast.AST]) -> frozenset:
    """Names of harness functions that return rendered text, to a fixpoint."""
    functions = [
        node
        for tree in trees
        for node in ast.walk(tree)
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        and not node.name.startswith("test")
    ]
    names: set = set()
    changed = True
    while changed:
        changed = False
        known = frozenset(names)
        for fn in functions:
            if fn.name in names:
                continue
            if any(
                isinstance(sub, ast.Return)
                and sub.value is not None
                and _returns_text(sub.value, known)
                for sub in ast.walk(fn)
            ):
                names.add(fn.name)
                changed = True
    return frozenset(names)


def _const_strings(tree: ast.AST) -> dict:
    """``NAME = "literal"`` at module or class level: name -> (value, line)."""
    const: dict = {}
    scopes = [tree] + [n for n in ast.walk(tree) if isinstance(n, ast.ClassDef)]
    for scope in scopes:
        for node in getattr(scope, "body", []):
            targets, value = [], None
            if isinstance(node, ast.Assign):
                targets, value = node.targets, node.value
            elif isinstance(node, ast.AnnAssign):
                targets, value = [node.target], node.value
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                for target in targets:
                    if isinstance(target, ast.Name):
                        const[target.id] = (value.value, value.lineno)
    return const


def _literals(node: ast.AST, const: dict) -> list:
    """The string literals ``node`` stands for: (value, line, definition line)."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return [(node.value, node.lineno, node.lineno)]
    name = None
    if isinstance(node, ast.Name):
        name = node.id
    elif isinstance(node, ast.Attribute):
        name = node.attr
    if name is not None and name in const:
        value, defined = const[name]
        return [(value, node.lineno, defined)]
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        return [lit for element in node.elts for lit in _literals(element, const)]
    if isinstance(node, ast.JoinedStr):
        return [
            (part.value, part.lineno, part.lineno)
            for part in node.values
            if isinstance(part, ast.Constant) and isinstance(part.value, str)
        ]
    return []


def _scopes(tree: ast.AST) -> Iterator[ast.AST]:
    """The module and every function: the units a local variable lives in."""
    yield tree
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            yield node


def _walk_scope(scope: ast.AST) -> Iterator[ast.AST]:
    """``ast.walk`` that stays in ``scope``: it does not enter nested functions."""
    todo = list(ast.iter_child_nodes(scope))
    while todo:
        node = todo.pop()
        yield node
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            todo.extend(ast.iter_child_nodes(node))


def _tainted_names(scope: ast.AST, text_functions: frozenset) -> set:
    """Local names assigned from rendered text in ``scope``."""
    tainted: set = set()
    changed = True
    while changed:
        changed = False
        for node in _walk_scope(scope):
            targets, value = [], None
            if isinstance(node, ast.Assign):
                targets, value = node.targets, node.value
            elif isinstance(node, ast.AnnAssign):
                targets, value = [node.target], node.value
            elif isinstance(node, ast.NamedExpr):
                targets, value = [node.target], node.value
            if value is None:
                continue
            from_text = _returns_text(value, text_functions) or (
                isinstance(value, ast.Name) and value.id in tainted
            )
            if not from_text:
                continue
            for target in targets:
                if isinstance(target, ast.Name) and target.id not in tainted:
                    tainted.add(target.id)
                    changed = True
    return tainted


def _is_text(node: ast.AST, text_functions: frozenset, tainted: set) -> bool:
    """True when ``node`` evaluates to rendered text (or text run through a
    string method)."""
    if isinstance(node, ast.Name):
        return node.id in tainted
    if _returns_text(node, text_functions):
        return True
    if (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr in _TEXT_METHODS
    ):
        return _is_text(node.func.value, text_functions, tainted)
    return False


def _case_folded(node: ast.AST) -> bool:
    """True when ``node`` lower- or upper-cases the text it reads."""
    return any(
        isinstance(sub, ast.Call)
        and isinstance(sub.func, ast.Attribute)
        and sub.func.attr in {"lower", "upper", "casefold"}
        for sub in ast.walk(node)
    )


def scan_file(source: str, path: str, text_functions: frozenset) -> FileScan:
    """Collect the copy and state references of one harness file."""
    tree = ast.parse(source, filename=path)
    const = _const_strings(tree)
    scan = FileScan(markers=marker_lines(source))
    seen: set = set()

    def add(kind: str, value: str, line: int, defined: int) -> None:
        key = (kind, value, line)
        if key not in seen:
            seen.add(key)
            scan.references.append(Reference(kind, value, path, line, defined))

    def add_copy(node: ast.AST, folded: bool = False) -> None:
        for value, line, defined in _literals(node, const):
            if _COPY_SHAPE.search(value):
                add("copy-folded" if folded else "copy", value, line, defined)

    for scope in _scopes(tree):
        tainted = _tainted_names(scope, text_functions)
        for node in _walk_scope(scope):
            if isinstance(node, ast.Compare):
                if not any(
                    isinstance(op, (ast.Eq, ast.NotEq, ast.In, ast.NotIn)) for op in node.ops
                ):
                    continue
                operands = [node.left, *node.comparators]
                text = [_is_text(operand, text_functions, tainted) for operand in operands]
                if any(text):
                    folded = any(
                        is_text and _case_folded(operand) for operand, is_text in zip(operands, text)
                    )
                    for operand, is_text in zip(operands, text):
                        if not is_text:
                            add_copy(operand, folded)
            elif (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr in {"startswith", "endswith"}
                and node.args
                and _is_text(node.func.value, text_functions, tainted)
            ):
                add_copy(node.args[0])

    for node in ast.walk(tree):
        if _call_name(node) != "get_state" or not isinstance(node.func, ast.Attribute):
            continue
        if not node.args:
            continue
        arg = node.args[0]
        if isinstance(arg, ast.JoinedStr):
            head = arg.values[0] if arg.values else None
            if isinstance(head, ast.Constant) and isinstance(head.value, str) and "." in head.value:
                add("state", head.value.split(".", 1)[0], arg.lineno, arg.lineno)
            continue
        for value, line, defined in _literals(arg, const):
            if value:
                add("state", value.split(".", 1)[0], line, defined)
    scan.references.sort(key=lambda ref: (ref.line, ref.kind, ref.value))
    return scan


def scan_harness(files: dict) -> dict:
    """``{path: FileScan}`` for ``{path: source}``."""
    trees = [ast.parse(source, filename=path) for path, source in files.items()]
    text_functions = text_function_names(trees)
    return {path: scan_file(source, path, text_functions) for path, source in files.items()}


# ── Verdict ──────────────────────────────────────────────────────────────────


@dataclass
class Report:
    copy_refs: int = 0
    state_refs: int = 0
    exempt: int = 0
    unbound_copy: list = field(default_factory=list)
    unbound_state: list = field(default_factory=list)
    #: ``(path, line, problem)`` for a marker with no reason or nothing to exempt
    bad_markers: list = field(default_factory=list)
    unresolved_interfaces: list = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not (
            self.unbound_copy
            or self.unbound_state
            or self.bad_markers
            or self.unresolved_interfaces
        )


def evaluate(scans: dict, app: AppCopy, keys: set, unresolved: Iterable[str] = ()) -> Report:
    """Judge every reference; pure."""
    report = Report(unresolved_interfaces=list(unresolved))
    for path in sorted(scans):
        scan = scans[path]
        used: set = set()
        for ref in scan.references:
            if ref.kind.startswith("copy"):
                report.copy_refs += 1
                bound = is_bound_copy(ref.value, app, folded=ref.kind == "copy-folded")
            else:
                report.state_refs += 1
                bound = ref.value in keys
            if bound:
                continue
            marked = [line for line in (ref.line, ref.defined) if line in scan.markers]
            if marked:
                used.update(marked)
                report.exempt += 1
                continue
            (report.unbound_state if ref.kind == "state" else report.unbound_copy).append(ref)
        for line, reason in sorted(scan.markers.items()):
            if not reason:
                report.bad_markers.append((path, line, "needs a reason after `# unbound:`"))
            elif line not in used:
                report.bad_markers.append(
                    (path, line, "exempts no unbound literal; remove the marker")
                )
    return report


def format_report(report: Report) -> list:
    """The lines to print for a failing report."""
    lines: list = []
    if report.unresolved_interfaces:
        lines.append(
            "Cannot read the app store's shape: no `interface "
            + "`, `interface ".join(report.unresolved_interfaces)
            + "` under app/src/store/. Update STATE_ROOTS in scripts/internal/harness_binding.py."
        )
    if report.unbound_copy:
        lines.append(
            f"{len(report.unbound_copy)} harness literal(s) are compared with rendered text "
            "but the app cannot render them:"
        )
        for ref in report.unbound_copy:
            lines.append(f"  {ref.path}:{ref.line}: {ref.value!r}")
        lines.append(
            "  The app's wording changed, or the harness has a typo: update the literal. If "
            "the text is not the app's (a name the test typed, a server's message), mark the "
            "line with `# unbound: <reason>`."
        )
    if report.unbound_state:
        lines.append(
            f"{len(report.unbound_state)} get_state() path(s) name no field of the app store:"
        )
        for ref in report.unbound_state:
            lines.append(f"  {ref.path}:{ref.line}: {ref.value!r}")
        lines.append(
            "  The field was renamed or removed (app/src/store/slices/): update the path, or mark "
            "a path that is meant not to resolve with `# unbound: <reason>`."
        )
    for path, line, problem in report.bad_markers:
        lines.append(f"  {path}:{line}: `# unbound:` {problem}")
    return lines
