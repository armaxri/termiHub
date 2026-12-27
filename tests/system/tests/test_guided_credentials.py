"""Guided-manual credential-store checks against the real OS stores (#913).

Each item needs the real OS credential store or a system authentication sheet
(Keychain Access, Credential Manager, Secret Service, Touch ID, Windows Hello, polkit),
which the in-webview bridge cannot see or answer. The harness does the in-app
part: it switches the store mode, saves a password through the real SSH
password prompt, and opens Settings > Passwords or Settings > Backup & restore.
The operator then answers the system sheet or looks in the OS store.

Saved passwords have one backup flow since #5860: Back up… in Backup & restore
with Credentials ticked. The older Settings > Security > Export vault button is
gone, so the export checks below confirm the system sheet on that backup.

The saved-credential *behaviour* (round-trips, re-prompt, removal, auto-lock)
is automated in ``test_credential_store.py``, and restoring a file an older
termiHub exported with Export vault in ``test_native_dialogs.py``. The checks
that only looked in the OS store are automated in ``test_os_credential_store.py``
(#4929): MT-CRED-01/02/03
(secret lands in the OS store) and MT-CRED-18 (backup restore of keychain
credentials across the startup swap, including the failed swap).

Covered: MT-CRED-11/13/14 (system authentication for a backup with saved passwords),
MT-CRED-12/15/16 (biometric unlock of the master-password store). The unlock
and password dialog spacing (MT-CRED-17) is automated by the rendered visual
checks (``tests/visual/surfaces.spec.ts``, #4928).

Run with ``./pytest.sh --manual -k guided_credentials -s``.
"""

from __future__ import annotations

import pytest

from termihub_harness import (
    ConnectionsUi,
    CredentialStoreUi,
    ManualUi,
    PasswordPromptUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    TerminalUi,
    unique_name,
)

pytestmark = [pytest.mark.integration, pytest.mark.manual]

_MASTER_PASSWORD = "guided-master-pw-913"
_SSH_SECRET = "guided-ssh-secret-913"


class TestGuidedCredentials(
    TerminalUi,
    TabsUi,
    ConnectionsUi,
    SidebarUi,
    SettingsUi,
    CredentialStoreUi,
    PasswordPromptUi,
    ManualUi,
    SystemTest,
):
    """Harness switches the store and saves a secret; operator checks the OS side."""

    # ── Helpers ──────────────────────────────────────────────────────────────
    def _store_mode(self) -> str:
        return str((self.credential_store_status() or {}).get("mode") or "")

    def _use_os_keychain(self) -> None:
        """Switch to saving passwords in the OS keychain through Settings > Passwords."""
        if self._store_mode() == "os_keychain":
            return
        self.open_settings_category("security")
        self.wait(
            lambda: self.driver.exists("storage-mode-os-keychain"),
            what="the storage-mode options",
        )
        self.choose_storage_card("storage-mode-os-keychain")
        self.confirm_store_switch("os_keychain")
        self.wait(lambda: self._store_mode() == "os_keychain", what="the OS keychain mode")

    def _save_ssh_password(self, label: str) -> str:
        """Save a password for a (server-less) SSH connection via the real prompt.

        The prompt persists the secret the moment it is answered, before the
        connect to port 1 fails, so no SSH server is needed.
        """
        name = unique_name(label)
        self.create_ssh_connection(
            name, host="127.0.0.1", port=1, username="guided", auth_method="password"
        )
        self.switch_to_connections_sidebar()
        self.connect_connection(name)
        self.wait(lambda: self.driver.exists("password-prompt-input"), what="the password prompt")
        self.driver.type("password-prompt-input", _SSH_SECRET)
        checkbox = "password-prompt-save-checkbox"
        self.wait(lambda: self.driver.exists(checkbox), what="the Save password box")
        if self.driver.get_attribute(checkbox, "aria-checked") != "true":
            self.driver.click(checkbox)
        self.driver.click("password-prompt-connect")
        self.close_all_tabs()
        return name

    def _keychain_with_one_secret(self, label: str) -> str:
        self.close_all_tabs()
        self._use_os_keychain()
        return self._save_ssh_password(label)

    def _open_backup_restore(self) -> None:
        """Open Settings > Backup & restore, where Back up… includes saved passwords."""
        self.open_settings_category("backup")
        self.wait(lambda: self.driver.exists("backup-export-btn"), what="the Back up button")

    # ── MT-CRED-11/13/14: system authentication for a keychain backup ────────
    @pytest.mark.manual(platforms=["macos"])
    def test_macos_keychain_export_asks_touch_id_every_time(self):
        """MT-CRED-11."""
        self._keychain_with_one_secret("cred-touchid-export")
        self._open_backup_restore()
        self.manual_step(
            "In Settings > Backup & restore click Back up…, keep Credentials ticked, click "
            "Next, enter a passphrase twice and click Save backup…. Choose where to save, "
            "then touch the sensor in the system sheet. Back up again, choose where to save "
            "and click Cancel in the system sheet. Back up once more and choose Use "
            "Password… with your login password.",
            "The save location is asked first, then a system sheet on every backup with "
            "Credentials; Touch ID or the login password writes the file; Cancel shows "
            "'System authentication was cancelled' with a 'Back up without passwords' link "
            "and writes no file.",
        )

    @pytest.mark.manual(platforms=["windows"])
    def test_windows_hello_export_and_unlock(self):
        """MT-CRED-13."""
        self._keychain_with_one_secret("cred-hello-export")
        self._open_backup_restore()
        self.manual_step(
            "In Settings > Backup & restore click Back up…, keep Credentials ticked, click "
            "Next, enter a passphrase twice and click Save backup…. Choose where to save, "
            "then verify in the Windows Hello dialog. Back up once more the same way.",
            "The save location is asked first; the Hello dialog then appears in front of "
            "termiHub each time and both saves succeed.",
        )
        self.setup_master_password_store(_MASTER_PASSWORD)
        self.open_settings_category("security")
        self.manual_step(
            "Passwords are now saved with a master password. In Settings > Passwords turn "
            "on Unlock with Windows Hello, lock (click Unlocked in the status bar) and "
            "unlock with Hello. Lock again, cancel the "
            f"Hello dialog once and unlock with the master password {_MASTER_PASSWORD!r}.",
            "Hello unlocks the store; Cancel writes nothing and the master-password "
            "fallback works.",
        )

    @pytest.mark.manual(platforms=["linux"])
    def test_linux_polkit_dialog_for_keychain_export(self):
        """MT-CRED-14 (run once on GNOME and once on KDE Plasma, installed .deb/.rpm)."""
        self._keychain_with_one_secret("cred-polkit-export")
        self._open_backup_restore()
        self.manual_step(
            "In Settings > Backup & restore click Back up…, keep Credentials ticked, click "
            "Next, enter a passphrase twice and click Save backup…. Choose where to save, "
            "then enter your own password in the polkit dialog. Back up again, choose where "
            "to save and click Cancel in the polkit dialog.",
            "The save location is asked first, then the desktop polkit dialog on every "
            "backup with Credentials; the backup saves after authenticating; Cancel shows "
            "'System authentication was cancelled' with a 'Back up without passwords' link "
            "and writes no file.",
        )

    # ── MT-CRED-12/15/16: biometric unlock of the master-password store ──────
    def _master_password_store_with_security_open(self) -> None:
        self.close_all_tabs()
        self.setup_master_password_store(_MASTER_PASSWORD)
        self._save_ssh_password("cred-bio")
        self.open_settings_category("security")
        self.wait(
            lambda: self.driver.exists("biometric-unlock-settings"),
            what="the biometric unlock settings",
        )

    @pytest.mark.manual(platforms=["macos"])
    def test_macos_touch_id_unlock_of_master_password_store(self):
        """MT-CRED-12."""
        self._master_password_store_with_security_open()
        self.manual_step(
            "Turn on Unlock with Touch ID and confirm with Touch ID. Lock the store, "
            "connect the saved connection and touch the sensor. Lock again and choose "
            f"Use Master Password ({_MASTER_PASSWORD!r}). Add a fingerprint in System "
            "Settings, then lock and unlock again.",
            "Touch ID unlocks and the connection proceeds; the master-password fallback "
            "works; after the fingerprint change the app says biometric unlock was "
            "turned off; an unsigned build shows 'Less secure: other apps running as you could "
            "read the unlock key.' with a warning icon under the toggle while it is on.",
        )

    @pytest.mark.manual(platforms=["macos"])
    def test_macos_os_enforced_biometric_key_on_signed_build(self):
        """MT-CRED-15 (needs a code-signed build with keychain-access-groups)."""
        self._master_password_store_with_security_open()
        self.manual_step(
            "On a signed build: turn on Unlock with Touch ID, lock and unlock with Touch "
            "ID. With an enrollment made by an unsigned build, install the signed build "
            "and unlock once. Add a fingerprint in System Settings, lock and unlock again.",
            "Settings shows 'Protected by the operating system' and unlock shows one Touch ID "
            "sheet; the upgraded enrollment shows 'Protected by the operating system'; after "
            "the fingerprint change "
            "the app says biometric unlock was turned off.",
        )

    @pytest.mark.manual(platforms=["windows"])
    def test_windows_hello_os_enforced_biometric_key(self):
        """MT-CRED-16 (an enrolled Windows Hello device)."""
        self._master_password_store_with_security_open()
        self.manual_step(
            "Turn on Unlock with Windows Hello and confirm each Hello dialog. Lock the "
            "store and unlock with Hello. Lock again and cancel the Hello dialog.",
            "Every Hello dialog is in front of termiHub; Settings shows 'Protected by the "
            "operating system'; unlock shows one dialog; Cancel keeps the store locked and the master "
            "password still works.",
        )
