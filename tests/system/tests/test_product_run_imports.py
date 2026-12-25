"""Product run, phase: Settings ▸ Import & migration (#5518).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). Every importer on the page runs against a fixture, with a
capture and an ``expect`` line per step for the UI review. No Docker, no server
and nothing from the user's own files. The fixtures are in
:mod:`termihub_harness.product_run.imports`.

* ``import.import-page.sections``: the page shows every importer and says that no
  MobaXterm configuration was found on this (non-Windows) machine.
* ``import.ssh-config-import.*``: the run's scratch ``HOME`` gets its own
  ``~/.ssh/config``. The dialog lists the three concrete hosts with their target
  and jump host (and no pattern block). Importing them into a folder saves
  them with user, host, port and jump chain. Importing the same config again
  adds nothing: every host is marked as already in the folder and skipped
  (#6698).
* ``import.inventory-import.onboard``: a CSV inventory onboarded with one of the
  imported hosts as the template. The host that is already in the folder is
  skipped, and a notice says so.
* ``import.json-import.*``: a termiHub connections export is previewed ("Found 2
  connections, 1 folder") and imported. A second export holding the same two
  plus one new connection reports "Imported 1 connection, skipped 2 that
  already exist".
* ``import.mobaxterm-import.*``: the committed synthetic MobaXterm fixture is picked
  through the stubbed file dialog. The preview shows type, target and folder
  per session and puts the Browser session under "Not imported" with its
  reason. The import recreates the folders, resolves the key path into the
  scratch home and stores no password.
* ``import.import-sidebar.rows``: every imported connection has a visible row in the
  Connections sidebar.

The ``test_grade_*`` functions grade the fixtures and helpers without an app
and run in the normal lane.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Optional

import pytest

from termihub_harness import ConnectionsUi, SettingsUi, SidebarUi, SystemTest, TabsUi
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.imports import (
    INVENTORY_ADDED,
    INVENTORY_CSV,
    INVENTORY_SKIPPED,
    JSON_FIRST,
    JSON_FOLDER,
    JSON_SECOND,
    SSH_CONFIG,
    SSH_HOSTS,
    connections_export,
    expected_json_summary,
    expected_preview,
    fleet_skip_problems,
    hidden_rows,
    ssh_import_problems,
    ssh_row_problems,
    write_export,
    write_ssh_config,
)
from termihub_harness.ui.lookups import (
    connection_item_testid,
    connections,
    folder_toggle_testid,
    folders,
)

_FIXTURES = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "mobaxterm"
_MOBA_INI = _FIXTURES / "MobaXterm.ini"
#: The fixture's ``[Passwords]`` value: it must never reach termiHub.
_PASSWORD_TRAP = "SYNTHETIC-NOT-A-PASSWORD-4960"
#: Preview rows by session key, as ``(name, meta line)`` (``test_mobaxterm_import.py``).
_MOBA_ROWS = {
    "moba-0": ("Example Telnet", "Telnet · 192.0.2.10:2323"),
    "moba-2": ("Example SSH", "SSH · demo@ssh.example.com:2222 · Example Lab"),
    "moba-3": ("Example Serial", "Serial · COM3 @ 115200 · Example Lab / Consoles"),
}
_MOBA_SKIPPED = ("moba-1", "Example Docs", "termiHub has no Browser connection type.")

SSH_FOLDER = "PR ssh config"
MOBA_FOLDER = "PR MobaXterm"
SECTIONS = ("ssh-config", "inventory", "json", "automations", "mobaxterm", "backup")
TOAST_REGION = "toast-region"


# ── app-free grade tests ──────────────────────────────────────────────────
def test_grade_the_ssh_config_never_goes_into_the_real_home(tmp_path):
    with pytest.raises(ValueError):
        write_ssh_config(tmp_path, real_home=tmp_path)
    path = write_ssh_config(tmp_path / "scratch", real_home=tmp_path)
    assert path == tmp_path / "scratch" / ".ssh" / "config"
    assert path.read_text(encoding="utf-8") == SSH_CONFIG
    assert path.stat().st_mode & 0o777 == 0o600


def test_grade_the_fixture_names_every_expected_host_and_only_invented_ones():
    for alias in SSH_HOSTS:
        assert f"Host {alias}\n" in SSH_CONFIG
    hosts = [ln.split()[1] for ln in SSH_CONFIG.splitlines() if ln.strip().startswith("HostName")]
    assert hosts and all(h.endswith(".example.test") for h in hosts)
    rows = [ln.split(",")[0] for ln in INVENTORY_CSV.splitlines()[1:]]
    assert all(h.endswith(".example.test") for h in rows)


def _good_rows() -> dict[str, Optional[str]]:
    return {
        "pr-bastion": "pr-bastionjump@bastion.example.test:2201",
        "pr-web": "pr-webdeploy@web.example.test",
        "pr-db": "pr-dbdba@db.example.test:2222 · via bastion.example.test",
    }


def test_grade_ssh_rows_pass_and_name_what_is_wrong():
    assert ssh_row_problems(_good_rows(), "3 of 3 hosts selected") == []
    rows = _good_rows()
    rows["pr-db"] = "pr-dbdba@db.example.test:2222"
    rows["pr-web"] = None
    rows["*.example.test"] = "*.example.test"
    problems = ssh_row_problems(rows, "0 of 3 hosts selected")
    assert "pr-web is not listed" in problems
    assert any("does not say it goes via bastion.example.test" in p for p in problems)
    assert "pattern blocks offered as hosts: ['*.example.test']" in problems
    assert any("not '3 of 3 hosts selected'" in p for p in problems)


def _ssh_conn(user: str, host: str, port: int, hops: list[str]) -> dict[str, Any]:
    config: dict[str, Any] = {"username": user, "host": host, "port": port}
    if hops:
        config["proxyJump"] = [{"host": h, "port": 2201} for h in hops]
    return {"config": {"type": "ssh", "config": config}}


def test_grade_imported_ssh_connections():
    assert ssh_import_problems(_ssh_conn("dba", "db.example.test", 2222,
                                         ["bastion.example.test"]), "pr-db") == []
    assert ssh_import_problems(_ssh_conn("deploy", "web.example.test", 22, []), "pr-web") == []
    assert ssh_import_problems(None, "pr-web") == ["pr-web was not imported"]
    problems = ssh_import_problems(_ssh_conn("dba", "db.example.test", 22, []), "pr-db")
    assert len(problems) == 2 and "jumps via []" in problems[1]


def test_grade_the_onboarding_skip_notice():
    assert fleet_skip_problems("Skipped 1 host already present in this folder.") == []
    assert fleet_skip_problems("") != []


def test_grade_the_json_export_and_its_wording():
    doc = connections_export(JSON_FOLDER, JSON_FIRST)
    folder = doc["children"][0]
    assert folder["type"] == "folder" and folder["name"] == JSON_FOLDER
    assert [c["name"] for c in folder["children"]] == list(JSON_FIRST)
    assert json.loads(json.dumps(doc)) == doc
    assert expected_preview(2, 1) == "Found 2 connections, 1 folder"
    assert expected_preview(1, 0) == "Found 1 connection"
    assert expected_json_summary(2, 0) == "Imported 2 connections"
    assert expected_json_summary(1, 2) == "Imported 1 connection, skipped 2 that already exist"
    assert expected_json_summary(1, 1) == "Imported 1 connection, skipped 1 that already exists"
    assert (
        expected_json_summary(1, 2, "Work")
        == "Imported 1 connection into Work, skipped 2 that already exist"
    )
    assert expected_json_summary(0, 3) == "Nothing imported — all 3 connections already exist"
    assert expected_json_summary(0, 1) == "Nothing imported — the connection already exists"


def test_grade_the_json_files_add_one_and_skip_two():
    assert set(JSON_FIRST) < set(JSON_SECOND)
    assert len(set(JSON_SECOND) - set(JSON_FIRST)) == 1


def test_grade_hidden_rows():
    shown = {"rect": {"width": 200.0, "height": 22.0}}
    flat = {"rect": {"width": 200.0, "height": 0.0}}
    assert hidden_rows({"a": shown, "b": None, "c": flat}) == ["b", "c"]


def test_grade_the_mobaxterm_fixture_is_committed():
    text = _MOBA_INI.read_text(encoding="utf-8", errors="replace")
    assert _PASSWORD_TRAP in text, "the password trap the import must drop"
    for name, _meta in _MOBA_ROWS.values():
        assert name in text


# ── live phase ────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
@pytest.mark.skipif(sys.platform.startswith("win"), reason="MobaXterm discovery differs on Windows")
class TestProductRunImports(
    ProductRunUi, SettingsUi, SidebarUi, TabsUi, ConnectionsUi, SystemTest
):
    phase = "Import & migration"

    #: Imported connection names, in import order (for the sidebar step).
    imported: dict[str, str] = {}
    ssh_folder_id: str = ""
    moba_folder_id: str = ""

    @classmethod
    def extra_app_env(cls, request: pytest.FixtureRequest) -> dict[str, str]:
        env = super().extra_app_env(request)
        write_ssh_config(cls.profile_home)
        return env

    # ── helpers ──────────────────────────────────────────────────────────────
    def _fixture_dir(self) -> Path:
        path = self.recorder.run_dir / "imports"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def _toasts(self) -> str:
        return self.driver.get_text(TOAST_REGION) if self.driver.exists(TOAST_REGION) else ""

    def _gone(self, test_id: str) -> None:
        self.wait(lambda: not self.driver.exists(test_id), what=f"{test_id} to close")

    def _close_dialog(self, test_id: str, cancel: Optional[str] = None) -> None:
        if not self.driver.exists(test_id):
            return
        if cancel and self.driver.exists(cancel):
            self.driver.click(cancel)
        else:
            self.driver.press_key("Escape")
        self._gone(test_id)

    def _folder_path(self, folder_id: Any) -> list[str]:
        by_id = {f.get("id"): f for f in folders(self.driver)}
        names: list[str] = []
        while folder_id and folder_id in by_id:
            names.insert(0, str(by_id[folder_id].get("name")))
            folder_id = by_id[folder_id].get("parentId")
        return names

    def _in_folder(self, name: str, path: list[str]) -> Optional[dict[str, Any]]:
        conn = self.find_connection(name)
        return conn if conn and self._folder_path(conn.get("folderId")) == path else None

    def _remember(self, *names: str) -> None:
        self.imported.update({n: n for n in names})

    def _open_ssh_dialog(self) -> None:
        self.open_import_migration_action("import-migration-ssh-config-btn")
        self.wait(
            lambda: self.driver.exists("bulk-ssh-import-list"), what="the ~/.ssh/config hosts"
        )

    def _import_json(self, path: Path, summary: str) -> tuple[str, str]:
        """Pick ``path`` on the page, read the preview, import; return the preview
        line and the toasts once the result toast says ``summary`` (#8700)."""
        self.open_settings_category("import")
        self.driver.stub_native_dialog("open", path)
        self.driver.click("import-migration-json-import-btn")
        preview = self.wait(
            lambda: self.driver.exists("import-dialog-preview")
            and self.driver.get_text("import-dialog-preview"),
            what=f"the preview of {path.name}",
        )
        self.driver.click("import-submit")
        self._gone("import-dialog")
        toasts = self.wait(
            lambda: (lambda t: t if summary in t else None)(self._toasts()),
            what="the import result toast",
        )
        self.evidence(f"{path.name}: {preview!r} -> {toasts!r}")
        return preview, toasts

    # ── steps ────────────────────────────────────────────────────────────────
    def test_00_page(self):
        with self.step(
            "import.import-page.sections",
            "Settings ▸ Import & migration lists every importer",
            expect="the Import & migration page: ~/.ssh/config, CSV inventory, connections JSON, "
            "automations, MobaXterm (saying none was found here) and Backup & restore",
            expect_testid="import-migration-settings",
        ):
            self.close_all_tabs()
            self.open_settings_category("import")
            missing = [s for s in SECTIONS if not self.driver.exists(f"import-migration-{s}")]
            hint = self.wait(
                lambda: (lambda t: None if "Looking for" in t else t)(
                    self.driver.get_text("import-migration-mobaxterm-hint")
                ),
                what="MobaXterm discovery to finish",
            )
            self.evidence(f"MobaXterm hint: {hint!r}")
            assert not missing, f"sections missing: {missing}"
            assert "No MobaXterm configuration was found" in hint, hint

    def test_10_ssh_config(self):
        with self.step(
            "import.ssh-config-import.preview",
            "The ~/.ssh/config import lists the concrete hosts with target and jump host",
            expect="the 'Import from ~/.ssh/config' dialog with pr-bastion, pr-web and pr-db "
            "(pr-db 'via bastion.example.test'), all 3 selected and 'Import 3' (#6698)",
            expect_testid="bulk-ssh-import-dialog",
        ):
            self.switch_to_connections_sidebar()
            folder = self.create_folder(SSH_FOLDER)
            type(self).ssh_folder_id = str(folder["id"])
            self._open_ssh_dialog()
            rows = {
                alias: self.driver.get_text(f"bulk-ssh-import-host-{alias}")
                if self.driver.exists(f"bulk-ssh-import-host-{alias}") else None
                for alias in (*SSH_HOSTS, "*.example.test", "*")
            }
            select_line = self.driver.get_text("bulk-ssh-import-dialog")
            self.evidence(f"rows: {rows}")
            self.shot()
            problems = ssh_row_problems(rows, select_line)
            label = self.driver.get_text("bulk-ssh-import").strip()
            if label != f"Import {len(SSH_HOSTS)}":
                problems.append(f"the Import button reads {label!r} with every host selected")
            assert not problems, problems
        with self.step(
            "import.ssh-config-import.import",
            "Importing all three hosts into a folder saves user, host, port and jump chain",
            expect=f"the Connections sidebar with folder {SSH_FOLDER!r} holding pr-bastion, "
            "pr-web and pr-db",
        ):
            self.require("import.ssh-config-import.preview")
            self.driver.select("bulk-ssh-import-folder", self.ssh_folder_id)
            label = self.wait(
                lambda: (lambda t: t if t == f"Import {len(SSH_HOSTS)}" else None)(
                    self.driver.get_text("bulk-ssh-import")
                ),
                what="the Import button to count the hosts",
            )
            self.evidence(f"button: {label!r}")
            self.driver.click("bulk-ssh-import")
            self._gone("bulk-ssh-import-dialog")
            problems = []
            for alias in SSH_HOSTS:
                conn = self.wait(
                    lambda a=alias: self._in_folder(a, [SSH_FOLDER]), what=f"{alias} saved"
                )
                self.evidence(f"{alias}: {conn['config']['config']}")
                problems += ssh_import_problems(conn, alias)
            self._remember(*SSH_HOSTS)
            self.switch_to_connections_sidebar()
            assert not problems, problems
        with self.step(
            "import.ssh-config-import.reimport",
            "Importing the same config into the same folder again adds nothing (#6698)",
            expect=f"the dialog with folder {SSH_FOLDER!r} picked: every host marked 'Already "
            "in this folder, skipped' with its box unticked and disabled, 'Nothing new to "
            "import' and Import disabled with that reason (#8111)",
            expect_testid="bulk-ssh-import-dialog",
        ):
            self.require("import.ssh-config-import.import")
            self._open_ssh_dialog()
            self.driver.select("bulk-ssh-import-folder", self.ssh_folder_id)
            summary = self.wait(
                lambda: (lambda t: t if "already in this folder" in t else None)(
                    self.driver.get_text("bulk-ssh-import-summary")
                ),
                what="the dialog to mark the hosts already there",
            )
            marked = [a for a in SSH_HOSTS if self.driver.exists(f"bulk-ssh-import-present-{a}")]
            self.evidence(f"summary: {summary!r}; marked: {marked}")
            self.shot()
            problems = []
            if sorted(marked) != sorted(SSH_HOSTS):
                problems.append(f"only {marked} are marked as already there")
            if self.driver.get_attribute("bulk-ssh-import", "disabled") is None:
                problems.append("Import is enabled although every host is already there")
            # A host already there is unticked and cannot be ticked (#8111).
            for alias in SSH_HOSTS:
                box = f"bulk-ssh-import-check-{alias}"
                if self.driver.get_attribute(box, "data-state") == "checked":
                    problems.append(f"{alias} is still ticked although it is already there")
                if self.driver.get_attribute(box, "disabled") is None:
                    problems.append(f"{alias} can be ticked although it is already there")
            count = self.driver.get_text("bulk-ssh-import-count").strip()
            if count != "Nothing new to import":
                problems.append(f"the selection line reads {count!r}, not 'Nothing new to import'")
            self.driver.click("bulk-ssh-cancel")
            self._gone("bulk-ssh-import-dialog")
            self.switch_to_connections_sidebar()
            if self._in_folder("pr-web (2)", [SSH_FOLDER]):
                problems.append("a duplicate 'pr-web (2)' was created")
            assert not problems, problems

    def test_20_inventory(self):
        with self.step(
            "import.inventory-import.onboard",
            "A CSV inventory onboards two hosts from a template and skips the one already there",
            expect=f"the sidebar folder {SSH_FOLDER!r} with pr-db1 and pr-db2 added, and a notice "
            "'Skipped 1 host already present in this folder.'",
        ):
            self.require("import.ssh-config-import.import")
            csv = self._fixture_dir() / "inventory.csv"
            csv.write_text(INVENTORY_CSV, encoding="utf-8")
            template = self.require_stable_connection("pr-web")
            self.open_settings_category("import")
            self.driver.stub_native_dialog("open", csv)
            self.driver.click("import-migration-csv-btn")
            self.wait(lambda: self.driver.exists("fleet-onboard-list"), what="the inventory rows")
            count = self.driver.get_text("fleet-onboard-dialog")
            self.evidence(f"dialog: {' '.join(count.split())[:300]}")
            self.driver.select("fleet-onboard-template", str(template["id"]))
            self.driver.select("fleet-onboard-folder", self.ssh_folder_id)
            rows = len(INVENTORY_ADDED) + len(INVENTORY_SKIPPED)
            # The preview counts what Add creates and names the skipped host (#6698).
            want_add = f"Add {len(INVENTORY_ADDED)}"
            add_label = self.wait(
                lambda: (lambda t: t if t == want_add else None)(
                    self.driver.get_text("fleet-onboard-import").strip()
                ),
                what=f"the Add button to read {want_add!r}",
            )
            summary = self.driver.get_text("fleet-onboard-count")
            self.evidence(f"preview: {add_label!r}; {summary!r}")
            self.shot(label="preview", expect="fleet-onboard-dialog")
            assert f"{rows} of {rows} hosts selected" in count, count
            assert f"{len(INVENTORY_SKIPPED)} already in this folder" in summary, summary
            self.driver.click("fleet-onboard-import")
            self._gone("fleet-onboard-dialog")
            problems = []
            for label, (host, port, user) in INVENTORY_ADDED.items():
                conn = self.wait(
                    lambda n=label: self._in_folder(n, [SSH_FOLDER]), what=f"{label} saved"
                )
                cfg = conn["config"]["config"]
                self.evidence(f"{label}: {cfg}")
                if cfg.get("host") != host:
                    problems.append(f"{label} host {cfg.get('host')}, not {host}")
                if port and int(cfg.get("port") or 0) != port:
                    problems.append(f"{label} port {cfg.get('port')}, not {port}")
                if user and cfg.get("username") != user:
                    problems.append(f"{label} user {cfg.get('username')}, not {user}")
            self._remember(*INVENTORY_ADDED)
            for label in INVENTORY_SKIPPED:
                if self.find_connection(label):
                    problems.append(f"{label} was added although its host is already there")
            toasts = self.wait(
                lambda: (lambda t: t if "Skipped" in t else None)(self._toasts()),
                timeout=10.0, what="the skipped-host notice",
            )
            self.evidence(f"toasts: {toasts!r}")
            problems += fleet_skip_problems(toasts)
            self.switch_to_connections_sidebar()
            assert not problems, problems

    def test_30_json(self):
        first = write_export(self._fixture_dir() / "connections-1.json", JSON_FOLDER, JSON_FIRST)
        second = write_export(self._fixture_dir() / "connections-2.json", JSON_FOLDER, JSON_SECOND)
        with self.step(
            "import.json-import.preview",
            "A connections export is previewed with its counts and imported",
            expect="the import result toast saying 'Imported 2 connections into …' with Show "
            "and Undo",
            expect_testid="connection-import-result-toast",
        ):
            summary = expected_json_summary(len(JSON_FIRST), 0, JSON_FOLDER)
            preview, _ = self._import_json(first, summary)
            self.shot()
            assert preview == expected_preview(len(JSON_FIRST), 1), preview
            for name in JSON_FIRST:
                self.wait(lambda n=name: self._in_folder(n, [JSON_FOLDER]), what=f"{name} saved")
            self._remember(*JSON_FIRST)
        with self.step(
            "import.json-import.skipped",
            "Importing an export that repeats two connections adds the new one and names the skips",
            expect="the import result toast saying 'Imported 1 connection into …, skipped 2 "
            "that already exist'",
            expect_testid="connection-import-result-toast",
        ):
            self.require("import.json-import.preview")
            new = len(set(JSON_SECOND) - set(JSON_FIRST))
            summary = expected_json_summary(new, len(JSON_FIRST), JSON_FOLDER)
            preview, _ = self._import_json(second, summary)
            self.shot()
            assert preview == expected_preview(len(JSON_SECOND), 1), preview
            self.wait(lambda: self._in_folder(JSON_SECOND[-1], [JSON_FOLDER]), what="the new one")
            names = [c.get("name") for c in connections(self.driver)]
            twice = [n for n in JSON_FIRST if names.count(n) > 1]
            assert not twice, f"skipped connections were added again: {twice}"
            self._remember(*JSON_SECOND)
        self.switch_to_connections_sidebar()

    def test_40_mobaxterm(self):
        with self.step(
            "import.mobaxterm-import.preview",
            "The MobaXterm import previews type, target and folder, and says what it skips",
            expect="the Import from MobaXterm dialog: Example Telnet, Example SSH and Example "
            "Serial selected (3 of 3), Example Docs under 'Not imported (1)' with its reason",
            expect_testid="mobaxterm-import-dialog",
        ):
            self.switch_to_connections_sidebar()
            type(self).moba_folder_id = str(self.create_folder(MOBA_FOLDER)["id"])
            self.open_import_migration_action("import-migration-mobaxterm-btn")
            self.wait(lambda: self.driver.exists("mobaxterm-import-source"), what="the dialog")
            self.driver.stub_native_dialog("open", _MOBA_INI)
            self.driver.click("mobaxterm-import-choose-file")
            self.wait(lambda: self.driver.exists("mobaxterm-import-list"), what="the preview")
            problems = []
            for key, (name, meta) in _MOBA_ROWS.items():
                text = self.driver.get_text(f"mobaxterm-import-row-{key}")
                if name not in text or meta not in text:
                    problems.append(f"{key}: {text!r} lacks {name!r} / {meta!r}")
            key, name, reason = _MOBA_SKIPPED
            skipped = self.driver.get_text("mobaxterm-import-skipped")
            self.evidence(f"not imported: {' '.join(skipped.split())!r}")
            if "Not imported (1)" not in skipped or name not in skipped or reason not in skipped:
                problems.append(f"the skipped list reads {skipped!r}")
            if self.driver.exists(f"mobaxterm-import-row-{key}"):
                problems.append(f"{name} is offered for import")
            dialog = self.driver.get_text("mobaxterm-import-dialog")
            if f"{len(_MOBA_ROWS)} of {len(_MOBA_ROWS)} sessions selected" not in dialog:
                problems.append("not every importable session starts selected")
            if self.driver.exists("mobaxterm-import-file-notes"):
                notes = self.driver.get_text("mobaxterm-import-file-notes")
                self.evidence(f"file notes: {notes!r}")
            assert not problems, problems
        with self.step(
            "import.mobaxterm-import.import",
            "Importing recreates MobaXterm's folders, resolves the key path and drops the password",
            expect=f"the sidebar folder {MOBA_FOLDER!r} with Example Telnet, Example Lab ▸ "
            "Example SSH and Example Lab ▸ Consoles ▸ Example Serial",
        ):
            self.require("import.mobaxterm-import.preview")
            self.driver.select("mobaxterm-import-folder", self.moba_folder_id)
            self.driver.click("mobaxterm-import-submit")
            self._gone("mobaxterm-import-dialog")
            root = [MOBA_FOLDER]
            self.wait(lambda: self._in_folder("Example Telnet", root), what="Example Telnet")
            ssh = self.wait(
                lambda: self._in_folder("Example SSH", [*root, "Example Lab"]), what="Example SSH"
            )
            self.wait(
                lambda: self._in_folder("Example Serial", [*root, "Example Lab", "Consoles"]),
                what="Example Serial",
            )
            self._remember(*(name for name, _ in _MOBA_ROWS.values()))
            self.switch_to_connections_sidebar()
            key_path = str(ssh["config"]["config"].get("keyPath"))
            self.evidence(f"key path: {key_path}")
            assert self.find_connection("Example Docs") is None, "the Browser session was imported"
            assert "_ProfileDir_" not in key_path, key_path
            want = self.profile_home / "keys" / "demo_ed25519"
            assert Path(key_path).resolve() == want.resolve(), f"{key_path} is not {want}"
            leaked = [
                p.name for p in Path(self.config_dir).rglob("*")
                if p.is_file() and "webview" not in str(p).lower()
                and _PASSWORD_TRAP.encode() in p.read_bytes()
            ]
            assert not leaked, f"the MobaXterm password reached {leaked}"

    def test_90_sidebar(self):
        with self.step(
            "import.import-sidebar.rows",
            "Every imported connection has a visible row in the Connections sidebar",
            expect="the Connections sidebar with the PR ssh config, PR JSON import and PR "
            "MobaXterm folders open and every imported connection listed",
        ):
            if not self.imported:
                pytest.skip("blocked: no import passed")
            self.close_all_tabs()
            self.switch_to_connections_sidebar()
            for _ in range(4):  # nested folders open one level per round
                for folder in folders(self.driver):
                    toggle = folder_toggle_testid(str(folder.get("id")))
                    if not folder.get("isExpanded") and self.driver.exists(toggle):
                        self.driver.click(toggle)
            measured: dict[str, Optional[dict[str, Any]]] = {}
            for name in self.imported:
                conn = self.find_connection(name)
                testid = connection_item_testid(str(conn["id"])) if conn else ""
                measured[name] = (
                    self.driver.measure_element(testid)
                    if testid and self.driver.exists(testid) else None
                )
            self.evidence(f"rows checked: {len(measured)}")
            hidden = hidden_rows(measured)
            assert not hidden, f"no visible sidebar row for {hidden}"
