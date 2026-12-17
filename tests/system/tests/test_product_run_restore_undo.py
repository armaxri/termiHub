"""Product run: restore, restart, undo restore, restart (#6819).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). #6811 saves an encrypted safety copy before a restore and
offers **Undo restore** in a notice after the restart. Rust, vitest and visual
tests cover the parts; this class walks the real flow across two restarts and
grades each screen:

1. **isolation**: the app runs in the run's own keychain namespace
   (``TERMIHUB_DEV_NAME=product-run-<id>``) with a scratch ``HOME`` /
   ``XDG_*`` / ``HISTFILE``. Every later step requires this one, so nothing
   is restored (and no safety-copy key is written) unless the namespace is the
   run's own: the user's real ``termiHub*`` keychain items are never touched.
2. **restore**: back up one connection plus a saved password, add a second
   connection, restore Connections with **Replace** (safety copy on), and let
   termiHub restart.
3. **notice**: "Backup restored" names the backup file and the parts; the
   added connection is gone; the copy is in ``restore-safety/``. The run is in
   master-password mode, so the copy's key is wrapped with the vault key in
   ``restore-safety/keys/<id>.json`` (#7673), not in the run's keychain service
   (``termiHub-restore-safety-copy-dev-<run>``).
4. **undo**: Undo restore asks first, then "Undo and restart".
5. **undone**: "Restore undone" names the backup; the replaced connection is
   back; ``restore-safety/`` holds no copy, the key file is gone, and no secret of
   the run is readable anywhere in the config dir.

No sshd and no container: the SSH connection only saves its password (it never
connects). The run's keychain items are removed by ``product-run.sh`` at the
end. The grades are pure functions, graded without an app in the per-PR lane by
the tests at the bottom of this file.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import time
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

import pytest

from termihub_harness import (
    ConnectionsUi,
    CredentialStoreUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    unique_name,
)
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.creds_steps import (
    RUN_SERVICE_MARK,
    CredsPhaseUi,
    keychain_has,
    run_service,
)
from termihub_harness.product_run.ui import run_dev_name, run_recorder

MASTER_PASSWORD = "product-run-undo-restore-pw"
BACKUP_PASSPHRASE = "product-run-undo-restore-backup"
#: The SSH connection's saved password: it must never be readable on disk.
SAVED_SECRET = "pr-undo-restore-secret-7f3a"
#: The OS credential-store base name of the safety-copy keys (``safety_copy.rs``).
SAFETY_KEY_BASE = "termiHub-restore-safety-copy"
#: The safety-copy folder and file prefix in the config dir (``safety_copy.rs``).
SAFETY_DIR = "restore-safety"
COPY_PREFIX = "termihub-before-restore-"
#: Where master-password mode keeps a copy's vault-wrapped key (``safety_keys.rs``, #7673).
KEYS_DIR = "keys"
#: The run namespace tags ``product-run.sh`` creates and cleans up.
RUN_DEV_NAME = re.compile(r"^product-run-[0-9][0-9A-Za-z]*$")
#: Files larger than this are not scanned for plaintext secrets.
SCAN_LIMIT = 32 * 1024 * 1024


# ── Grades (pure functions) ──────────────────────────────────────────────────
def isolation_problems(
    dev_name: str, env: Mapping[str, str], *, real_home: str | None = None
) -> list[str]:
    """Whether the app runs in the run's own keychain namespace and scratch profile, or ``[]``.

    ``dev_name`` is the run's namespace tag, ``env`` the app's launch
    environment, ``real_home`` the account's real home directory.
    """
    problems: list[str] = []
    if not RUN_DEV_NAME.match(dev_name):
        problems.append(f"the run namespace {dev_name!r} is not product-run-<id>")
    app_name = env.get("TERMIHUB_DEV_NAME", "")
    if app_name != dev_name:
        problems.append(f"the app's TERMIHUB_DEV_NAME is {app_name!r}, not {dev_name!r}")
    service = f"{SAFETY_KEY_BASE}-dev-{dev_name}"
    if RUN_SERVICE_MARK not in service:
        problems.append(f"the safety-copy key service {service!r} is not a run service")
    home = env.get("HOME", "")
    if not home:
        problems.append("the app has no HOME")
    elif real_home and os.path.realpath(home) == os.path.realpath(real_home):
        problems.append(f"the app's HOME is the real home {home!r}")
    for var in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "HISTFILE"):
        value = env.get(var, "")
        if not home or not value.startswith(home):
            problems.append(f"{var} {value!r} is not under the scratch HOME")
    return problems


def notice_problems(
    text: str, message: str, *, kind: str, source: str, parts: Iterable[str]
) -> list[str]:
    """Whether the restore notice reads right for ``kind``, or ``[]``.

    ``text`` is the whole notice (title and message), ``message`` the
    ``restore-safety-message`` line, ``kind`` ``"restored"`` or ``"undone"``.
    """
    problems: list[str] = []
    title = "Backup restored" if kind == "restored" else "Restore undone"
    if title not in text:
        problems.append(f"the notice is not titled {title!r}: {text!r}")
    if source not in message:
        problems.append(f"the notice does not name the backup {source!r}: {message!r}")
    lower = message.lower()
    for part in parts:
        if part.lower() not in lower:
            problems.append(f"the notice does not name the part {part!r}: {message!r}")
    if kind == "restored" and "you can undo this" not in lower:
        problems.append(f"the notice does not offer the undo: {message!r}")
    # #8043: one sentence and Keep / Undo restore; the safety copy is on Settings.
    if kind == "restored" and "safety copy" in text.lower():
        problems.append(f"the notice says more than the restore and its undo: {text!r}")
    if kind == "undone" and "was undone" not in message:
        problems.append(f"the notice does not say the restore was undone: {message!r}")
    return problems


#: The one undo-restore confirm, asked by the notice and by Settings (#8049).
UNDO_DIALOG = "undo-restore-dialog"
UNDO_CONFIRM = "undo-restore-confirm"
UNDO_TITLE = "Undo restore?"
UNDO_BUTTONS = ("Cancel", "Undo and restart")


def undo_confirm_problems(text: str, *, parts: Iterable[str]) -> list[str]:
    """Whether the shared undo-restore confirm reads right, or ``[]``.

    ``text`` is the whole dialog (title, message and buttons).
    """
    problems: list[str] = []
    if UNDO_TITLE not in text:
        problems.append(f"the confirm is not titled {UNDO_TITLE!r}: {text!r}")
    lower = text.lower()
    for part in parts:
        if part.lower() not in lower:
            problems.append(f"the confirm does not name the part {part!r}: {text!r}")
    if "restarts termihub" not in lower:
        problems.append(f"the confirm does not say termiHub restarts: {text!r}")
    for label in UNDO_BUTTONS:
        if label not in text:
            problems.append(f"the confirm has no {label!r} button: {text!r}")
    return problems


def safety_copies(config_dir: Path) -> list[str]:
    """The safety-copy files in ``restore-safety/`` (names only)."""
    folder = config_dir / SAFETY_DIR
    if not folder.is_dir():
        return []
    return sorted(p.name for p in folder.iterdir() if p.name.startswith(COPY_PREFIX))


def wrapped_key_file(config_dir: Path, copy_id: str) -> Path:
    """The vault-wrapped key of the copy ``copy_id`` in master-password mode (#7673)."""
    return config_dir / SAFETY_DIR / KEYS_DIR / f"{copy_id}.json"


def key_placement_problems(
    config_dir: Path, copy_id: str, *, in_keychain: bool | None, removed: bool
) -> list[str]:
    """Whether a master-password-mode copy's key is where #7673 puts it, or ``[]``.

    The key is wrapped with the vault key in ``restore-safety/keys/<id>.json``
    and never in the OS keychain. ``removed``: after the undo the key file is
    gone. ``in_keychain`` is the keychain lookup (``None`` where none ran).
    """
    problems: list[str] = []
    path = wrapped_key_file(config_dir, copy_id)
    rel = path.relative_to(config_dir).as_posix()
    if removed and path.exists():
        problems.append(f"the copy's wrapped key {rel} is left")
    if not removed and not path.is_file():
        problems.append(f"the copy's wrapped key {rel} is missing")
    if in_keychain:
        problems.append("the copy's key is in the OS keychain; master-password mode wraps it")
    return problems


def stored_notice(config_dir: Path) -> dict[str, Any] | None:
    """The app's stored notice (``restore-safety/notice.json``), or ``None``."""
    try:
        doc = json.loads((config_dir / SAFETY_DIR / "notice.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) else None


def plaintext_hits(root: Path, secrets: Iterable[str]) -> list[str]:
    """``<file>: <secret>`` for every secret readable in a file under ``root``."""
    needles = [(s, s.encode("utf-8")) for s in secrets if s]
    hits: list[str] = []
    for path in sorted(root.rglob("*")):
        try:
            if not path.is_file() or path.is_symlink() or path.stat().st_size > SCAN_LIMIT:
                continue
            blob = path.read_bytes()
        except OSError:
            continue
        for secret, raw in needles:
            if raw in blob:
                hits.append(f"{path.relative_to(root)}: {secret}")
    return hits


def _real_home() -> str | None:
    if sys.platform.startswith("win"):
        return os.environ.get("USERPROFILE")
    import pwd  # POSIX-only

    return pwd.getpwuid(os.getuid()).pw_dir


# ── The class ────────────────────────────────────────────────────────────────
@pytest.mark.product_run
@pytest.mark.integration
class TestProductRunRestoreUndo(
    ProductRunUi,
    CredsPhaseUi,
    CredentialStoreUi,
    SettingsUi,
    ConnectionsUi,
    SidebarUi,
    SystemTest,
):
    phase = "Undo restore"
    request_timeout = 90.0

    def reset_before_rerun(self) -> None:
        self.dismiss_modals("backup-restore-title")

    def _notice(self) -> tuple[str, str]:
        self.wait(
            lambda: self.driver.exists("restore-safety-notice"),
            timeout=60.0,
            what="the restore notice",
        )
        return (
            self.driver.get_text("restore-safety-notice").strip(),
            self.driver.get_text("restore-safety-message").strip(),
        )

    def _unlock_if_asked(self, window: float = 10.0) -> None:
        """A restarted app may ask for the master password; answer it."""
        deadline = time.monotonic() + window
        while time.monotonic() < deadline:
            if self.driver.exists("unlock-dialog-input"):
                self.evidence("the restarted app asks for its master password")
                self.handle_unlock_dialog(MASTER_PASSWORD)
                return
            time.sleep(0.5)

    def _key_service(self) -> str:
        return run_service(SAFETY_KEY_BASE)

    def _key_problems(self, record: Mapping[str, Any], *, removed: bool) -> list[str]:
        """Where the copy's key is: the run is in master-password mode (#7673, #7951)."""
        copy_id = str(record.get("id") or "")
        if not copy_id:
            return ["the notice record has no copy id"]
        in_keychain = None
        if sys.platform == "darwin":
            in_keychain = keychain_has(self._key_service(), copy_id)
        else:
            self.evidence("keychain lookup is macOS-only; only the wrapped key file is graded")
        keys = wrapped_key_file(self.config_dir, copy_id).parent
        listing = sorted(p.name for p in keys.iterdir()) if keys.is_dir() else []
        self.evidence(f"{SAFETY_DIR}/{KEYS_DIR}/: {listing}; in keychain: {in_keychain}")
        return key_placement_problems(
            self.config_dir, copy_id, in_keychain=in_keychain, removed=removed
        )

    def test_10_restore_restart_undo_restart(self):
        kept = unique_name("pr-undo-kept")
        ssh = unique_name("pr-undo-ssh")
        added = unique_name("pr-undo-added")
        target = Path(tempfile.mkdtemp(prefix="thub-pr-undo-restore-")) / "termihub-backup.json"
        record: dict[str, Any] = {}

        with self.step(
            "backup.undo.isolation",
            "The run's own keychain namespace and scratch profile (never the real keychain)",
            expect="the main window of the run's fresh profile",
        ):
            dev_name = run_dev_name(run_recorder().run_dir)
            env = self.app.launch_env()
            self.evidence(
                f"namespace {dev_name}; key service {self._key_service()}; HOME {env.get('HOME')}"
            )
            problems = isolation_problems(dev_name, env, real_home=_real_home())
            if self._key_service() != f"{SAFETY_KEY_BASE}-dev-{dev_name}":
                problems.append(f"the run's key service is {self._key_service()!r}")
            assert not problems, "; ".join(problems)

        with self.step(
            "backup.undo.restore",
            "Restore Connections with Replace and a safety copy, then termiHub restarts (#6811)",
            expect="the restore preview: Connections ticked on Replace, Credentials ticked, "
            "'Save a safety copy first, so this restore can be undone' ticked, the warning ends "
            "'Your current setup is saved first, so you can undo this restore.', a blue "
            "'Restore and restart'",
        ):
            self.require("backup.undo.isolation")
            self.setup_master_password_store(MASTER_PASSWORD)
            self.switch_to_connections_sidebar()
            self.create_local_connection(kept)
            self.create_ssh_connection(
                ssh,
                host="127.0.0.1",
                port=2,
                username="product-run",
                password=SAVED_SECRET,
                save_password=True,
            )
            self.wait(lambda: self.find_connection(ssh), what="the saved SSH connection")
            self.back_up(
                target, BACKUP_PASSPHRASE, credentials=True, master_password=MASTER_PASSWORD
            )
            self.wait_backup_written(target)
            # Made after the backup: Replace removes it, Undo restore brings it back.
            self.switch_to_connections_sidebar()
            self.create_local_connection(added)
            self.wait(
                lambda: self.find_connection(added), what="the connection the restore replaces"
            )

            rows = self.preview_restore(target, BACKUP_PASSPHRASE)
            self.evidence(f"preview: {rows}")
            self._toggle("backup-restore-include-connections", True)
            self.driver.select("backup-restore-mode-connections", "replace")
            if self.driver.exists("backup-restore-include-settings"):
                self._toggle("backup-restore-include-settings", False)
            if self.driver.exists("backup-restore-include-credentials"):
                self._toggle("backup-restore-include-credentials", True)
            self._toggle("backup-restore-safety-copy", True)
            self.wait(
                lambda: self.driver.exists("backup-restore-replace-warning"),
                what="the replace warning",
            )
            warning = self.driver.get_text("backup-restore-replace-warning").strip()
            self.evidence(f"warning: {warning!r}")
            submit = self.driver.get_attribute("backup-restore-submit", "class") or ""
            self.shot(label="preview")
            assert warning.endswith("so you can undo this restore."), warning
            assert "ui-btn--danger" not in submit, f"an undoable restore is red: {submit!r}"
            self.driver.click("backup-restore-submit")
            self.adopt_app_self_restart(timeout=120.0)

        with self.step(
            "backup.undo.notice",
            "After the restart a notice names the backup and the parts and offers Undo restore",
            expect="the 'Backup restored' notice in one sentence: 'Restored connections from "
            "termihub-backup.json. You can undo this until <date>.' with Keep and a primary "
            "Undo restore, nothing else; the connection made after the backup is gone",
        ):
            self.require("backup.undo.restore")
            self._unlock_if_asked()
            text, message = self._notice()
            self.evidence(f"notice: {text!r}")
            problems = notice_problems(
                text, message, kind="restored", source=target.name, parts=["connections"]
            )
            stored = stored_notice(self.config_dir) or {}
            record.update(stored.get("record") or {})
            self.evidence(f"record: {record}")
            copies = safety_copies(self.config_dir)
            self.evidence(f"{SAFETY_DIR}/: {copies}")
            if record.get("fileName") not in copies:
                problems.append(f"the copy {record.get('fileName')!r} is not in {copies}")
            problems += self._key_problems(record, removed=False)
            self.switch_to_connections_sidebar()
            self.wait(lambda: self.find_connection(kept), what="the restored connection")
            if self.find_connection(added) is not None:
                problems.append(f"Replace kept {added!r}, which is not in the backup")
            self.shot(label="notice")
            assert not problems, "; ".join(problems)

        with self.step(
            "backup.undo.confirm",
            "Undo restore asks first, then undoes and restarts",
            expect="the shared 'Undo restore?' dialog (the same one Settings ▸ Backup & restore "
            "asks): 'Undo restore puts your previous connections, credentials included, back and "
            "restarts termiHub. Save any open work first.' with Cancel and 'Undo and restart'",
        ):
            self.require("backup.undo.notice")
            # Undo puts credentials back, so the vault must be open for the import.
            if self.credential_store_locked():
                self.unlock_credential_store(MASTER_PASSWORD)
            self.driver.click("restore-safety-undo")
            self.wait(
                lambda: self.driver.exists(UNDO_CONFIRM),
                what="the undo confirmation",
            )
            confirm = self.driver.get_text(UNDO_DIALOG).strip()
            self.evidence(f"confirm: {confirm!r}")
            self.shot(label="confirm")
            problems = undo_confirm_problems(confirm, parts=["connections"])
            assert not problems, "; ".join(problems)
            self.driver.click(UNDO_CONFIRM)
            self.adopt_app_self_restart(timeout=120.0)

        with self.step(
            "backup.undo.undone",
            "After the second restart the replaced connections are back and the copy is gone",
            expect="the 'Restore undone' notice: 'The restore of termihub-backup.json was "
            "undone. Your previous connections are back.' with Close; all three connections in "
            "the sidebar",
        ):
            self.require("backup.undo.confirm")
            self._unlock_if_asked()
            text, message = self._notice()
            self.evidence(f"notice: {text!r}")
            problems = notice_problems(
                text, message, kind="undone", source=target.name, parts=["connections"]
            )
            self.switch_to_connections_sidebar()
            for name in (kept, ssh, added):
                self.wait(lambda n=name: self.find_connection(n), what=f"the {name!r} connection")
            self.shot(label="undone")
            self.driver.click("restore-safety-close")
            self.wait(
                lambda: not self.driver.exists("restore-safety-notice"), what="the notice to close"
            )
            assert not problems, "; ".join(problems)

        with self.step(
            "backup.undo.clean",
            "Nothing is left behind: no safety copy, no key, no readable secret in the config dir",
            expect="the main window after the notice closed",
        ):
            self.require("backup.undo.undone")
            copies = safety_copies(self.config_dir)
            self.evidence(f"{SAFETY_DIR}/ after the undo: {copies}")
            problems = [f"a safety copy is left: {name}" for name in copies]
            # The key is deleted when the notice is read after the undo.
            problems += self._key_problems(record, removed=True)
            hits = plaintext_hits(
                self.config_dir, (SAVED_SECRET, MASTER_PASSWORD, BACKUP_PASSPHRASE)
            )
            self.evidence(f"plaintext scan of {self.config_dir}: {hits or 'clean'}")
            problems += [f"readable secret: {hit}" for hit in hits]
            assert not problems, "; ".join(problems)


# ── Per-PR grade checks (no app) ─────────────────────────────────────────────
def _env(home: str, dev_name: str = "product-run-20261207T101500Z") -> dict[str, str]:
    return {
        "HOME": home,
        "XDG_CONFIG_HOME": f"{home}/.config",
        "XDG_DATA_HOME": f"{home}/.local/share",
        "XDG_STATE_HOME": f"{home}/.local/state",
        "HISTFILE": f"{home}/.zsh_history",
        "TERMIHUB_DEV_NAME": dev_name,
    }


def test_the_run_namespace_and_scratch_profile_pass(tmp_path):
    env = _env(str(tmp_path / "home"))
    assert isolation_problems("product-run-20261207T101500Z", env, real_home="/Users/x") == []


def test_a_real_or_missing_namespace_is_refused():
    # No namespace means the release names, i.e. the user's real keychain items.
    problems = isolation_problems("", _env("/tmp/scratch", dev_name=""))
    assert problems == [
        "the run namespace '' is not product-run-<id>",
        "the safety-copy key service 'termiHub-restore-safety-copy-dev-' is not a run service",
    ]
    # A dev checkout's namespace is isolated, but not the run's own: refused too.
    assert isolation_problems("dev7", _env("/tmp/scratch", "dev7"))[0].startswith(
        "the run namespace 'dev7'"
    )


def test_a_mismatched_app_namespace_is_named():
    env = _env("/tmp/scratch", dev_name="product-run-other")
    assert isolation_problems("product-run-20261207T101500Z", env) == [
        "the app's TERMIHUB_DEV_NAME is 'product-run-other', not 'product-run-20261207T101500Z'"
    ]


def test_the_real_home_is_refused(tmp_path):
    env = _env(str(tmp_path))
    problems = isolation_problems(
        "product-run-20261207T101500Z", env, real_home=str(tmp_path)
    )
    assert problems == [f"the app's HOME is the real home {str(tmp_path)!r}"]


def test_a_history_file_outside_the_scratch_home_is_named():
    env = {**_env("/tmp/scratch"), "HISTFILE": "/Users/x/.zsh_history"}
    assert isolation_problems("product-run-20261207T101500Z", env) == [
        "HISTFILE '/Users/x/.zsh_history' is not under the scratch HOME"
    ]


RESTORED = "Restored connections from termihub-backup.json. You can undo this until Jan 16, 2027."
UNDONE = "The restore of termihub-backup.json was undone. Your previous connections are back."


def test_the_restored_and_undone_notices_pass():
    assert notice_problems(
        f"Backup restored {RESTORED}", RESTORED,
        kind="restored", source="termihub-backup.json", parts=["Connections"],
    ) == []
    assert notice_problems(
        f"Restore undone {UNDONE}", UNDONE,
        kind="undone", source="termihub-backup.json", parts=["connections"],
    ) == []


def test_a_notice_that_explains_the_safety_copy_is_named():
    # The pre-#8043 notice: the safety copy explained, a button explained in prose.
    old = (
        "Restored connections from termihub-backup.json. A safety copy of your previous "
        "setup was saved, so you can undo this restore."
    )
    text = f"Backup restored {old} Keep safety copy closes this notice. Show safety copy"
    assert notice_problems(
        text, old, kind="restored", source="termihub-backup.json", parts=["connections"]
    ) == [f"the notice says more than the restore and its undo: {text!r}"]


def test_a_wrong_notice_is_named():
    problems = notice_problems(
        f"Backup restored {UNDONE}", UNDONE,
        kind="restored", source="other.json", parts=["settings"],
    )
    assert problems == [
        f"the notice does not name the backup 'other.json': {UNDONE!r}",
        f"the notice does not name the part 'settings': {UNDONE!r}",
        f"the notice does not offer the undo: {UNDONE!r}",
    ]
    assert notice_problems(
        f"Backup restored {RESTORED}", RESTORED,
        kind="undone", source="termihub-backup.json", parts=[],
    ) == [
        f"the notice is not titled 'Restore undone': {'Backup restored ' + RESTORED!r}",
        f"the notice does not say the restore was undone: {RESTORED!r}",
    ]


CONFIRM = (
    "Undo restore? Undo restore puts your previous connections, credentials included, back "
    "and restarts termiHub. Save any open work first. Cancel Undo and restart"
)


def test_the_shared_undo_confirm_passes():
    assert undo_confirm_problems(CONFIRM, parts=["Connections"]) == []


def test_a_wrong_undo_confirm_is_named():
    # The pre-#8049 inline question: the notice's own buttons, no dialog title.
    old = "Undo restore puts your previous connections back and restarts termiHub. Cancel"
    assert undo_confirm_problems(old, parts=["settings"]) == [
        f"the confirm is not titled 'Undo restore?': {old!r}",
        f"the confirm does not name the part 'settings': {old!r}",
        f"the confirm has no 'Undo and restart' button: {old!r}",
    ]


def test_safety_copies_and_the_stored_notice_are_read(tmp_path):
    assert safety_copies(tmp_path) == []
    assert stored_notice(tmp_path) is None
    folder = tmp_path / SAFETY_DIR
    folder.mkdir()
    (folder / "copies.json").write_text("[]", encoding="utf-8")
    (folder / f"{COPY_PREFIX}2026-12-07-abc.json").write_text("{}", encoding="utf-8")
    (folder / "notice.json").write_text(
        json.dumps({"kind": "restored", "record": {"id": "abc", "fileName": "f.json"}}),
        encoding="utf-8",
    )
    assert safety_copies(tmp_path) == [f"{COPY_PREFIX}2026-12-07-abc.json"]
    assert stored_notice(tmp_path)["record"]["id"] == "abc"


def test_plaintext_secrets_are_found_anywhere_under_the_config_dir(tmp_path):
    (tmp_path / "sub").mkdir()
    (tmp_path / "connections.json").write_text('{"name": "x"}', encoding="utf-8")
    (tmp_path / "sub" / "leak.log").write_bytes(b"... " + SAVED_SECRET.encode() + b" ...")
    assert plaintext_hits(tmp_path, [SAVED_SECRET, MASTER_PASSWORD, ""]) == [
        f"{Path('sub') / 'leak.log'}: {SAVED_SECRET}"
    ]
    assert plaintext_hits(tmp_path, [MASTER_PASSWORD]) == []


def test_a_wrapped_key_beside_the_copy_passes(tmp_path):
    # #7951: master-password mode keeps the key in restore-safety/keys/<id>.json.
    wrapped_key_file(tmp_path, "abc").parent.mkdir(parents=True)
    wrapped_key_file(tmp_path, "abc").write_text("{}", encoding="utf-8")
    assert key_placement_problems(tmp_path, "abc", in_keychain=False, removed=False) == []
    assert key_placement_problems(tmp_path, "abc", in_keychain=None, removed=False) == []


def test_a_missing_or_keychain_key_fails(tmp_path):
    assert key_placement_problems(tmp_path, "abc", in_keychain=True, removed=False) == [
        "the copy's wrapped key restore-safety/keys/abc.json is missing",
        "the copy's key is in the OS keychain; master-password mode wraps it",
    ]


def test_a_key_left_after_the_undo_fails(tmp_path):
    assert key_placement_problems(tmp_path, "abc", in_keychain=False, removed=True) == []
    wrapped_key_file(tmp_path, "abc").parent.mkdir(parents=True)
    wrapped_key_file(tmp_path, "abc").write_text("{}", encoding="utf-8")
    assert key_placement_problems(tmp_path, "abc", in_keychain=None, removed=True) == [
        "the copy's wrapped key restore-safety/keys/abc.json is left"
    ]
