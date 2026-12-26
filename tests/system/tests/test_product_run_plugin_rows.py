"""Product run: the plugin row's state and type icon say what they mean (#5931).

The live grade is hand-triggered only (``scripts/internal/product-run.sh``;
deselected without ``--product-run``). The UI review of run
``20261123T215628Z`` found the Plugins sidebar row with an unlabelled
sliders icon and a green dot with no meaning given, and the status bar's plugin
item reading ``1 · 1``. Now the row's one mark names its state (Off, Crashed,
Error, or Not running while the plugin waits for a switch or trust, #6922,
#8176; a plugin that is on shows none and its tooltip says On, #8147) and the type
icon names the plugin's type (a protocol parser shows the binary icon, not the
sliders that read as settings) as its accessible name and in the row's tooltip. The status bar item reads "1 plugin" and its tooltip adds how
many are on and that a click opens the plugin list.

One fresh profile with the fixture plugin seeded (it restarts the app).

The ``test_grade_*`` functions grade fixed inputs without an app and run in the
normal lane.
"""

from __future__ import annotations

import sys

import pytest

from termihub_harness import PluginsUi, SettingsUi, SidebarUi, SystemTest
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.plugin_rows import (
    plugin_row_label_problems,
    plugins_indicator_problems,
)

GOOD_LABEL = "1 plugin installed, 1 on — click to open the plugin list"


# ── app-free grade tests ──────────────────────────────────────────────────
def _row(mark=None, icon="Protocol parser", tip=None):
    lines = ["Probes the sandbox", icon, *([] if mark else ["On"]), "Version 1.0.0"]
    return plugin_row_label_problems(
        "row",
        mark_label=mark,
        description="\n".join(lines) if tip is None else tip,
        icon_label=icon,
    )


def test_grade_labelled_row_passes():
    assert _row() == []
    assert _row(mark="Off", icon="Terminal backend") == []
    # #8176: one the host switched off after crashes, its why after the word.
    assert _row(mark="Crashed · Switched off after 3 crashes") == []
    assert _row(mark="Error", icon="Plugin") == []
    # #6922: a plugin waiting for a switch or trust reads "Not running".
    assert _row(mark="Not running") == []
    # One blocked mark for automations and plugins, why after the word.
    assert _row(mark="Blocked · Frontend (JavaScript) plugins are switched off.") == []


def test_grade_type_said_inside_the_description_passes():
    # The row-tooltip recipe drops the type line when the description says it.
    tip = "Blocked · Off\nFixture plugin: a protocol parser + widget\nVersion 1.0.0"
    assert _row(mark="Blocked · Off", tip=tip) == []


def test_grade_enabled_row_that_does_not_say_so_fails():
    assert _row(tip="Protocol parser\nVersion 1.0.0") == [
        "row: no mark, and its tooltip does not say 'On'"
    ]


def test_grade_unknown_mark_word_fails():
    assert _row(mark="Active") == ["row: the mark reads 'Active', not a known state"]
    # #8176: the old word is no longer one.
    assert _row(mark="Disabled") == ["row: the mark reads 'Disabled', not a known state"]


def test_grade_unlabelled_icon_fails():
    problems = plugin_row_label_problems(
        "row", mark_label=None, description="On", icon_label=None
    )
    assert problems == ["row: the type icon has no accessible name"]


def test_grade_settings_named_icon_fails():
    problems = _row(icon="Settings")
    assert problems == ["row: the type icon reads 'Settings', not a plugin type"]


def test_grade_type_missing_from_tooltip_fails():
    problems = _row(tip="On\nVersion 1.0.0")
    assert problems == ["row: its tooltip does not name its type 'Protocol parser'"]


def test_grade_indicator_in_words_passes():
    assert plugins_indicator_problems(text="1 plugin", label=GOOD_LABEL, installed=1) == []
    label = "3 plugins installed, 2 on — click to open the plugin list"
    assert plugins_indicator_problems(text="3 plugins", label=label, installed=3) == []


def test_grade_cryptic_indicator_fails():
    problems = plugins_indicator_problems(text="1 · 1", label="1 · 1", installed=1)
    assert "the plugin item reads '1 · 1', not 'N plugin(s)'" in problems
    assert any("how many are on" in p for p in problems)
    assert any("what a click does" in p for p in problems)


def test_grade_indicator_wrong_count_or_plural_fails():
    label = "2 plugins installed, 1 on — click to open the plugin list"
    assert plugins_indicator_problems(text="2 plugins", label=label, installed=3) == [
        "the plugin item counts 2, but 3 are installed"
    ]
    assert plugins_indicator_problems(
        text="1 plugins",
        label="1 plugins installed, 1 on — click to open the plugin list",
        installed=1,
    ) == ["the plugin item reads '1 plugins': wrong plural"]


def test_grade_indicator_label_must_start_with_text():
    problems = plugins_indicator_problems(
        text="1 plugin", label="Plugins: 1 on — click to open the plugin list", installed=1
    )
    assert problems == [
        "the plugin item's name 'Plugins: 1 on — click to open the plugin list' "
        "does not start with '1 plugin'"
    ]


# ── live grade ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
@pytest.mark.skipif(sys.platform.startswith("win"), reason="uses POSIX paths")
class TestProductRunPluginRows(ProductRunUi, PluginsUi, SettingsUi, SidebarUi, SystemTest):
    phase = "Plugin row labels"
    request_timeout = 90.0

    def test_10_plugin_row_labels(self):
        with self.step(
            "plugin-rows.labels",
            "The plugin row's state and type icon say what they mean on hover and to a "
            "screen reader",
            expect="the Plugins sidebar: 'Sandbox Probe' on one line with a binary (0/1) "
            "icon, not sliders, and at most one mark after the name (a warning icon "
            "'Not running' while native plugins are off, #6922); hovering the name shows "
            "a tooltip naming 'Protocol parser' (#5931, #8147)",
        ):
            self.seed_sandbox_plugin()
            self.wait(lambda: self.sandbox_plugin_state() is not None, what="the seeded plugin")
            self._ensure_sidebar("plugins", "activity-bar-plugins")
            pid = self.SANDBOX_PLUGIN_ID
            self.wait(lambda: self.driver.exists(f"plugin-row-{pid}"), what="the plugin row")
            row = f"plugin-row-{pid}"
            mark = f"plugin-marker-{pid}"
            icon = f"plugin-type-icon-{pid}"
            # The one mark after the name (#8147); an enabled plugin shows none.
            mark_label = (
                self.driver.get_attribute(mark, "aria-label") if self.driver.exists(mark) else None
            )
            description = self.driver.get_attribute(row, "aria-description")
            icon_label = self.driver.get_attribute(icon, "aria-label")
            self.evidence(
                f"plugin {pid}: mark {mark_label!r}; icon {icon_label!r}; "
                f"tooltip {description!r}"
            )
            problems = plugin_row_label_problems(
                "plugin row",
                mark_label=mark_label,
                description=description,
                icon_label=icon_label,
            )
            assert not problems, problems
            assert icon_label == "Protocol parser", f"the fixture's icon reads {icon_label!r}"
            self.shot(label="plugin-row")

    def test_20_status_bar_plugin_item(self):
        with self.step(
            "plugin-rows.status-bar",
            "The status bar's plugin item reads '1 plugin' in words",
            expect="the status bar's left side: a puzzle icon and '1 plugin' (not '1 · 1'); "
            "hovering it shows '1 plugin installed, 1 on — click to open the plugin "
            "list' (#5931)",
        ):
            self.require("plugin-rows.labels")
            item = "plugins-indicator"
            self.wait(lambda: self.driver.exists(item), what="the status bar plugin item")
            plugins = self.driver.get_state("plugins") or []
            text = self.driver.get_text(item)
            label = self.driver.get_attribute(item, "aria-label")
            self.evidence(f"status bar plugin item: {text!r} (name {label!r})")
            problems = plugins_indicator_problems(
                text=text, label=label, installed=len(plugins)
            )
            assert not problems, problems
            self.shot(label="status-bar")
