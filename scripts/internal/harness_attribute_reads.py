"""Bind the harness's attribute reads to the element that carries the testid (#8794).

``check-testid-drift.py`` proves a harness testid is still rendered somewhere in
``app/src/**``. It cannot see *which attributes* that element sets. When
#8716 moved the status-bar tooltips from a native ``title=`` to
``StatusBarTip``, which leaves the text on ``data-tooltip``, the harness kept
reading ``get_attribute("portable-badge", "title")``, got ``''``, and only the
nightly noticed (#8780).

This check is **static**: no app build, no Docker, stdlib only.
``check-testid-drift.py`` runs it with the test-id check.

Harness side
------------
A *read* is ``<driver>.get_attribute(<testid>, "<attr>")`` where both arguments
are string literals, or module- or class-level string constants. A read with a
computed testid (an f-string, a variable) names no single element and is
skipped.

App side
--------
Every JSX opening tag in ``app/src/**`` (tests excluded) that carries a literal
``data-testid`` or ``testId`` is an *element* of that testid. Its attributes are
the props written on the tag, in their DOM spelling (``className`` is
``class``). Two kinds of component add attributes to an element they wrap:

* a known *wrapper* (:data:`WRAPPER_ATTRIBUTES`) puts its attributes on its one
  child: ``<StatusBarTip>`` adds ``data-tooltip``;
* an ``asChild`` component (Radix ``Slot``) merges its own props into its child,
  and Radix adds state attributes (``aria-*``, ``data-*``, ``role``, ...), so
  those count as set there.

Verdict
-------
A read is **unset** when every element of its testid is decided and none sets
the attribute. An element is *undecided*, and the read passes, when the tag
spreads props (``{...rest}``), or is a component that is neither given the
attribute nor known to set it: the component may render it itself. A testid
with no literal element (only a glob or ``setAttribute``) is also undecided.

A read the check cannot see through is marked on its line::

    title = self.driver.get_attribute(BADGE, "title")  # attr-unbound: set by the OS

``# attr-unbound: <reason>`` needs a reason, and a marker that exempts nothing
is itself reported, as for ``# unbound:`` in ``harness_binding.py``. A read
already fixed on a branch that has not landed goes in :data:`ALLOWED_UNSET`.

Requires Python 3.9+ (standard library only). No ``from __future__ import
annotations``: ``check-testid-drift.py`` loads this file by path.
"""

import ast
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Iterator, Optional

#: ``# attr-unbound: <reason>`` on a line of the read.
MARKER = re.compile(r"#\s*attr-unbound:\s*(.*)$")

#: Components that put attributes on their one child element (cloneElement).
#: ``StatusBarTip`` leaves a text tooltip on the child as ``data-tooltip``
#: (#8716); it never sets ``title``.
WRAPPER_ATTRIBUTES = {"StatusBarTip": frozenset({"data-tooltip"})}

#: Reads fixed on a branch that has not landed yet, so develop stays green
#: meanwhile: ``(harness path, testid, attribute) -> why``. An entry that
#: exempts nothing is printed as a note, not a failure, so the fix can land
#: before the entry is removed.
ALLOWED_UNSET = {
    ("tests/system/tests/test_portable_mode.py", "portable-badge", "title"): (
        "#8780 reads data-tooltip, the StatusBarTip text (#8716)"
    ),
}

#: Attributes a Radix ``asChild`` parent may add to its child on its own.
_ASCHILD_ADDED = re.compile(r"^(aria-.*|data-.*|role|id|type|tabindex|disabled|dir)$")

#: JSX prop name -> DOM attribute name, where they differ beyond case.
_DOM_NAME = {
    "classname": "class",
    "htmlfor": "for",
    "defaultvalue": "value",
    "defaultchecked": "checked",
}

#: Props that never reach the DOM.
_NOT_DOM = frozenset({"key", "ref", "children", "aschild"})

_TEST_FILE = re.compile(r"\.(test|spec)\.[tj]sx?$")
_TAG_NAME = re.compile(r"[A-Za-z][\w.]*")
_ATTR_NAME = re.compile(r"[A-Za-z_$][\w$:-]*")
_TESTID_PROPS = frozenset({"data-testid", "testId"})
_OTHER_TESTID_PROP = re.compile(r"[a-z][A-Za-z]*TestId$")


def dom_name(prop: str) -> str:
    """The DOM attribute a JSX prop renders as (``className`` -> ``class``)."""
    lowered = prop.lower()
    return _DOM_NAME.get(lowered, lowered)


# ── App side: JSX opening tags ───────────────────────────────────────────────


@dataclass
class Tag:
    """One parsed JSX opening tag."""

    name: str
    start: int
    end: int
    self_closing: bool
    #: prop name -> literal string value, or ``None`` for an expression
    props: dict
    spread: bool

    @property
    def intrinsic(self) -> bool:
        return self.name[:1].islower() and "." not in self.name


def _skip_string(text: str, i: int) -> int:
    """Index after the quoted string that starts at ``text[i]``."""
    quote = text[i]
    i += 1
    while i < len(text):
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if quote == "`" and text.startswith("${", i):
            i = _skip_braced(text, i + 1)
            continue
        if ch == quote:
            return i + 1
        if ch == "\n" and quote != "`":
            return -1
        i += 1
    return -1


def _skip_braced(text: str, i: int) -> int:
    """Index after the ``{...}`` block that starts at ``text[i]``, or -1."""
    depth = 0
    while 0 <= i < len(text):
        ch = text[i]
        if text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = len(text) if end < 0 else end + 2
            continue
        if text.startswith("//", i) and (i == 0 or text[i - 1] in " \t\n{(,;"):
            end = text.find("\n", i)
            i = len(text) if end < 0 else end
            continue
        if ch in "\"'`":
            end = _skip_string(text, i)
            # An apostrophe in JSX text (``<p>Don't</p>``) opens no string.
            i = end if end >= 0 else i + 1
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return -1


def _literal_value(expr: str) -> Optional[str]:
    """The string a ``{"x"}`` / ``{`x`}`` attribute value stands for, if literal."""
    inner = expr[1:-1].strip()
    if len(inner) >= 2 and inner[0] == inner[-1] and inner[0] in "\"'`":
        body = inner[1:-1]
        if inner[0] == "`" and "${" in body:
            return None
        if inner[0] not in body:
            return body
    return None


def parse_tag(text: str, i: int) -> Optional[Tag]:
    """Parse the JSX opening tag at ``text[i] == "<"``; ``None`` if it is not one."""
    m = _TAG_NAME.match(text, i + 1)
    if not m:
        return None
    name = m.group()
    j = m.end()
    props: dict = {}
    spread = False
    while j < len(text):
        while j < len(text) and text[j].isspace():
            j += 1
        if text.startswith("/>", j):
            return Tag(name, i, j + 2, True, props, spread)
        if text.startswith(">", j):
            return Tag(name, i, j + 1, False, props, spread)
        if text.startswith("{", j):
            end = _skip_braced(text, j)
            if end < 0 or not text[j + 1 : end].lstrip().startswith("..."):
                return None
            spread = True
            j = end
            continue
        a = _ATTR_NAME.match(text, j)
        if not a:
            return None
        attr = a.group()
        j = a.end()
        k = j
        while k < len(text) and text[k].isspace():
            k += 1
        if not text.startswith("=", k):
            props[attr] = None
            continue
        k += 1
        while k < len(text) and text[k].isspace():
            k += 1
        if k < len(text) and text[k] in "\"'":
            end = _skip_string(text, k)
            if end < 0:
                return None
            props[attr] = text[k + 1 : end - 1]
        elif text.startswith("{", k):
            end = _skip_braced(text, k)
            if end < 0:
                return None
            props[attr] = _literal_value(text[k:end])
        else:
            return None
        j = end
    return None


def iter_tags(text: str) -> Iterator[Tag]:
    """Every JSX opening tag in ``text``, in source order (nested ones too)."""
    i = text.find("<")
    while i >= 0:
        if i + 1 < len(text) and text[i + 1].isalpha():
            tag = parse_tag(text, i)
            if tag is not None:
                yield tag
        i = text.find("<", i + 1)


@dataclass
class Element:
    """A JSX element that carries a literal testid."""

    path: str
    line: int
    tag: str
    #: DOM attributes the element is known to set
    attributes: frozenset
    #: an ``asChild`` parent may add Radix state attributes
    slotted: bool
    #: the element may set attributes this check cannot see
    undecided: bool

    def sets(self, attribute: str) -> Optional[bool]:
        """``True`` / ``False`` when decided, ``None`` when it cannot be told."""
        attribute = attribute.lower()
        if attribute in self.attributes:
            return True
        if self.slotted and _ASCHILD_ADDED.match(attribute):
            return True
        if self.undecided:
            return None
        return False


def _own_attributes(tag: Tag) -> set:
    return {dom_name(p) for p in tag.props if p.lower() not in _NOT_DOM}


def scan_elements(path: str, text: str) -> dict:
    """``{testid: [Element]}`` for one source file."""
    tags = list(iter_tags(text))
    # Attributes an enclosing wrapper or asChild parent adds, by tag start.
    added: dict = {}
    slotted: set = set()
    for index, tag in enumerate(tags):
        if tag.self_closing:
            continue
        gives = set(WRAPPER_ATTRIBUTES.get(tag.name, ()))
        as_child = "asChild" in tag.props
        if as_child:
            gives |= _own_attributes(tag) | added.get(tag.start, set())
        elif tag.start in added and tag.name in WRAPPER_ATTRIBUTES:
            gives |= added[tag.start]
        if not gives and not as_child:
            continue
        child = next(
            (t for t in tags[index + 1 :] if t.start >= tag.end),
            None,
        )
        if child is None or text[tag.end : child.start].strip():
            continue
        added.setdefault(child.start, set()).update(gives)
        if as_child or tag.start in slotted:
            slotted.add(child.start)
    found: dict = {}
    for tag in tags:
        testids = [
            v for p, v in tag.props.items() if p in _TESTID_PROPS and isinstance(v, str) and v
        ]
        others = [
            v for p, v in tag.props.items() if _OTHER_TESTID_PROP.match(p) and isinstance(v, str)
        ]
        if not testids and not others:
            continue
        line = text.count("\n", 0, tag.start) + 1
        attributes = frozenset(_own_attributes(tag) | added.get(tag.start, set()))
        own_undecided = tag.spread or not tag.intrinsic
        for value in testids:
            found.setdefault(value, []).append(
                Element(path, line, tag.name, attributes, tag.start in slotted, own_undecided)
            )
        # ``closeTestId="x"`` names an element inside the component: undecided.
        for value in others:
            found.setdefault(value, []).append(
                Element(path, line, tag.name, frozenset(), False, True)
            )
    return found


def iter_app_sources(src_dir: Path) -> Iterator[Path]:
    """The non-test TSX sources under ``app/src/``."""
    for path in sorted(src_dir.rglob("*.tsx")):
        if path.is_file() and not _TEST_FILE.search(path.name):
            yield path


def collect_elements(sources: dict) -> dict:
    """``{testid: [Element]}`` across ``{path: text}``."""
    found: dict = {}
    for path, text in sources.items():
        for testid, elements in scan_elements(path, text).items():
            found.setdefault(testid, []).extend(elements)
    return found


def load_elements(repo_root: Path) -> dict:
    """``{testid: [Element]}`` scanned from the real ``app/src/**``."""
    src = repo_root / "app" / "src"
    return collect_elements(
        {p.relative_to(repo_root).as_posix(): p.read_text(encoding="utf-8") for p in iter_app_sources(src)}
    )


# ── Harness side: get_attribute reads ────────────────────────────────────────


@dataclass
class Read:
    """One ``get_attribute(<testid>, "<attr>")`` read with literal arguments."""

    path: str
    line: int
    testid: str
    attribute: str
    #: line of the ``# attr-unbound:`` marker that exempts it, if any
    marker: Optional[int] = None


def _const_strings(tree: ast.AST) -> dict:
    const: dict = {}
    for node in ast.walk(tree):
        value = getattr(node, "value", None)
        if not (isinstance(value, ast.Constant) and isinstance(value.value, str)):
            continue
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name):
                    const[target.id] = value.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            const[node.target.id] = value.value
    return const


def _resolve(node: ast.AST, const: dict) -> Optional[str]:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name):
        return const.get(node.id)
    if isinstance(node, ast.Attribute):
        return const.get(node.attr)
    return None


def marker_lines(source: str) -> dict:
    """``{line: reason}`` for every ``# attr-unbound: <reason>`` comment."""
    found = {}
    for number, line in enumerate(source.splitlines(), start=1):
        m = MARKER.search(line)
        if m:
            found[number] = m.group(1).strip()
    return found


def scan_reads(path: str, source: str) -> list:
    """The literal ``get_attribute`` reads of one harness file."""
    tree = ast.parse(source, filename=path)
    const = _const_strings(tree)
    markers = marker_lines(source)
    reads = []
    for node in ast.walk(tree):
        if not (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "get_attribute"
            and len(node.args) >= 2
        ):
            continue
        testid = _resolve(node.args[0], const)
        attribute = _resolve(node.args[1], const)
        if not testid or not attribute:
            continue
        span = range(node.lineno, (node.end_lineno or node.lineno) + 1)
        marker = next((n for n in span if n in markers), None)
        reads.append(Read(path, node.lineno, testid, attribute, marker))
    return sorted(reads, key=lambda r: r.line)


# ── Verdict ──────────────────────────────────────────────────────────────────


@dataclass
class Report:
    reads: int = 0
    exempt: int = 0
    #: (read, [elements]) of every read no element of its testid sets
    unset: list = field(default_factory=list)
    #: (path, line, problem) of a bad ``# attr-unbound:`` marker
    bad_markers: list = field(default_factory=list)
    #: :data:`ALLOWED_UNSET` keys that exempted no read (a note, not a failure)
    stale_allowed: list = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not (self.unset or self.bad_markers)


def is_unset(read: Read, elements: Iterable[Element]) -> bool:
    """Whether every element of the read's testid is decided and none sets it."""
    elements = list(elements)
    if not elements:
        return False
    return all(e.sets(read.attribute) is False for e in elements)


def evaluate(files: dict, elements: dict, allowed: Optional[dict] = None) -> Report:
    """Check every read of ``{path: source}`` against ``{testid: [Element]}``.

    ``allowed`` defaults to :data:`ALLOWED_UNSET`.
    """
    allowed = ALLOWED_UNSET if allowed is None else allowed
    used_allowed = set()
    report = Report()
    for path, source in sorted(files.items()):
        reads = scan_reads(path, source)
        used = set()
        for read in reads:
            report.reads += 1
            unset = is_unset(read, elements.get(read.testid, ()))
            if read.marker is not None:
                used.add(read.marker)
                if unset:
                    report.exempt += 1
                    continue
                report.bad_markers.append(
                    (path, read.marker, "exempts a read the element sets; remove the marker")
                )
                continue
            key = (path, read.testid, read.attribute)
            if unset and key in allowed:
                used_allowed.add(key)
                report.exempt += 1
            elif unset:
                report.unset.append((read, elements[read.testid]))
        for line, reason in sorted(marker_lines(source).items()):
            if not reason:
                report.bad_markers.append((path, line, "needs a reason after `# attr-unbound:`"))
            elif line not in used:
                report.bad_markers.append((path, line, "is on no get_attribute read; remove it"))
    report.stale_allowed = sorted(set(allowed) - used_allowed)
    return report


def format_report(report: Report) -> list:
    lines = []
    if report.unset:
        lines.append(
            f"  {len(report.unset)} harness get_attribute() read(s) name an attribute the "
            "element with that testid never sets:"
        )
        for read, elements in report.unset:
            lines.append(f"    {read.path}:{read.line}: {read.testid!r} has no {read.attribute!r}")
            for e in elements:
                have = ", ".join(sorted(e.attributes)) or "none"
                lines.append(f"        <{e.tag}> at {e.path}:{e.line} sets: {have}")
        lines.append(
            "  Read the attribute the element sets (a StatusBarTip item keeps its text on "
            "`data-tooltip`), or mark a read this check cannot see through with "
            "`# attr-unbound: <reason>`."
        )
    for path, line, problem in report.bad_markers:
        lines.append(f"  {path}:{line}: `# attr-unbound:` {problem}")
    return lines


def format_notes(report: Report) -> list:
    """Allow-list entries that no longer exempt anything: remove them."""
    return [
        f"NOTE: ALLOWED_UNSET entry {path} {testid!r} {attribute!r} exempts nothing now; "
        "remove it from scripts/internal/harness_attribute_reads.py."
        for path, testid, attribute in report.stale_allowed
    ]
