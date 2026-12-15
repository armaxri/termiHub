"""Tests for the UI-copy and store-key guard (#7310, ``scripts/internal/harness_binding.py``).

The pure helpers run on synthetic app sources and harness snippets; the last
tests run the guard on the real trees, and prove it on the two cases it was
written for: a changed wording (#7100's "failed after 2 tries") and a removed
store field.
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


drift = _load("check_testid_drift_for_binding", "check-testid-drift.py")
hb = drift.harness_binding

APP = hb.AppCopy.from_texts(
    [
        textwrap.dedent(
            """
            // A comment that says Old wording is not copy.
            const en = {
              "queue.failed": `failed after ${entry.attempt} ${n === 1 ? "try" : "tries"}`,
              "save.missing": "To save: {list}.",
              "unlock.hint": "Use {method} instead of typing your master password.",
              "long": "The connection timed out. " +
                "Check that the host is reachable.",
            };
            export const Title = () => <h1>Open Connections</h1>;
            const url = "https://example.org/docs"; // trailing comment words
            """
        ),
        'return Err(anyhow!("File not found."));',
    ]
)


def _scan(body: str, path: str = "tests/test_x.py"):
    return hb.scan_harness({path: textwrap.dedent(body)})[path]


def _refs(body: str):
    return [(r.kind, r.value) for r in _scan(body).references]


# ── what counts as a copy reference ──────────────────────────────────────────


def test_a_literal_compared_with_get_text_is_a_copy_reference():
    assert _refs(
        """
        def test_x(self):
            assert self.driver.get_text(ROW) == "failed after 2 tries"
            assert "Open" in self.driver.get_text(TITLE).strip()
        """
    ) == [("copy", "failed after 2 tries"), ("copy", "Open")]


def test_only_copy_attributes_count_for_get_attribute():
    assert _refs(
        """
        def test_x(self):
            assert self.driver.get_attribute(X, "aria-label") == "Close tab"
            assert self.driver.get_attribute(X, "data-state") == "open"
            assert self.driver.get_attribute(X, "class") == "ui-btn"
        """
    ) == [("copy", "Close tab")]


def test_a_local_assigned_from_text_carries_it_to_a_later_compare():
    assert _refs(
        """
        def test_x(self):
            status = self.driver.get_text(ROW)
            other = self.count_rows()
            assert status == "queued"
            assert other == "three"
            assert status.startswith("que")
        """
    ) == [("copy", "queued"), ("copy", "que")]


def test_a_local_of_one_function_does_not_leak_into_another():
    assert _refs(
        """
        def helper(self):
            text = self.driver.get_text(ROW)
            return len(text)

        def test_x(self, target):
            text = target.read_text()
            assert text == "from the desktop host"
        """
    ) == []


def test_helpers_that_return_text_are_followed_by_name():
    scans = hb.scan_harness(
        {
            "termihub_harness/ui/page.py": textwrap.dedent(
                """
                class Page:
                    def banner(self):
                        return self.driver.get_text("banner").strip()

                    def banner_or_empty(self):
                        return self.banner() if self.shown() else ""

                    def has_banner(self):
                        return "x" in self.driver.get_text("banner")
                """
            ),
            "tests/test_y.py": textwrap.dedent(
                """
                def test_y(page):
                    assert page.banner_or_empty() == "Update ready"
                    assert page.has_banner() == "not text, a verdict"
                """
            ),
        }
    )
    assert [(r.kind, r.value) for r in scans["tests/test_y.py"].references] == [
        ("copy", "Update ready")
    ]


def test_constants_tuples_and_fstring_parts_are_resolved():
    scan = _scan(
        """
        WANT = "Saved"

        def test_x(self, name):
            assert self.driver.get_text(A) == WANT
            assert self.driver.get_text(A) in ("Queued", "Running")
            assert f"Delete {name}?" in self.driver.get_text(B)
        """
    )
    assert [(r.value, r.line, r.defined) for r in scan.references] == [
        ("Saved", 5, 2),
        ("Queued", 6, 6),
        ("Running", 6, 6),
        ("Delete ", 7, 7),
    ]


def test_ordering_and_non_text_compares_are_ignored():
    assert (
        _refs(
            """
            def test_x(self):
                assert self.driver.get_text(A) > "abc"
                assert self.name == "plain"
                assert self.driver.get_value(INPUT) == "typed by the test"
            """
        )
        == []
    )


def test_lowercased_text_makes_a_case_folded_reference():
    assert _refs(
        """
        def test_x(self):
            assert "OPEN CONNECTIONS" in self.driver.get_text(T).upper()
        """
    ) == [("copy-folded", "OPEN CONNECTIONS")]


# ── what counts as bound ─────────────────────────────────────────────────────


def test_a_literal_in_the_sources_is_bound_and_a_comment_does_not_bind():
    assert hb.is_bound_copy("Open Connections", APP)
    assert hb.is_bound_copy("File not found.", APP), "a backend message"
    assert not hb.is_bound_copy("Old wording", APP)
    assert not hb.is_bound_copy("trailing comment words", APP)
    assert hb.is_bound_copy("https://example.org/docs", APP), "a URL is not a comment"


def test_a_sentence_split_over_two_source_lines_is_bound():
    assert hb.is_bound_copy("The connection timed out. Check that the host is reachable.", APP)


def test_a_template_binds_its_renderings():
    assert hb.is_bound_copy("To save: give it a name and add at least one step.", APP)
    assert hb.is_bound_copy("Use Touch ID instead of typing your master password.", APP)
    assert not hb.is_bound_copy("Use Touch ID in place of your master password.", APP)


def test_built_copy_binds_by_its_pieces_and_a_changed_wording_does_not():
    app = hb.AppCopy.from_texts(
        ['const a = "Signed in as"; const b = "read only"; const c = "failed"; const d = "tries";']
    )
    assert hb.is_bound_copy("Signed in as: read only", app)
    assert not hb.is_bound_copy("Signed in as: read-write", app)
    # Single common words bind nothing: both occur, the sentence does not.
    assert not hb.is_bound_copy("failed, 2 tries", app)


def test_counted_copy_binds_where_the_source_has_a_placeholder():
    app = hb.AppCopy.from_texts(
        [
            "<span>Incorrect password. Attempt {attempt} of {maxAttempts}.</span>",
            "const label = `${done} done`; const other = 'items total';",
        ]
    )
    assert hb.is_bound_copy("Attempt 2 of 3.", app)
    assert hb.is_bound_copy("1 done", app)
    assert not hb.is_bound_copy("3 items", app), "no placeholder before 'items'"
    assert not hb.is_bound_copy("Try 2 of 3.", app)
    assert hb.is_bound_copy("failed after 2 tries", APP), "the template rule"
    assert not hb.is_bound_copy("gave up after 2 tries", APP)


def test_case_folded_binding_ignores_case_only():
    assert hb.is_bound_copy("OPEN CONNECTIONS", APP, folded=True)
    assert not hb.is_bound_copy("OPEN CONNECTIONS", APP)
    assert not hb.is_bound_copy("CLOSED CONNECTIONS", APP, folded=True)


def test_a_placeholder_only_template_is_not_a_template():
    app = hb.AppCopy.from_texts(['const a = `${x}: ${y}`; const b = "{a} {b}";'])
    assert app.templates == []


# ── store keys ───────────────────────────────────────────────────────────────

STORE = {
    "store/appStore.ts": textwrap.dedent(
        """
        export interface AppState
          extends
            UiSlice,
            TabsSlice {
          /** A comment with fake: member */
          reclaimSession: (tabId: string) => Promise<boolean>;
        }
        """
    ),
    "store/slices/ui.ts": textwrap.dedent(
        """
        export interface UiSlice {
          // Sidebar
          sidebarWidth: number;
          layoutConfig: {
            statusBarVisible: boolean;
            nested: string;
          };
          optional?: string;
          setSidebarWidth: (
            width: number,
          ) => void;
          readonly frozen: boolean;
        }
        """
    ),
    "store/slices/tabs.ts": "export interface TabsSlice extends Generic<string> { tabColors: Record<string, string>; }",
    "store/layoutBridge.ts": "export interface ComposedLayoutState {\n  rootPanel: Panel;\n}\n",
}


def test_store_keys_follow_extends_and_skip_nested_members():
    keys, unresolved = hb.store_keys(STORE, ("AppState", "ComposedLayoutState"))
    assert keys == {
        "reclaimSession",
        "sidebarWidth",
        "layoutConfig",
        "optional",
        "setSidebarWidth",
        "frozen",
        "tabColors",
        "rootPanel",
    }
    assert unresolved == ["Generic"]


def test_get_state_paths_reference_their_first_segment():
    assert _refs(
        """
        KEY = "sidebarWidth"

        def test_x(self, tab):
            self.driver.get_state("layoutConfig.statusBarVisible")
            self.driver.get_state(KEY)
            self.driver.get_state(f"tabColors.{tab}")
            self.driver.get_state(f"{tab}.x")
            self.driver.get_state()
            self.driver.get_state(key)
        """
    ) == [("state", "layoutConfig"), ("state", "sidebarWidth"), ("state", "tabColors")]


# ── verdict and markers ──────────────────────────────────────────────────────

KEYS = {"sidebarWidth"}


def _report(body: str):
    path = "tests/test_x.py"
    return hb.evaluate({path: _scan(body, path)}, APP, KEYS)


def test_unbound_copy_and_state_fail_with_their_place():
    report = _report(
        """
        def test_x(self):
            assert self.driver.get_text(A) == "Old wording"
            assert self.driver.get_text(A) == "Open Connections"
            self.driver.get_state("agentUpdatesWaiting")
            self.driver.get_state("sidebarWidth")
        """
    )
    assert not report.ok
    assert [(r.value, r.line) for r in report.unbound_copy] == [("Old wording", 3)]
    assert [(r.value, r.line) for r in report.unbound_state] == [("agentUpdatesWaiting", 5)]
    text = "\n".join(hb.format_report(report))
    assert "tests/test_x.py:3: 'Old wording'" in text
    assert "tests/test_x.py:5: 'agentUpdatesWaiting'" in text
    assert "# unbound: <reason>" in text


def test_a_marker_with_a_reason_exempts_its_line_or_its_constant():
    report = _report(
        """
        NAME = "Morning layout"  # unbound: the name this test gives its workspace

        def test_x(self):
            assert self.driver.get_text(A) == NAME
            assert "refused" in self.driver.get_text(B)  # unbound: sshd's own message
            self.driver.get_state("missing.path")  # unbound: must not resolve
        """
    )
    assert report.ok, hb.format_report(report)
    assert report.exempt == 3


def test_a_marker_needs_a_reason_and_something_to_exempt():
    report = _report(
        """
        def test_x(self):
            assert self.driver.get_text(A) == "Old wording"  # unbound:
            assert self.driver.get_text(A) == "Open Connections"  # unbound: not needed
        """
    )
    assert [(line, problem.split(";")[0]) for _, line, problem in report.bad_markers] == [
        (3, "needs a reason after `# unbound:`"),
        (4, "exempts no unbound literal"),
    ]
    assert not report.ok


def test_an_unreadable_store_shape_fails():
    report = hb.evaluate({}, APP, set(), ["AppState"])
    assert not report.ok
    assert "interface AppState" in hb.format_report(report)[0]


# ── the real trees ───────────────────────────────────────────────────────────


def test_the_real_harness_is_bound_to_the_real_app():
    report = drift.analyze_binding()
    assert report.ok, "\n".join(hb.format_report(report))
    # The guard reads something: a scanner that finds nothing would pass too.
    assert report.copy_refs > 150
    assert report.state_refs > 100


def test_the_real_store_shape_resolves_and_has_the_composed_layout():
    keys, unresolved = hb.load_store_keys(REPO_ROOT / "app" / "src")
    assert unresolved == []
    assert {"rootPanel", "tabGroups", "sidebarWidth", "layoutConfig"} <= keys


def test_the_guard_would_have_failed_the_copy_change_of_7100():
    """The harness still asserting the old transfer-row copy is drift."""
    app = hb.load_app_copy(REPO_ROOT)
    assert hb.is_bound_copy("failed after 2 tries", app)
    scan = _scan(
        """
        def test_x(self):
            assert self.driver.get_text(ROW_STATUS) == "failed, attempt 2 of 3 used up"
            self.driver.get_state("agentUpdatesWaitingForNothing")
        """
    )
    keys, _ = hb.load_store_keys(REPO_ROOT / "app" / "src")
    report = hb.evaluate({"tests/test_x.py": scan}, app, keys)
    assert len(report.unbound_copy) == 1 and len(report.unbound_state) == 1
