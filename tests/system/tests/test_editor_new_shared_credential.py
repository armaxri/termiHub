"""Create a shared credential from the connection editor, in the real app (#9765).

#9757 put **New shared credential…** in the SSH editor's Password source list,
and in a hint line under the authentication fields while no shared credential of
that kind exists. Both open the dialog Settings ▸ Passwords uses, with the Kind
already set, and select what it creates. Vitest (``NamedCredentialPicker.test.tsx``)
and the visual spec cover the component; this suite drives the flow against the
real backend store:

- the hint line's entry opens the dialog with Kind = Password; Cancel leaves the
  connection on its own password,
- Create selects the new credential, and the saved connection carries its
  ``credentialRef``,
- once a credential exists, the list's last entry does the same: Cancel keeps
  the source as it was, Create selects the second credential.

The store is a **master-password** store in the app's isolated
``TERMIHUB_CONFIG_DIR`` (set up through Settings ▸ Passwords, as a user does), so
the real keychain is never read or written. No connect, so no sshd.
"""

from __future__ import annotations

from typing import Optional

import pytest

from termihub_harness import (
    ConnectionsUi,
    CredentialStoreUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
    TabsUi,
    unique_name,
)

pytestmark = pytest.mark.integration

MASTER_PASSWORD = "system-test-master-pw-9765"
#: The secrets the dialog stores; never read back, only typed.
FIRST_SECRET = "shared-secret-9765-one"
SECOND_SECRET = "shared-secret-9765-two"

#: The picker's testids (``NamedCredentialPicker.tsx``).
OFFER = "named-credential-offer"
OFFER_NEW = "named-credential-offer-new"
PICKER = "named-credential-select"
#: Select values the picker uses for "own password" and "New shared credential…".
OWN_VALUE = "__own__"
NEW_VALUE = "__new__"
#: The dialog's testids (``SharedCredentialDialog.tsx``).
DIALOG_TITLE = "shared-credential-dialog-title"


class TestEditorNewSharedCredential(
    TabsUi,
    ConnectionsUi,
    CredentialStoreUi,
    SettingsUi,
    SidebarUi,
    SystemTest,
):
    """One app for the suite; the tests run in order and share its store."""

    #: The credential test_20 creates, for test_30 to tell apart from its own.
    first_credential_id: Optional[str] = None

    def reset_before_rerun(self) -> None:
        # A failed attempt can leave the create dialog open over a dirty editor.
        self.dismiss_modals(DIALOG_TITLE)
        self.reset_tabs()

    # ── helpers ──────────────────────────────────────────────────────────────
    def _open_ssh_editor(self, name: str) -> None:
        """A new, unsaved SSH connection with password auth and no password typed."""
        self.close_all_tabs()
        self.switch_to_connections_sidebar()
        self.fill_ssh_connection_form(
            name, host="127.0.0.1", port=22, username="tester", auth_method="password"
        )

    def _dialog_open(self) -> bool:
        return self.driver.exists(DIALOG_TITLE)

    def _wait_dialog(self) -> None:
        self.wait(self._dialog_open, what="the New shared credential dialog")
        kind = self.driver.get_attribute("shared-credential-kind", "data-value")
        assert kind == "password", f"the dialog opened with Kind {kind!r}, not password"

    def _cancel_dialog(self) -> None:
        self.driver.click("shared-credential-cancel")
        self.wait(lambda: not self._dialog_open(), what="the dialog to close on Cancel")

    def _create_in_dialog(self, name: str, secret: str) -> None:
        self.driver.type("shared-credential-name", name)
        self.driver.type("shared-credential-secret", secret)
        self.driver.type("shared-credential-confirm", secret)
        self.wait(
            lambda: not self.driver.exists("shared-credential-submit-reason"),
            what="Create to turn on",
        )
        self.driver.click("shared-credential-submit")
        self.wait(lambda: not self._dialog_open(), what="the dialog to close after Create")

    def _picker_value(self) -> Optional[str]:
        if not self.driver.exists(PICKER):
            return None
        return self.driver.get_attribute(PICKER, "data-value")

    def _selected_credential(self, name: str) -> str:
        """Wait for the picker to select a shared credential named ``name``; its id."""

        def selected() -> Optional[str]:
            value = self._picker_value()
            if not value or value in (OWN_VALUE, NEW_VALUE):
                return None
            return value if name in self.driver.get_text(PICKER) else None

        return self.wait(selected, what=f"the editor to select {name!r}")

    def _save_and_read_ref(self, name: str) -> Optional[str]:
        """Save the editor and return the saved connection's ``credentialRef``."""
        self._click_editor_save(connect=False)
        conn = self.require_stable_connection(name)
        return conn.get("config", {}).get("config", {}).get("credentialRef")

    # ── tests ────────────────────────────────────────────────────────────────
    def test_10_offer_cancel_keeps_own_password(self):
        # A fresh profile has no store; shared credentials need one.
        self.setup_master_password_store(MASTER_PASSWORD)
        self._open_ssh_editor(unique_name("shared-cred-cancel"))
        self.wait(lambda: self.driver.exists(OFFER_NEW), what="the New shared credential hint")
        assert not self.driver.exists(PICKER), "the source list shows with no shared credential"

        self.driver.click(OFFER_NEW)
        self._wait_dialog()
        self._cancel_dialog()

        assert self.driver.exists(OFFER), "Cancel removed the hint line"
        assert not self.driver.exists(PICKER), "Cancel left a source selected"
        self.close_all_tabs()

    def test_20_offer_create_selects_and_saves_ref(self):
        self.setup_master_password_store(MASTER_PASSWORD)
        conn_name = unique_name("shared-cred-offer")
        cred_name = unique_name("cred-offer")
        self._open_ssh_editor(conn_name)
        self.wait(lambda: self.driver.exists(OFFER_NEW), what="the New shared credential hint")

        self.driver.click(OFFER_NEW)
        self._wait_dialog()
        self._create_in_dialog(cred_name, FIRST_SECRET)

        cred_id = self._selected_credential(cred_name)
        assert not self.driver.exists(OFFER), "the hint line stayed after Create"
        ref = self._save_and_read_ref(conn_name)
        assert ref == cred_id, f"saved credentialRef {ref!r}, editor selected {cred_id!r}"
        type(self).first_credential_id = cred_id

    def test_30_list_entry_cancel_then_create(self):
        self.setup_master_password_store(MASTER_PASSWORD)
        assert self.first_credential_id, "test_20 created no credential"
        conn_name = unique_name("shared-cred-list")
        cred_name = unique_name("cred-list")
        self._open_ssh_editor(conn_name)
        # One password credential exists now, so the list shows on the own password.
        self.wait(lambda: self._picker_value() == OWN_VALUE, what="the Password source list")
        assert NEW_VALUE in self.driver.select_options(PICKER), "no New shared credential entry"

        self.driver.select(PICKER, NEW_VALUE)
        self._wait_dialog()
        self._cancel_dialog()
        value = self._picker_value()
        assert value == OWN_VALUE, f"Cancel changed the source to {value!r}"

        self.driver.select(PICKER, NEW_VALUE)
        self._wait_dialog()
        self._create_in_dialog(cred_name, SECOND_SECRET)

        cred_id = self._selected_credential(cred_name)
        assert cred_id != self.first_credential_id, "the editor selected the older credential"
        ref = self._save_and_read_ref(conn_name)
        assert ref == cred_id, f"saved credentialRef {ref!r}, editor selected {cred_id!r}"
