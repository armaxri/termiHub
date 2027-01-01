"""Static check: every ``self.<name>(...)`` a system test class reaches resolves (#6690, #10010).

A product-run suite is a class built from UI mixins (``TerminalUi``,
``TabsUi``, ...). When a step calls a helper from a mixin the class does not
inherit, it fails with ``AttributeError`` before it reaches the app. The
product run is hand-triggered, so CI never runs those steps and the gap ships.

:func:`missing_self_calls` closes that gap without an app. Starting from the
methods a test class (and any base in the same test file) defines, it parses each method's source, collects
the ``self.<name>(...)`` calls and resolves every name against the class (its
whole MRO, statically). A resolved method that lives in this repository is
followed in turn, so a mixin helper that calls a helper of another mixin
(``LayoutUi.set_sidebar_visible`` -> ``TerminalUi.ensure_terminal``) is
checked against the concrete class too.

A call guarded by ``hasattr(self, "<name>")`` or ``getattr(self, "<name>", ...)``
in the same function is optional by design and not reported. A ``staticmethod``
has no ``self`` and is not scanned.
"""

from __future__ import annotations

import ast
import inspect
import textwrap
from dataclasses import dataclass
from typing import Any, Callable, Iterable, Optional

#: Modules whose functions are followed (the harness and the test files).
_FOLLOW_PREFIXES = ("termihub_harness", "test_", "tests.")


@dataclass(frozen=True)
class MissingCall:
    """A ``self.<name>(...)`` call that the class does not resolve."""

    cls: str
    name: str
    caller: str
    line: int

    def __str__(self) -> str:
        return (
            f"{self.cls}: self.{self.name}() in {self.caller} (line {self.line}) "
            f"resolves to nothing; add the mixin that defines it"
        )


def _function_of(attr: Any) -> Optional[Callable[..., Any]]:
    """The function whose first parameter is the instance or class, if any.

    A ``staticmethod`` has no ``self``: its first parameter is an ordinary
    argument (``text``, ``driver``, ``agent``), so ``arg.count()`` in its body is
    not a call on the suite and the body is not scanned.
    """
    if isinstance(attr, staticmethod):
        return None
    if isinstance(attr, classmethod):
        return attr.__func__
    if isinstance(attr, property):
        return attr.fget
    if inspect.isfunction(attr):
        return attr
    return None


def _followed(func: Callable[..., Any]) -> bool:
    module = getattr(func, "__module__", "") or ""
    return module.startswith(_FOLLOW_PREFIXES)


def _guarded_names(tree: ast.AST, self_name: str) -> set[str]:
    """Names probed with ``hasattr(self, "x")`` / ``getattr(self, "x", ...)``."""
    names: set[str] = set()
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id in ("hasattr", "getattr")
            and len(node.args) >= 2
            and isinstance(node.args[0], ast.Name)
            and node.args[0].id == self_name
            and isinstance(node.args[1], ast.Constant)
            and isinstance(node.args[1].value, str)
        ):
            names.add(node.args[1].value)
    return names


def _walk_skipping_classes(node: ast.AST) -> Iterable[ast.AST]:
    """``ast.walk`` that does not descend into nested classes (their ``self`` differs)."""
    stack = list(ast.iter_child_nodes(node))
    while stack:
        child = stack.pop()
        if isinstance(child, ast.ClassDef):
            continue
        yield child
        stack.extend(ast.iter_child_nodes(child))


def self_calls(func: Callable[..., Any]) -> list[tuple[str, int]]:
    """``(name, line)`` of every unguarded ``self.<name>(...)`` call in ``func``."""
    try:
        source, first_line = inspect.getsourcelines(func)
    except (OSError, TypeError):
        return []
    tree = ast.parse(textwrap.dedent("".join(source)))
    defs = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    if not defs or not defs[0].args.args:
        return []
    fn = defs[0]
    self_name = fn.args.args[0].arg
    guarded = _guarded_names(fn, self_name)
    calls = []
    for node in _walk_skipping_classes(fn):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == self_name
            and node.func.attr not in guarded
        ):
            calls.append((node.func.attr, first_line + node.lineno - 1))
    return calls


def missing_self_calls(cls: type) -> list[MissingCall]:
    """Every ``self.<name>(...)`` reachable from ``cls``'s own methods that ``cls`` lacks."""
    missing: list[MissingCall] = []
    seen: set[Any] = set()
    queue: list[Callable[..., Any]] = []
    for klass in cls.__mro__:
        if klass.__module__ != cls.__module__:
            continue
        for attr in vars(klass).values():
            func = _function_of(attr)
            if func is not None:
                queue.append(func)
    while queue:
        func = queue.pop()
        if func in seen:
            continue
        seen.add(func)
        for name, line in self_calls(func):
            try:
                attr = inspect.getattr_static(cls, name)
            except AttributeError:
                missing.append(MissingCall(cls.__name__, name, func.__qualname__, line))
                continue
            target = _function_of(attr)
            if target is not None and _followed(target):
                queue.append(target)
    return sorted(set(missing), key=lambda m: (m.name, m.caller, m.line))
