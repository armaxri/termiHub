"""Unit tests for the test-inventory + coverage-gap generator (#1950).

Loads ``scripts/internal/build-test-inventory.py`` directly (it is a script, not a
package) and exercises its pure introspection/grouping/gap helpers, plus a
generate-and-verify pass over the live ``tests/system/tests`` tree. Like the
testid catalog (#1528) the report is not committed, so there is nothing to diff
and nothing to go stale — coverage is verified by regenerating in-memory here.
No app build, no Docker, and no harness ``.venv`` beyond pytest is involved (the
generator is stdlib-only and parses the test modules with ``ast``).
"""

from __future__ import annotations

import importlib.util
import textwrap
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT = REPO_ROOT / "scripts" / "internal" / "build-test-inventory.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("build_test_inventory", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


mod = _load_module()


def _write(tmp_path: Path, name: str, body: str) -> Path:
    path = tmp_path / name
    path.write_text(textwrap.dedent(body), encoding="utf-8")
    return path


def _collect_body(tmp_path: Path, name: str, body: str, monkeypatch) -> "list[dict]":
    """Parse one synthetic module, with SYSTEM_DIR pointed at ``tmp_path``."""
    monkeypatch.setattr(mod, "SYSTEM_DIR", tmp_path)
    return mod.collect_file(_write(tmp_path, name, body))


# ── category derivation ─────────────────────────────────────────────────────


def test_category_defaults_to_filename_stem():
    assert mod.category_for([], "test_ssh_agent.py") == "ssh_agent"
    assert mod.category_for([], "test_local_shell.py") == "local_shell"


def test_category_marker_overrides_filename(tmp_path, monkeypatch):
    records = _collect_body(
        tmp_path,
        "test_ssh_agent.py",
        """
        import pytest

        @pytest.mark.category("ssh")
        class TestAgent:
            def test_one(self): ...
        """,
        monkeypatch,
    )
    assert records[0]["feature"] == "ssh"


def test_module_level_category_marker(tmp_path, monkeypatch):
    records = _collect_body(
        tmp_path,
        "test_ssh_keys.py",
        """
        import pytest

        pytestmark = pytest.mark.category("ssh")

        def test_keys(): ...
        """,
        monkeypatch,
    )
    assert records[0]["feature"] == "ssh"


# ── lane classification ─────────────────────────────────────────────────────


def test_lane_is_automated_without_any_lane_mark():
    assert mod.lane_for([mod.Mark("slow", None, "")]) == "automated"
    assert mod.lane_for([]) == "automated"


def test_integration_mark_is_its_own_lane():
    # #2050: integration tests do NOT run on the per-PR gate, so they must not be
    # counted as "automated" merge-gate coverage.
    assert mod.lane_for([mod.Mark("integration", None, "")]) == "integration"


def test_lane_is_manual_with_manual_mark():
    assert mod.lane_for([mod.Mark("manual", None, "")]) == "manual"


def test_product_run_counts_as_manual_not_a_ci_lane():
    # #5518: the product run is hand-triggered and deselected in every CI lane.
    assert mod.lane_for([mod.Mark("product_run", None, "")]) == "manual"
    lane = mod.lane_for([mod.Mark("integration", None, ""), mod.Mark("product_run", None, "")])
    assert lane == "manual"


def test_manual_wins_over_integration():
    lane = mod.lane_for(
        [mod.Mark("integration", None, ""), mod.Mark("manual", None, "")]
    )
    assert lane == "manual"


def test_module_manual_mark_applies_to_methods(tmp_path, monkeypatch):
    records = _collect_body(
        tmp_path,
        "test_native_dialogs.py",
        """
        import pytest

        pytestmark = [pytest.mark.integration, pytest.mark.manual]

        class TestDialogs:
            def test_export(self): ...
        """,
        monkeypatch,
    )
    assert records[0]["lane"] == "manual"


# ── platform narrowing ──────────────────────────────────────────────────────


def test_platforms_default_to_all():
    assert mod.platforms_for([]) == ["linux", "macos", "windows"]


def test_skip_on_non_windows_narrows_to_windows(tmp_path, monkeypatch):
    records = _collect_body(
        tmp_path,
        "test_windows_shells.py",
        """
        import pytest

        skip_on_non_windows = pytest.mark.skipif(
            "sys.platform != 'win32'", reason="Windows only"
        )

        @skip_on_non_windows
        class TestShells:
            def test_cmd(self): ...
        """,
        monkeypatch,
    )
    assert records[0]["platforms"] == ["windows"]


def test_skipif_darwin_drops_macos(tmp_path, monkeypatch):
    records = _collect_body(
        tmp_path,
        "test_ssh_tunnels.py",
        """
        import pytest

        skip_on_macos = pytest.mark.skipif(
            "sys.platform == 'darwin'", reason="loopback tunnel flakes on macOS"
        )

        class TestTunnels:
            @skip_on_macos
            def test_start(self): ...
        """,
        monkeypatch,
    )
    assert records[0]["platforms"] == ["linux", "windows"]


def test_unrecognized_skipif_keeps_all_platforms():
    mark = mod.Mark("skipif", None, "shutil.which('ssh') is None reason=no ssh")
    assert mod.platforms_for([mark]) == ["linux", "macos", "windows"]


# ── collection follows pytest conventions ───────────────────────────────────


def test_collects_functions_and_class_methods(tmp_path, monkeypatch):
    records = _collect_body(
        tmp_path,
        "test_thing.py",
        """
        def test_free_function(): ...

        def not_a_test(): ...

        class TestThing:
            def test_method(self): ...
            def helper(self): ...

        class NotACollectedClass:
            def test_ignored(self): ...
        """,
        monkeypatch,
    )
    ids = {r["id"] for r in records}
    assert ids == {
        "test_thing.py::test_free_function",
        "test_thing.py::TestThing::test_method",
    }


# ── grouping + gap logic ────────────────────────────────────────────────────


_FEATURE_AREAS = {"ssh": ("ssh",), "serial": ("serial",), "telnet": ("telnet",)}


def _rec(feature, lane="automated", platforms=("linux", "macos", "windows")):
    return {
        "id": f"tests/test_{feature}.py::test_x",
        "feature": feature,
        "lane": lane,
        "platforms": list(platforms),
        "file": f"tests/test_{feature}.py",
    }


def test_group_by_feature_counts_lanes():
    groups = mod.group_by_feature(
        [_rec("ssh"), _rec("ssh", "manual"), _rec("serial")]
    )
    assert groups["ssh"]["automated"] == 1
    assert groups["ssh"]["manual"] == 1
    assert groups["serial"]["automated"] == 1


def test_coverage_gap_flags_feature_with_no_tests():
    # serial + telnet have no records -> both are gaps; ssh is covered.
    gaps = mod.coverage_gaps([_rec("ssh")], _FEATURE_AREAS)
    assert set(gaps) == {"serial", "telnet"}


def test_coverage_gap_requires_no_test_in_any_lane():
    # A feature with only a manual test is NOT a total gap.
    gaps = mod.coverage_gaps([_rec("serial", "manual")], _FEATURE_AREAS)
    assert "serial" not in gaps
    # Nor is one covered only by an integration test.
    gaps = mod.coverage_gaps([_rec("telnet", "integration")], _FEATURE_AREAS)
    assert "telnet" not in gaps


def test_per_pr_gap_flags_integration_only_feature():
    # #2050: ssh covered ONLY by an integration test -> unexercised on the merge
    # gate, so it is a per-PR gap even though it is not a total coverage gap.
    records = [_rec("ssh", "integration")]
    # ssh has an integration test (not a total gap) but no per-PR automated one.
    assert "ssh" in mod.per_pr_gaps(records, _FEATURE_AREAS)
    assert "ssh" not in mod.coverage_gaps(records, _FEATURE_AREAS)


def test_per_pr_gap_flags_manual_only_feature():
    records = [_rec("ssh", "manual")]
    assert "ssh" in mod.per_pr_gaps(records, _FEATURE_AREAS)


def test_per_pr_gap_cleared_by_an_automated_test():
    # A single automated (per-PR) test removes the merge-gate gap.
    records = [_rec("ssh", "automated"), _rec("ssh", "integration")]
    assert "ssh" not in mod.per_pr_gaps(records, _FEATURE_AREAS)


def test_coverage_counts_integration_lane():
    cov = mod.coverage(
        [_rec("ssh", "integration"), _rec("ssh", "automated")], _FEATURE_AREAS
    )
    assert cov["ssh"]["integration"] == 1
    assert cov["ssh"]["automated"] == 1


def test_coverage_counts_split_by_lane():
    cov = mod.coverage(
        [_rec("ssh"), _rec("ssh", "manual"), _rec("ssh")], _FEATURE_AREAS
    )
    assert cov["ssh"]["automated"] == 2
    assert cov["ssh"]["manual"] == 1


def test_unmapped_category_excludes_machinery(monkeypatch):
    monkeypatch.setattr(mod, "MACHINERY_CATEGORIES", frozenset({"protocol"}))
    records = [_rec("protocol"), _rec("brand_new_feature")]
    unmapped = mod.unmapped_categories(records, _FEATURE_AREAS)
    assert unmapped == ["brand_new_feature"]  # machinery "protocol" excluded


# ── generate-and-verify against the live test tree ──────────────────────────


def test_live_report_is_wellformed():
    records = mod.collect()
    assert len(records) > 100  # the harness has hundreds of tests
    report = mod.build_report(records)
    assert report["total_tests"] == len(records)
    assert report["total_features"] == len(report["features"])
    # Known feature areas have at least one test in some lane (no total gap).
    for area in ("ssh", "sftp", "serial", "telnet"):
        assert area not in report["coverage_gaps"]
    # A per-PR gap is always a subset of "has some test" — it can never exceed
    # the total set of tracked areas, and every per-PR gap is a real area.
    assert set(report["per_pr_gaps"]) <= set(mod.FEATURE_AREAS)


def test_live_markdown_has_required_sections():
    markdown = mod.render_markdown(mod.collect())
    assert "# Test inventory & coverage-gap report" in markdown
    assert "## Feature areas the per-PR merge gate does not exercise" in markdown
    assert "## Feature areas with no test at all" in markdown
    assert "## Inventory by feature" in markdown
    assert "| test id | feature | lane | platforms |" in markdown


# ── ratchet against the committed baseline (#3755) ─────────────────────────


def _report(per_pr, total, unmapped=(), fragments=()):
    return {
        "per_pr_gaps": list(per_pr),
        "coverage_gaps": list(total),
        "unmapped_categories": list(unmapped),
        "untested_feature_fragments": list(fragments),
    }


def test_compare_flags_new_gaps_and_closed_ones():
    diff = mod.compare_to_baseline(
        _report(["telnet", "sftp"], ["sftp"]), _report(["telnet", "tabs"], [])
    )
    assert diff["per_pr_gaps"] == {"new": ["sftp"], "closed": ["tabs"]}
    assert diff["coverage_gaps"] == {"new": ["sftp"], "closed": []}


def test_shrink_only_removes_closed_gaps_and_never_adds():
    baseline = {"_comment": "kept", **_report(["tabs", "telnet"], ["tabs"])}
    updated = mod.shrink_baseline(baseline, _report(["telnet", "sftp"], []))
    assert updated == {"_comment": "kept", **_report(["telnet"], [])}


def test_run_ratchet_fails_on_a_new_gap_and_passes_on_a_closed_one(tmp_path, monkeypatch):
    path = tmp_path / "baseline.json"
    monkeypatch.setattr(mod, "build_report", lambda _records: _report(["telnet"], []))

    mod.write_baseline(_report([], []), path)
    assert mod.run_ratchet([], update=False, path=path) == 1

    mod.write_baseline(_report(["telnet", "tabs"], []), path)
    assert mod.run_ratchet([], update=False, path=path) == 0
    assert mod.load_baseline(path)["per_pr_gaps"] == ["telnet", "tabs"]  # check never writes

    assert mod.run_ratchet([], update=True, path=path) == 0
    assert mod.load_baseline(path)["per_pr_gaps"] == ["telnet"]


def test_update_does_not_accept_a_new_gap(tmp_path, monkeypatch):
    path = tmp_path / "baseline.json"
    monkeypatch.setattr(mod, "build_report", lambda _records: _report(["telnet"], []))
    mod.write_baseline(_report([], []), path)
    assert mod.run_ratchet([], update=True, path=path) == 1
    assert mod.load_baseline(path)["per_pr_gaps"] == []


def test_committed_baseline_matches_the_live_tree():
    """The live harness must pass its own ratchet (what the CI step runs)."""
    assert mod.run_ratchet(mod.collect(), update=False) == 0


# ── the ratchet sees new features (#7325) ──────────────────────────────────


def test_the_december_features_are_tracked_areas():
    for area in (
        "remote desktop",
        "updates",
        "plugins",
        "favorites",
        "bulk edit",
        "transfer view",
        "window restore",
    ):
        assert area in mod.FEATURE_AREAS, f"{area} is not a tracked feature area"
    report = mod.build_report(mod.collect())
    for area in ("favorites", "bulk edit", "updates", "transfer view"):
        counts = report["feature_areas"][area]
        assert counts["integration"] > 0, f"{area} has no real-app test"
        assert area not in report["coverage_gaps"]


def test_an_area_that_loses_every_test_is_a_coverage_gap():
    areas = {"favorites": ("favorites",), "ssh": ("ssh",)}
    assert mod.coverage_gaps([_rec("ssh")], areas) == ["favorites"]
    assert mod.coverage_gaps([_rec("ssh"), _rec("favorites", "integration")], areas) == []


def test_a_new_unmapped_category_fails_the_ratchet(tmp_path, monkeypatch):
    """A test file for a feature the map does not know is a new gap, not silence."""
    path = tmp_path / "baseline.json"
    mod.write_baseline(_report([], [], unmapped=["old_unmapped"]), path)
    monkeypatch.setattr(
        mod, "build_report", lambda _r: _report([], [], unmapped=["old_unmapped", "new_feature"])
    )
    assert mod.run_ratchet([], update=False, path=path) == 1
    monkeypatch.setattr(mod, "build_report", lambda _r: _report([], [], unmapped=["old_unmapped"]))
    assert mod.run_ratchet([], update=False, path=path) == 0


def test_a_baseline_without_the_new_lists_is_rejected(tmp_path):
    import json

    import pytest

    path = tmp_path / "baseline.json"
    path.write_text(json.dumps({"per_pr_gaps": [], "coverage_gaps": []}), encoding="utf-8")
    with pytest.raises(ValueError, match="unmapped_categories"):
        mod.load_baseline(path)


def _fragment(tmp_path: Path, name: str, body: str) -> Path:
    path = tmp_path / "docs" / "changes" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(textwrap.dedent(body), encoding="utf-8")
    return path


def test_a_fragment_without_added_needs_no_system_test(tmp_path):
    assert mod.fragment_problem("### Fixed\n\n- Serial: a fix (#1).\n", tmp_path) is None
    assert mod.fragment_problem("", tmp_path) is None


def test_a_feature_fragment_must_name_a_system_test_or_a_gap(tmp_path):
    added = "### Added\n\n- Favorites: star a connection (#7230).\n"
    assert "names no system test" in mod.fragment_problem(added, tmp_path)

    suite = tmp_path / "tests" / "system" / "tests" / "test_favorites.py"
    suite.parent.mkdir(parents=True)
    suite.write_text("", encoding="utf-8")
    named = added + "\n<!-- system-test: tests/system/tests/test_favorites.py -->\n"
    assert mod.fragment_problem(named, tmp_path) is None
    one_test = added + (
        "\n<!-- system-test: tests/system/tests/test_favorites.py::TestFavorites::test_10 -->\n"
    )
    assert mod.fragment_problem(one_test, tmp_path) is None


def test_a_named_system_test_must_exist_under_the_harness(tmp_path):
    added = "### Added\n\n- X (#1).\n"
    missing = added + "<!-- system-test: tests/system/tests/test_nope.py -->"
    assert "does not exist" in mod.fragment_problem(missing, tmp_path)
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "x.test.ts").write_text("", encoding="utf-8")
    outside = added + "<!-- system-test: src/x.test.ts -->"
    assert "outside tests/system/tests" in mod.fragment_problem(outside, tmp_path)
    assert "names no file" in mod.fragment_problem(added + "<!-- system-test:  -->", tmp_path)


def test_an_accepted_gap_needs_an_issue_and_a_reason(tmp_path):
    added = "### Added\n\n- X (#1).\n"
    ok = added + "<!-- system-test-gap: #7400 needs a second physical display -->"
    assert mod.fragment_problem(ok, tmp_path) is None
    no_issue = added + "<!-- system-test-gap: needs a second physical display -->"
    assert "names no issue" in mod.fragment_problem(no_issue, tmp_path)
    no_reason = added + "<!-- system-test-gap: #7400 later -->"
    assert "gives no reason" in mod.fragment_problem(no_reason, tmp_path)


def test_untested_feature_fragments_lists_paths_and_skips_the_readme(tmp_path):
    changes = tmp_path / "docs" / "changes"
    _fragment(tmp_path, "README.md", "### Added\n\n- an example in the docs\n")
    _fragment(tmp_path, "dev1/feature/1-new.md", "### Added\n\n- New thing (#1).\n")
    _fragment(tmp_path, "dev2/fix/2-fix.md", "### Fixed\n\n- A fix (#2).\n")
    _fragment(
        tmp_path,
        "dev3/feature/3-gap.md",
        "### Added\n\n- Thing (#3).\n\n<!-- system-test-gap: #9 needs real hardware here -->\n",
    )
    assert mod.untested_feature_fragments(changes, tmp_path) == [
        "docs/changes/dev1/feature/1-new.md"
    ]
    assert mod.untested_feature_fragments(tmp_path / "missing", tmp_path) == []


def test_a_new_feature_fragment_without_a_test_fails_the_ratchet(tmp_path, monkeypatch):
    path = tmp_path / "baseline.json"
    old, new = "docs/changes/a/old.md", "docs/changes/a/new.md"
    mod.write_baseline(_report([], [], fragments=[old]), path)
    monkeypatch.setattr(mod, "build_report", lambda _r: _report([], [], fragments=[old, new]))
    assert mod.run_ratchet([], update=False, path=path) == 1
    # A consolidated (deleted) fragment leaves the baseline with --update-baseline.
    monkeypatch.setattr(mod, "build_report", lambda _r: _report([], [], fragments=[]))
    assert mod.run_ratchet([], update=True, path=path) == 0
    assert mod.load_baseline(path)["untested_feature_fragments"] == []
