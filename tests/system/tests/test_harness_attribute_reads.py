"""Tests for the attribute-read guard (#8794, ``scripts/internal/harness_attribute_reads.py``).

The pure helpers run on synthetic TSX sources and harness snippets; the last
tests run the guard on the real trees and prove it on the case it was written
for: ``get_attribute("portable-badge", "title")`` after #8716 moved the
status-bar tooltips onto ``StatusBarTip``, which sets ``data-tooltip``.
"""

from __future__ import annotations

import importlib.util
import textwrap
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]


def _load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, REPO_ROOT / "scripts" / "internal" / file)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


drift = _load("check_testid_drift_for_attribute_reads", "check-testid-drift.py")
ar = drift.attribute_reads

APP = {
    "app/src/Badge.tsx": textwrap.dedent(
        """
        export function Badge({ dir }: Props) {
          // A comment with an apostrophe: the badge's tooltip.
          return (
            <StatusBarTip content={dir ? `Portable — ${dir}` : "Portable"}>
              <span className="badge" data-testid="portable-badge">
                Portable
              </span>
            </StatusBarTip>
          );
        }
        """
    ),
    "app/src/Menu.tsx": textwrap.dedent(
        """
        export const Menu = () => (
          <StatusBarTip content={label}>
            <DropdownMenuTrigger asChild title="from the slot">
              <button type="button" data-testid="menu-trigger" aria-label={label}>
                {/* The trigger's own label. */}
                {label}
              </button>
            </DropdownMenuTrigger>
          </StatusBarTip>
        );
        """
    ),
    "app/src/Plain.tsx": textwrap.dedent(
        """
        export const Plain = (props: Props) => (
          <div>
            <span title={hint} data-testid="plain-hint">x</span>
            <span data-testid="plain-bare">y</span>
            <span {...props} data-testid="plain-spread">z</span>
            <Button data-testid="plain-button">Go</Button>
            <Notice closeTestId="plain-close" />
            <span data-testid={"plain-braced"} className={cls}>w</span>
          </div>
        );
        """
    ),
    "app/src/Plain.test.tsx": '<span data-testid="plain-bare" title="only in a test" />',
}


def _elements(sources: dict | None = None):
    sources = APP if sources is None else sources
    return ar.collect_elements(
        {path: text for path, text in sources.items() if not ar._TEST_FILE.search(path)}
    )


def _harness(body: str, path: str = "tests/system/tests/test_x.py") -> dict:
    return {path: textwrap.dedent(body)}


def _evaluate(body: str, allowed: dict | None = None):
    return ar.evaluate(_harness(body), _elements(), allowed or {})


# ── app side ─────────────────────────────────────────────────────────────────


def test_an_intrinsic_element_sets_only_the_props_on_its_tag():
    (hint,) = _elements()["plain-hint"]
    (bare,) = _elements()["plain-bare"]
    assert hint.sets("title") is True
    assert bare.sets("title") is False


def test_jsx_prop_names_are_read_in_their_dom_spelling():
    (braced,) = _elements()["plain-braced"]
    assert braced.sets("class") is True


def test_a_wrapper_puts_its_attribute_on_its_child():
    (badge,) = _elements()["portable-badge"]
    assert badge.sets("data-tooltip") is True
    assert badge.sets("title") is False


def test_an_aschild_parent_forwards_its_props_and_the_wrapper_attribute():
    (trigger,) = _elements()["menu-trigger"]
    assert trigger.sets("title") is True
    assert trigger.sets("data-tooltip") is True
    assert trigger.sets("aria-expanded") is True
    assert trigger.sets("class") is False


def test_spreads_components_and_inner_testids_are_undecided():
    elements = _elements()
    assert elements["plain-spread"][0].sets("title") is None
    assert elements["plain-button"][0].sets("title") is None
    assert elements["plain-close"][0].sets("title") is None


def test_test_files_are_not_app_sources(tmp_path):
    (tmp_path / "app" / "src").mkdir(parents=True)
    (tmp_path / "app" / "src" / "A.tsx").write_text('<i data-testid="a-b" />')
    (tmp_path / "app" / "src" / "A.test.tsx").write_text('<i data-testid="a-b" title="t" />')
    (element,) = ar.load_elements(tmp_path)["a-b"]
    assert element.sets("title") is False


# ── verdict ──────────────────────────────────────────────────────────────────


def test_a_read_the_element_sets_passes():
    report = _evaluate('self.driver.get_attribute("plain-hint", "title")\n')
    assert report.ok and report.reads == 1


def test_a_read_of_a_missing_attribute_is_flagged():
    report = _evaluate(
        """
        BADGE = "portable-badge"
        title = self.driver.get_attribute(BADGE, "title")
        """
    )
    assert not report.ok
    ((read, elements),) = report.unset
    assert (read.testid, read.attribute, read.line) == ("portable-badge", "title", 3)
    assert elements[0].path == "app/src/Badge.tsx"
    assert any("has no 'title'" in line for line in ar.format_report(report))


def test_a_forwarded_attribute_is_followed():
    report = _evaluate(
        """
        self.driver.get_attribute("portable-badge", "data-tooltip")
        self.driver.get_attribute("menu-trigger", "data-tooltip")
        self.driver.get_attribute("menu-trigger", "title")
        """
    )
    assert report.ok and report.reads == 3


def test_undecided_and_unknown_testids_pass():
    report = _evaluate(
        """
        self.driver.get_attribute("plain-spread", "title")
        self.driver.get_attribute("plain-button", "title")
        self.driver.get_attribute("no-such-element", "title")
        self.driver.get_attribute(f"row-{name}", "title")
        """
    )
    assert report.ok and report.reads == 3


def test_an_allow_listed_read_passes_and_a_stale_entry_is_only_a_note():
    path = "tests/system/tests/test_x.py"
    allowed = {
        (path, "portable-badge", "title"): "fixed on a branch",
        (path, "plain-bare", "title"): "fixed already",
    }
    report = _evaluate('self.driver.get_attribute("portable-badge", "title")\n', allowed)
    assert report.ok and report.exempt == 1
    assert report.stale_allowed == [(path, "plain-bare", "title")]
    assert "plain-bare" in ar.format_notes(report)[0]


def test_a_marker_exempts_a_flagged_read():
    report = _evaluate(
        'self.driver.get_attribute("plain-bare", "title")  # attr-unbound: set by a script\n'
    )
    assert report.ok and report.exempt == 1


def test_markers_that_exempt_nothing_or_give_no_reason_are_reported():
    report = _evaluate(
        """
        self.driver.get_attribute("plain-hint", "title")  # attr-unbound: not needed
        self.driver.get_attribute("plain-bare", "title")  # attr-unbound:
        x = 1  # attr-unbound: on no read
        """
    )
    problems = sorted((line, problem.split(";")[0]) for _, line, problem in report.bad_markers)
    assert [line for line, _ in problems] == [2, 3, 4]
    assert not report.ok


# ── the real trees ───────────────────────────────────────────────────────────


def test_the_harness_reads_only_attributes_the_app_sets():
    report = drift.analyze_attribute_reads()
    assert report.ok, "\n".join(ar.format_report(report))
    assert report.reads > 100


def test_the_portable_badge_title_read_fails_without_its_allow_list_entry():
    """The #8780 regression: ``title`` on the StatusBarTip-wrapped badge."""
    elements = ar.load_elements(REPO_ROOT)
    files = _harness('self.driver.get_attribute("portable-badge", "title")\n')
    assert not ar.evaluate(files, elements, {}).ok
    fixed = _harness('self.driver.get_attribute("portable-badge", "data-tooltip")\n')
    assert ar.evaluate(fixed, elements, {}).ok
