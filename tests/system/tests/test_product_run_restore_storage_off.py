"""Product run: restoring a backup while credential storage is off (#5631).

Hand-triggered only (``scripts/internal/product-run.sh``; deselected without
``--product-run``). The UI review of run ``20261113T080834Z``
(``backup.restore``) found, with no credential storage:

1. Credentials were disabled with "Choose Master Password or OS Keychain first"
   and no way forward: the user had to cancel the restore to set up storage,
   and nothing said whether continuing would lose the credentials.
2. "Restore and restart" was a green outline (the Preview button's lingering
   success state) instead of the filled primary, and the whole modal had a
   focus ring around it.
3. The replace warning read "your current Settings" mid-sentence.

The class runs in its own fresh profile. It sets a master-password store up,
saves one SSH connection with a stored password, backs up connections, settings
and the vault (one credential), turns storage off and previews the restore: the
dialog must say "Credentials will not be restored." beside the actions, explain
why in the Credentials row with the option cards' names, and offer "Set up
storage…" — which opens the storage chooser and, once a master password is set,
re-enables Credentials. The backup must hold a credential: an empty Credentials
section folds into "N other kinds are empty" once storage is on (#7622, #7950).
No sshd (the connection never connects) and no keychain write: only the
master-password vault is used.
"""

from __future__ import annotations

import tempfile
from pathlib import Path

import pytest

from termihub_harness import (
    ConnectionsUi,
    CredentialStoreUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    unique_name,
)
from termihub_harness.credential_store_names import credential_store_name
from termihub_harness.product_run import ProductRunUi
from termihub_harness.product_run.creds_steps import CredsPhaseUi

pytestmark = [pytest.mark.product_run, pytest.mark.integration]

MASTER_PASSWORD = "product-run-restore-off-pw"
BACKUP_PASSPHRASE = "product-run-restore-off-backup"
#: The SSH connection's saved password, so the backup holds one credential (#7950).
SAVED_SECRET = "pr-restore-off-secret-4c1e"
#: The notice beside the restore actions while credentials are left out.
SKIPPED_NOTICE = "Credentials will not be restored."
#: The option cards' labels, as the Credentials row must name them; the system
#: store is named for this platform (#7183).
OPTION_NAMES = f"{credential_store_name().label} or Master password"


class TestProductRunRestoreStorageOff(
    ProductRunUi,
    CredsPhaseUi,
    CredentialStoreUi,
    SettingsUi,
    ConnectionsUi,
    SidebarUi,
    SystemTest,
):
    phase = "Restore with no storage"
    request_timeout = 90.0

    def reset_before_rerun(self) -> None:
        self.dismiss_modals("credential-storage-chooser-body", "backup-restore-title")

    def _class_names(self, test_id: str) -> str:
        return self.driver.get_attribute(test_id, "class") or ""

    def test_10_restore_with_storage_off(self):
        target = Path(tempfile.mkdtemp(prefix="thub-pr-restore-off-")) / "termihub-backup.json"
        with self.step(
            "backup.restore.storage-off",
            "Restoring with storage off says the credentials won't be restored, offers "
            "Set up storage…, and Restore is a filled button (#5631)",
            expect="#5631: the restore preview with Credentials unticked, its line 'Passwords "
            "aren't saved — choose macOS Keychain or Master password to restore them.' "
            "(#8403), a 'Set up storage…' button, 'Credentials will not be restored.' left "
            "of Cancel, and a filled 'Restore and restart' (Settings is left out by default, "
            "#5824); no focus ring around the dialog",
        ):
            self.setup_master_password_store(MASTER_PASSWORD)
            # #7950: the backup must hold a credential. An empty Credentials
            # section folds into "N other kinds are empty" once storage is set
            # up (#7622), and the .setup step grades that row.
            ssh = unique_name("pr-restore-off-ssh")
            self.switch_to_connections_sidebar()
            self.create_ssh_connection(
                ssh,
                host="127.0.0.1",
                port=2,
                username="product-run",
                password=SAVED_SECRET,
                save_password=True,
            )
            self.wait(lambda: self.find_connection(ssh), what="the saved SSH connection")
            self.back_up(target, BACKUP_PASSPHRASE, credentials=True,
                         master_password=MASTER_PASSWORD)
            self.wait_backup_written(target)
            self.switch_store("none", shot_label=None)
            rows = self.preview_restore(target, BACKUP_PASSPHRASE)
            self.evidence(f"preview: {rows}")

            problems = []
            detail = rows.get("backup-restore-credentials-detail", "")
            # #8403: "Passwords aren't saved — choose <options> to restore them."
            if "aren't saved" not in detail or OPTION_NAMES not in detail:
                problems.append(f"credentials row reads {detail!r}")
            if self.driver.get_attribute("backup-restore-include-credentials", "disabled") is None:
                problems.append("the Credentials checkbox is enabled with storage off")
            if not self.driver.exists("backup-restore-credentials-skipped"):
                problems.append("no 'Credentials will not be restored.' notice")
            else:
                notice = self.driver.get_text("backup-restore-credentials-skipped").strip()
                if notice != SKIPPED_NOTICE:
                    problems.append(f"notice reads {notice!r}")
            if not self.driver.exists("backup-restore-setup-storage"):
                problems.append("no 'Set up storage…' action")
            submit = self._class_names("backup-restore-submit")
            self.evidence(f"submit classes: {submit!r}")
            if "ui-btn--success" in submit:
                problems.append("Restore carries the Preview button's success state")
            if "ui-btn--primary" not in submit and "ui-btn--danger" not in submit:
                problems.append(f"Restore is not a filled button: {submit!r}")
            if self.driver.exists("backup-restore-replace-warning"):
                warning = self.driver.get_text("backup-restore-replace-warning")
                if "current Settings" in warning:  # unbound: the wrong capitalisation this check looks for
                    problems.append(f"replace warning not in sentence case: {warning!r}")
            self.shot(label="preview")
            assert not problems, "; ".join(problems)

        with self.step(
            "backup.restore.storage-off.setup",
            "Set up storage… opens the storage chooser; after a master password is set, "
            "Credentials can be restored (#5631)",
            expect="#5631: the restore preview again, Credentials ticked with its counts, no "
            "'Credentials will not be restored.' notice",
        ):
            self.require("backup.restore.storage-off")
            self.driver.click("backup-restore-setup-storage")
            self.wait(
                lambda: self.driver.exists("credential-storage-chooser-body"),
                what="the storage chooser",
            )
            self.shot(label="chooser")
            self.driver.click("credential-storage-chooser-option-master_password")
            self.driver.click("credential-storage-chooser-continue")
            self.wait(
                lambda: self.driver.exists("credential-storage-chooser-master-password-input"),
                what="the master-password step",
            )
            self.driver.type("credential-storage-chooser-master-password-input", MASTER_PASSWORD)
            self.driver.type(
                "credential-storage-chooser-master-password-confirm-input", MASTER_PASSWORD
            )
            self.driver.click("credential-storage-chooser-continue")
            self.wait(
                lambda: not self.driver.exists("credential-storage-chooser-body"),
                what="the chooser to close",
            )
            self.wait(
                lambda: self.driver.get_attribute(
                    "backup-restore-include-credentials", "aria-checked"
                ) == "true",
                what="Credentials to be restorable",
            )
            assert not self.driver.exists("backup-restore-credentials-skipped"), (
                "the 'not restored' notice stayed after storage was set up"
            )
            assert not self.driver.exists("backup-restore-setup-storage")
            self.evidence(
                "credentials: " + self.driver.get_text("backup-restore-credentials-detail").strip()
            )
            self.shot(label="credentials-enabled")
            self.driver.click("modal-close")
