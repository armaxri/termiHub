"""Every product-run class inherits every helper it calls (#6690).

The product run is hand-triggered, so a step that calls a helper from a mixin
its class does not inherit only fails (``AttributeError``) in a full run.
This scan runs in the normal lane and needs no app.
"""

from __future__ import annotations

import importlib.util
import inspect
import sys
from pathlib import Path

import pytest

from termihub_harness import SystemTest
from termihub_harness.product_run.mixin_calls import missing_self_calls
from termihub_harness.ui.base import HarnessMixin
from termihub_harness.ui.tabs import TabsUi
from termihub_harness.ui.terminal import TerminalUi

TESTS_DIR = Path(__file__).resolve().parent
PRODUCT_RUN_FILES = sorted(TESTS_DIR.glob("test_product_run*.py"))


def _module(path: Path):
    name = path.stem
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def _classes(path: Path) -> list[type]:
    module = _module(path)
    return [
        obj
        for obj in vars(module).values()
        if inspect.isclass(obj) and obj.__module__ == module.__name__
    ]


@pytest.mark.parametrize("path", PRODUCT_RUN_FILES, ids=lambda p: p.stem)
def test_every_product_run_class_inherits_the_helpers_it_calls(path):
    problems = [str(m) for cls in _classes(path) for m in missing_self_calls(cls)]
    assert not problems, "\n".join(problems)


# ── the guard itself ─────────────────────────────────────────────────────────
class _CallsAMissingHelper(HarnessMixin, SystemTest):
    def test_step(self):
        self.close_all_tabs()


class _InheritsIt(TabsUi, SystemTest):
    def test_step(self):
        self.close_all_tabs()


class _ReachesItThroughAMixin(TabsUi, SystemTest):
    def test_step(self):
        self._helper()

    def _helper(self):
        self.ensure_terminal()


class _GuardsTheCall(HarnessMixin, SystemTest):
    def test_step(self):
        if hasattr(self, "ensure_terminal"):
            self.ensure_terminal()


class _NestedClassHasItsOwnSelf(HarnessMixin, SystemTest):
    def test_step(self):
        class Handler:
            def go(self):
                self.not_a_harness_method()

        return Handler


class _HasIt(TerminalUi, _ReachesItThroughAMixin):
    pass


def test_the_guard_fails_on_a_helper_the_class_does_not_inherit():
    missing = missing_self_calls(_CallsAMissingHelper)
    assert [(m.name, m.caller) for m in missing] == [
        ("close_all_tabs", "_CallsAMissingHelper.test_step")
    ]
    assert "add the mixin" in str(missing[0])


def test_the_guard_passes_an_inherited_helper():
    assert missing_self_calls(_InheritsIt) == []


def test_the_guard_follows_calls_into_the_class_own_helpers():
    assert [m.name for m in missing_self_calls(_ReachesItThroughAMixin)] == ["ensure_terminal"]
    assert missing_self_calls(_HasIt) == []


def test_a_hasattr_guarded_call_is_optional():
    assert missing_self_calls(_GuardsTheCall) == []


def test_a_nested_class_self_is_not_the_suite():
    assert missing_self_calls(_NestedClassHasItsOwnSelf) == []
