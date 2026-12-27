"""Unit tests for the data-testid catalog generator (#899).

Loads ``scripts/internal/build-testid-catalog.py`` directly (it is a script, not a
package) and exercises its pure classification/scanning helpers, plus a
generate-and-verify pass that renders the catalog from the live ``app/src/`` tree
and asserts known ids are covered. The catalog is no longer committed, so there
is nothing to diff against and nothing to go stale (#1528); consistency is
verified by regenerating in-memory here instead. No app build or Docker is
involved.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
SCRIPT = REPO_ROOT / "scripts" / "internal" / "build-testid-catalog.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("build_testid_catalog", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


mod = _load_module()


# ── classification ──────────────────────────────────────────────────────────


def test_literal_quoted_attribute():
    assert mod.classify_testid("quoted", "connection-editor-save") == (
        "literal",
        "connection-editor-save",
        "connection-editor-save",
    )


def test_literal_string_inside_jsx_expression():
    # data-testid={"foo"} and data-testid={`foo`} are still literal.
    assert mod.classify_testid("expr", '"foo"')[0] == "literal"
    assert mod.classify_testid("expr", "`foo`") == ("literal", "foo", "foo")


def test_dynamic_static_prefix():
    kind, key, raw = mod.classify_testid("expr", "`file-row-${entry.name}`")
    assert (kind, key) == ("dynamic", "file-row-*")
    assert raw == "file-row-${entry.name}"


def test_dynamic_static_suffix_and_multi_interpolation():
    assert mod.classify_testid("expr", "`${testIdPrefix}-download`")[:2] == (
        "dynamic",
        "*-download",
    )
    assert mod.classify_testid("expr", "`field-${a}-${b}-${c}`")[1] == "field-*-*-*"


def test_indirect_bare_expression():
    assert mod.classify_testid("expr", "option.testId") == (
        "indirect",
        "option.testId",
        "option.testId",
    )


def test_fully_dynamic_string_is_indirect_not_dynamic():
    # No static text survives — a bare "*" pattern is useless, so it's indirect.
    assert mod.classify_testid("quoted", "${command.testId}")[0] == "indirect"


def test_to_pattern_collapses_adjacent_globs():
    assert mod.to_pattern("${a}${b}-x") == "*-x"


def test_scan_mixed_jsx():
    snippet = """
      <div data-testid="literal-one" />
      <Row data-testid={`file-row-${name}`} />
      <X data-testid={option.testId} />
    """
    found = mod.scan_testids(snippet)
    assert ("quoted", "literal-one") in found
    assert ("expr", "`file-row-${name}`") in found
    assert ("expr", "option.testId") in found


# ── forwarded SidebarListItem/SidebarStatusDot props (#1431) ─────────────────


def test_scan_forwarded_props_quoted_and_template():
    # Consumers pass row/name/badge/status ids through the shared shell's props
    # instead of a raw data-testid, so the scanner must recognise them too.
    snippet = """
      <SidebarListItem
        testId="server-item-one"
        nameTestId={`server-name-${id}`}
        badgeTestId="server-type-one"
        status={<SidebarStatusDot tone="neutral" testId={`server-status-${id}`} />}
      />
    """
    found = mod.scan_testids(snippet)
    assert ("quoted", "server-item-one") in found
    assert ("expr", "`server-name-${id}`") in found
    assert ("quoted", "server-type-one") in found
    assert ("expr", "`server-status-${id}`") in found


def test_forwarding_prop_boundary_no_false_substring():
    # `nameTestId` / `badgeTestId` embed the substring `testId`; the boundary
    # check must not register a phantom bare `testId` match for either.
    found = mod.scan_testids('<X nameTestId="n" badgeTestId="b" />')
    assert ("quoted", "n") in found
    assert ("quoted", "b") in found
    assert len(found) == 2


def test_collect_attributes_forwarded_prop_to_consumer_file(tmp_path, monkeypatch):
    src = tmp_path / "app" / "src" / "components" / "Foo"
    src.mkdir(parents=True)
    consumer = src / "FooItem.tsx"
    consumer.write_text(
        "<SidebarListItem\n"
        '  testId="foo-item"\n'
        '  nameTestId="foo-name"\n'
        '  badgeTestId="foo-type"\n'
        '  status={<SidebarStatusDot tone="neutral" testId="foo-status" />}\n'
        "/>\n",
        encoding="utf-8",
    )
    # collect() renders source paths relative to REPO_ROOT; point it at tmp_path.
    monkeypatch.setattr(mod, "REPO_ROOT", tmp_path)
    literal = mod.collect(tmp_path / "app" / "src")["literal"]
    rel = "app/src/components/Foo/FooItem.tsx"
    for tid in ("foo-item", "foo-name", "foo-type", "foo-status"):
        assert tid in literal, f"{tid} not cataloged"
        assert rel in literal[tid]["files"]


# ── widened sink forms (#3044) ───────────────────────────────────────────────


def test_scan_set_attribute_imperative():
    found = mod.scan_testids(
        'el.setAttribute("data-testid", `terminal-renderer-${tabId}`);\n'
        "sink.setAttribute('data-testid', 'csp-sink');\n"
    )
    assert ("expr", "`terminal-renderer-${tabId}`") in found
    assert ("quoted", "csp-sink") in found
    assert mod.classify_testid(*found[0])[:2] == ("dynamic", "terminal-renderer-*")


def test_stem_rendering_component_yields_its_stem_as_a_literal():
    # A submenu that renders ``data-testid={testIdPrefix}`` as its trigger
    # (#8709): the caller's stem is an id of its own, not only ``stem-*``.
    submenu = (
        "export function MoveToWindowSubmenu({ testIdPrefix }: P) {\n"
        "  return <MenuSubTrigger data-testid={testIdPrefix}>x</MenuSubTrigger>;\n"
        "}\n"
    )
    stems = mod.stem_rendering_components([submenu, "export function Other() {}"])
    assert stems == frozenset({"MoveToWindowSubmenu"})

    caller = '<MoveToWindowSubmenu label="Move" testIdPrefix="settings-menu-move-all-tabs" />'
    found = mod.scan_testids(caller, stems)
    assert ("prefix", "settings-menu-move-all-tabs") in found
    assert ("quoted", "settings-menu-move-all-tabs") in found


def test_prefix_on_other_components_stays_a_glob_only():
    found = mod.scan_testids(
        '<MoveLeftRightItems testIdPrefix="tab-group-ctx" />', frozenset({"MoveToWindowSubmenu"})
    )
    assert found == [("prefix", "tab-group-ctx")]


def test_live_tree_catalogs_the_move_all_tabs_trigger():
    literal = mod.collect()["literal"]
    assert "settings-menu-move-all-tabs" in literal
    assert "tab-group-ctx-move-window" in literal


def test_scan_object_property_forms():
    snippet = """
      const opts = [
        { value: "tcp", "data-testid": `server-dialog-proto-${type}` },
        { label: "None", testId: "storage-mode-none" },
      ];
    """
    found = mod.scan_testids(snippet)
    assert ("expr", "`server-dialog-proto-${type}`") in found
    assert ("quoted", "storage-mode-none") in found


def test_object_property_ignores_ternary_and_type_annotation():
    # `c ? fooTestId : "x"` and `testId: string` are not object-key testids.
    found = mod.scan_testids(
        'const id = c ? fooTestId : "not-an-id";\n'
        "interface P { testId: string; toggleTestId?: string }\n"
    )
    assert found == []


def test_scan_any_testid_named_prop():
    snippet = """
      <Group
        toggleTestId="connection-list-group-toggle"
        headerTestId={`sidebar-group-header-${kind}`}
        modalTestId="ssh-hostkey-prompt"
      />
    """
    found = mod.scan_testids(snippet)
    assert ("quoted", "connection-list-group-toggle") in found
    assert ("expr", "`sidebar-group-header-${kind}`") in found
    assert ("quoted", "ssh-hostkey-prompt") in found


def test_sink_boundaries_no_false_matches():
    # `data-testid` must not also register as a bare `testid` sink; comparisons,
    # `getByTestId(` calls and `*TestIdPrefix` names are not plain sinks.
    found = mod.scan_testids(
        '<X data-testid="one" />\n'
        'if (testId === "nope") {}\n'
        'screen.getByTestId("nope");\n'
    )
    assert found == [("quoted", "one")]


def test_scan_testid_prefix_row_family():
    found = mod.scan_testids('<DiagnosticResultsTable rowTestIdPrefix="dns-result" />')
    assert found == [("prefix", "dns-result")]
    assert mod.classify_testid("prefix", "dns-result")[:2] == ("dynamic", "dns-result-*")


def test_scan_template_embedded_in_expression():
    snippet = (
        "<input data-testid={dontAskAgain[\"data-testid\"] ?? "
        "`${testIdBase}-dont-ask-again`} />"
    )
    found = mod.scan_testids(snippet)
    # The whole expression stays indirect; the fallback template is mined too.
    kinds = [mod.classify_testid(o, v)[:2] for o, v in found]
    assert kinds[0][0] == "indirect"
    assert ("dynamic", "*-dont-ask-again") in kinds


def test_nested_template_interpolation_collapses_whole():
    value = '`fp${i === 0 ? "" : `-${i}`}-copy`'
    found = mod.scan_testids(f"{{ testId: {value} }}")
    assert found == [("expr", value)]
    assert mod.classify_testid(*found[0])[1] == "fp*-copy"


def test_scan_confirm_dialog_secondary_action_literal_ids():
    # #8693: a ConfirmDialog secondary action names its full id as a literal
    # `testId`, so the catalog lists it exactly — inline or in a variable.
    inline = (
        "<ConfirmDialog secondaryActions={[{ label: \"Compare\", onClick: onCompare, "
        "testId: \"file-editor-conflict-save-compare\" }]}\n"
        "  testIdBase=\"file-editor-conflict-save\" />"
    )
    assert mod.scan_testids(inline) == [("quoted", "file-editor-conflict-save-compare")]
    multiline = (
        "const stripAction = {\n"
        '  label: "Paste without control characters",\n'
        '  testId: "large-paste-strip-control",\n'
        "  onClick: onStrip,\n"
        "};\n"
    )
    found = mod.scan_testids(multiline)
    assert found == [("quoted", "large-paste-strip-control")]
    assert mod.classify_testid(*found[0])[:2] == ("literal", "large-paste-strip-control")


@pytest.mark.parametrize(
    "text",
    [
        '<div data-testid="foo-bar" />',
        '<X toggleTestId="foo-toggle" />',
        '<X rowTestIdPrefix="dns-result" />',
        'const c = { "data-testid": "foo-bar" };',
        'const c = { modalTestId: "foo-modal" };',
        'el.setAttribute("data-testid", "terminal-root");',
        'export const FOO_UNDO_TEST_ID = "foo-undo";',
    ],
)
def test_every_sink_form_contains_the_trigger(text: str):
    # The autoformat hook regenerates the catalog only for files matching
    # _TRIGGER (regen-testid-catalog.mjs pins its copy to it, #1526). Every form
    # the scanner catalogs must therefore contain it.
    assert mod.scan_testids(text), text
    assert mod._TRIGGER.search(text), text


def test_scan_skips_text_without_the_trigger():
    assert mod.scan_testids('<div className="foo-bar" id="x" />') == []


# ── test-id constants in both naming forms (#9696) ───────────────────────────


def test_scan_snake_case_test_id_constant_is_a_literal():
    found = mod.scan_testids(
        'export const TRASH_UNDO_TEST_ID = "file-trash-undo";\n'
        'const INDICATOR_TEST_ID = "transfer-queue-indicator";\n'
        'const TEST_ID = "bare-test-id";\n'
    )
    assert ("quoted", "file-trash-undo") in found
    assert ("quoted", "transfer-queue-indicator") in found
    assert ("quoted", "bare-test-id") in found


def test_snake_case_sink_boundaries():
    # Not a declaration, a comparison, or a longer identifier.
    assert mod.scan_testids("if (x === FOO_TEST_ID) {}") == []
    assert mod.scan_testids('const FOO_TEST_IDS = "foo-bar";') == []
    assert mod.scan_testids('const fooTEST_ID_X = "foo-bar";') == []


@pytest.mark.parametrize(
    "decl,name",
    [
        ('export const TRASH_SHOW_TEST_ID = "file-trash-show";', "TRASH_SHOW_TEST_ID"),
        ('export const trashShowTestId = "file-trash-show";', "trashShowTestId"),
    ],
)
def test_testid_constants_reads_both_naming_forms(decl: str, name: str):
    local, exported = mod.testid_constants(
        decl + '\nconst localTestId: string = "x-y";'
    )
    assert local == {name: "file-trash-show", "localTestId": "x-y"}
    assert exported == {name: "file-trash-show"}


def test_testid_constants_drops_ambiguous_names():
    local, _ = mod.testid_constants(
        'const A_TEST_ID = "a-one";\nconst A_TEST_ID = "a-two";'
    )
    assert local == {}


@pytest.mark.parametrize("name", ["TRASH_SHOW_TEST_ID", "trashShowTestId"])
def test_resolve_constants_suffix_and_bare_forms(name: str):
    consts = {name: "file-trash-show"}
    assert mod.resolve_constants("expr", f"`${{{name}}}-link`", consts) == (
        "expr",
        "`file-trash-show-link`",
    )
    assert mod.resolve_constants("expr", name, consts) == ("quoted", "file-trash-show")
    assert mod.resolve_constants("expr", "`${other}-link`", consts) is None
    assert mod.resolve_constants("quoted", name, consts) is None


@pytest.mark.parametrize(
    "decl_name,use_name",
    [("SHOW_TEST_ID", "SHOW_TEST_ID"), ("showTestId", "showTestId")],
)
def test_collect_resolves_imported_constants_in_both_forms(
    tmp_path, monkeypatch, decl_name: str, use_name: str
):
    src = tmp_path / "app" / "src" / "utils"
    src.mkdir(parents=True)
    (src / "ids.ts").write_text(
        f'export const {decl_name} = "foo-show";\n', encoding="utf-8"
    )
    (src / "toast.tsx").write_text(
        f'import {{ {use_name} }} from "./ids";\n'
        f"toast.info(msg, {{ testId: `${{{use_name}}}-undo` }});\n"
        f"const el = <div data-testid={{{use_name}}} />;\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(mod, "REPO_ROOT", tmp_path)
    literal = mod.collect(tmp_path / "app" / "src")["literal"]
    assert "foo-show" in literal
    assert "app/src/utils/ids.ts" in literal["foo-show"]["files"]
    assert "app/src/utils/toast.tsx" in literal["foo-show"]["files"]
    assert "foo-show-undo" in literal
    assert literal["foo-show-undo"]["files"] == {"app/src/utils/toast.tsx"}


# ── generate-and-verify against the live source tree (#1528) ─────────────────


@pytest.fixture(scope="module")
def generated_catalog() -> str:
    """The catalog rendered from the live ``app/src/`` tree.

    The catalog is not committed, so freshness is meaningless — instead we scan
    the real source and assert the generator still covers the ids system-test
    authors rely on. A regression in the scanner (e.g. dropping forwarded props)
    fails here without any dependence on a checked-in file that could go stale.
    """
    return mod.render(mod.collect())


def test_catalog_contains_a_known_literal_id(generated_catalog: str):
    assert "`connection-editor-save`" in generated_catalog
    assert "`file-row-*`" in generated_catalog


def test_catalog_contains_forwarded_sidebar_prop_ids(generated_catalog: str):
    # Ids forwarded through SidebarListItem/SidebarStatusDot props must appear in
    # the catalog even though they are never written as a literal data-testid.
    for pattern in (
        "`server-item-*`",
        "`server-name-*`",
        "`server-status-*`",
        "`server-tooltip-*`",
        "`workspace-item-*`",
        "`workspace-name-*`",
        "`tunnel-item-*`",
        "`tunnel-name-*`",
        "`tunnel-status-*`",
        "`tunnel-tooltip-*`",
    ):
        assert pattern in generated_catalog, f"{pattern} missing from catalog"


def test_catalog_contains_widened_form_ids(generated_catalog: str):
    # setAttribute, object-property, generic *TestId prop and embedded-template
    # forms all render real, harness-referenced ids (#3044).
    for pattern in (
        "`terminal-renderer-*`",
        "`server-dialog-proto-*`",
        "`storage-mode-none`",
        "`*-dont-ask-again`",
        "`dns-result-*`",
        "`connection-list-group-toggle`",
    ):
        assert pattern in generated_catalog, f"{pattern} missing from catalog"


def test_catalog_marks_how_each_template_is_matched():
    # #5341: the dynamic section says which globs are registry-expanded and which
    # are left as plain globs on purpose.
    buckets = mod.collect()
    catalog = mod.render(buckets, mod.classify_templates(buckets))
    rows = {line.split(" | ")[0]: line for line in catalog.splitlines()}
    assert "registry: " in rows["| `settings-nav-*`"]
    assert "appearance" in rows["| `settings-nav-*`"]
    assert "dynamic: file or directory name" in rows["| `file-row-*`"]
    assert "caller stem" in rows["| `*-confirm`"]


def test_catalog_lists_confirm_dialog_secondary_action_ids(generated_catalog: str):
    # #8693: the secondary actions' ids were joined from a suffix at render time
    # and invisible to the catalog; as literal `testId`s they are listed exactly.
    for testid in (
        "file-editor-conflict-save-compare",
        "file-move-conflict-skip",
        "large-paste-one-line",
        "large-paste-strip-control",
    ):
        assert f"| `{testid}` |" in generated_catalog, f"{testid} missing from catalog"


def test_catalog_lists_snake_case_constant_ids(generated_catalog: str):
    # #9696: ids held in UPPER_SNAKE ``*_TEST_ID`` constants were invisible.
    for testid in (
        "connect-canceled-toast",
        "connect-canceled-retry",
        "file-trash-undo",
        "file-trash-show",
        "file-trash-show-link",
        "keybinding-reset-toast",
        "settings-reset-undo-toast",
        "settings-page-reset-undo-toast",
        "transfer-queue-indicator",
    ):
        assert f"| `{testid}` |" in generated_catalog, f"{testid} missing from catalog"
