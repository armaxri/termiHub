"""Connection-editor form fields per connection type, including the X11 check,
on the Python bridge harness (#838).

The editor renders its type-specific fields from the backend
``DynamicForm`` schema, so a field's testid is ``field-<schemaKey>`` — the key
the Rust schema declares (``crates/core/src/backends/*``), not the visible label.

By design:

* **Folder dropdown** (``connection-editor-folder-select``) was removed from the
  editor (PR #146), so the "common fields" test asserts it is *absent* rather
  than present — matching ``test_connection_crud.py``'s documented divergence.
* **Horizontal-scroll toggle** (``connection-editor-horizontal-scroll``) no
  longer renders in the editor, so it is dropped from the common-fields check;
  appearance is now the color/icon pickers in ``ConnectionAppearanceSettings``.
* **SSH ``agent`` auth warning** (``MT-SSH-08``): the old test checked a warning
  shown for ``agent`` auth. The editor now shows an "SSH agent" section with the
  "Set up SSH agent" helper instead (``ssh-agent-setup-section``), so the check
  asserts that section appears for ``agent`` auth and only for it. ``agent`` is
  a selectable ``authMethod`` in the SSH schema (``crates/core/src/backends/ssh/mod.rs``);
  the connect-time error with no agent running is ``test_ssh_agent_error.py``.
* **X11 default** (``MT-SSH-19``) is asserted by saving an SSH connection and
  reading ``enableX11Forwarding`` back from the store (the bridge reads an
  ``<input>``'s ``value`` — ``"on"`` for a checkbox — not its live ``checked``
  state, whereas the persisted config captures the real value). The default is
  **off** since #5555 (``crates/core/src/backends/ssh/mod.rs`` and the app setting
  ``defaultX11Forwarding``, like OpenSSH's ``ForwardX11 no``), and the SSH
  settings persist nested under ``config.config``.
"""

from __future__ import annotations

import pytest

from termihub_harness import ConnectionsUi, SidebarUi, SystemTest, TabsUi, unique_name

pytestmark = pytest.mark.integration


class TestConnectionForms(TabsUi, SidebarUi, ConnectionsUi, SystemTest):
    """One app for the whole suite; methods run in order and share its state."""

    # The folder <select> the editor used to render (removed by PR #146).
    EDITOR_FOLDER = "connection-editor-folder-select"
    EDITOR_COLOR = "connection-editor-color-picker"

    @pytest.fixture(autouse=True)
    def _forms_suite(self):
        """Per-test: clean tab slate + sidebar up; mirrors the old ``afterEach``.

        Every editor tab renders a ``connection-editor-name-input`` with the same
        testid, so a leftover editor tab would make the bridge drive the wrong
        editor. Closing all tabs first keeps each test isolated.
        """
        self.dismiss_menu()
        self.close_all_tabs()
        self.switch_to_connections_sidebar()
        self.wait(
            lambda: self.driver.exists("connection-list-new-menu"),
            what="the connections sidebar",
        )
        yield

    # ── Common fields ──────────────────────────────────────────────────────────
    def test_common_fields_present(self):
        # The editor is now category-based (Connection/Terminal/Appearance), so
        # only the always-on Connection-category controls render up front; the
        # color/icon pickers moved under the Appearance category (tested below).
        self.open_new_connection_editor()
        assert self.driver.exists(self.EDITOR_NAME)
        assert self.driver.exists(self.EDITOR_TYPE)
        assert self.driver.exists(self.EDITOR_SAVE)
        assert self.driver.exists(self.EDITOR_CANCEL)

    def test_appearance_category_shows_pickers(self):
        # Color/icon pickers live under the editor's Appearance category, whose
        # nav item reuses SettingsNav's ``settings-nav-<id>`` testid.
        self.open_new_connection_editor()
        self.driver.click("settings-nav-appearance")
        self.wait(lambda: self.driver.exists(self.EDITOR_COLOR), what="the color picker")
        assert self.driver.exists("connection-editor-icon-picker")

    def test_folder_selector_removed(self):
        # PR #146 removed the editor's folder <select>; placement is via the
        # folder context menu now. Assert the old control is gone.
        self.open_new_connection_editor()
        assert not self.driver.exists(self.EDITOR_FOLDER)

    # ── Local shell (LOCAL-01) ─────────────────────────────────────────────────
    def test_type_defaults_to_local(self):
        self.open_new_connection_editor()
        assert self.driver.get_value(self.EDITOR_TYPE) == "local"

    def test_shell_dropdown_has_options(self):
        self.open_new_connection_editor()
        self.wait(lambda: self.field_visible("shell"), what="the shell field")
        # The Shell picker lists the detected shells (#9582); a platform always
        # has at least one, and the field holds the default.
        assert self.driver.select_options("field-shell")
        assert self.driver.get_value("field-shell") != ""

    def test_shell_dropdown_labels_default(self):
        # PR #140, #9582: the default shell is marked with a "default" chip.
        self.open_new_connection_editor()
        self.wait(lambda: self.field_visible("shell"), what="the shell field")
        self.driver.click("field-shell-toggle")
        self.wait(lambda: self.driver.exists("field-shell-listbox"), what="the shell list")
        assert "default" in self.driver.get_text("field-shell-listbox")
        self.driver.close_menus()

    # ── SSH form fields ────────────────────────────────────────────────────────
    def test_ssh_fields_visible(self):
        self.open_new_connection_editor()
        self.select_connection_type("ssh")
        self.wait(lambda: self.field_visible("host"), what="the SSH fields")
        for key in ("host", "port", "username", "authMethod", "enableX11Forwarding"):
            assert self.field_visible(key), f"expected field-{key} to render for SSH"

    def test_ssh_password_auth_shows_the_password_beside_save_password(self):
        # #5835: password auth shows the Password field in every storage mode,
        # also the default "none" of this fresh profile, right beside its
        # "Save password" row (which is off); key auth takes both away again.
        self.open_new_connection_editor()
        self.select_connection_type("ssh")
        self.wait(lambda: self.field_visible("authMethod"), what="the SSH fields")
        self.driver.select("field-authMethod", "password")
        self.wait(lambda: self.field_visible("password"), what="the Password field")
        assert self.field_visible("savePassword")
        assert self.driver.get_attribute("field-savePassword", "aria-checked") == "false"
        self.driver.select("field-authMethod", "key")
        self.wait(
            lambda: not self.field_visible("password"),
            what="the Password field to go away for key auth",
        )

    # ── MT-SSH-08: agent auth surfaces the SSH-agent helper ────────────────────
    def test_ssh_agent_auth_shows_the_agent_section(self):
        self.open_new_connection_editor()
        self.select_connection_type("ssh")
        self.wait(lambda: self.field_visible("authMethod"), what="the SSH fields")
        assert not self.driver.exists("ssh-agent-setup-section")
        self.driver.select("field-authMethod", "agent")
        self.wait(
            lambda: self.driver.exists("ssh-agent-setup-section"),
            what="the SSH agent section for agent auth",
        )
        assert self.driver.exists("ssh-setup-agent")
        self.driver.select("field-authMethod", "password")
        self.wait(
            lambda: not self.driver.exists("ssh-agent-setup-section"),
            what="the SSH agent section to go away for password auth",
        )

    def test_ssh_default_port_is_22(self):
        self.open_new_connection_editor()
        self.select_connection_type("ssh")
        self.wait(lambda: self.field_visible("port"), what="the SSH port field")
        assert self.driver.get_value("field-port") == "22"

    # ── MT-SSH-19: X11 default + toggle persistence ────────────────────────────
    def test_ssh_x11_defaults_off(self):
        # A fresh SSH connection has X11 forwarding OFF by default (#5555: the
        # app setting and schema default, like OpenSSH's ForwardX11 no). SSH
        # settings persist nested under config.config.
        self.open_new_connection_editor()
        self.select_connection_type("ssh")
        self.wait(
            lambda: self.field_visible("enableX11Forwarding"),
            what="the X11-forwarding field",
        )
        name = unique_name("x11-default")
        self.driver.type(self.EDITOR_NAME, name)
        self.driver.type("field-host", "127.0.0.1")
        self.driver.type("field-username", "tester")
        # Gate the click on the form reporting itself valid: canSave is recomputed
        # asynchronously (react-hook-form + zod validity trails the last typed
        # field), and the Save button is aria-disabled — not natively disabled —
        # so a click landing before validity settles is a silent no-op and the
        # connection is never saved (the CI flake behind #2684).
        self._click_editor_save(False)
        conn = self.require_connection(name)
        cfg = (conn.get("config") or {}).get("config") or {}
        assert cfg.get("enableX11Forwarding") is False, (
            f"X11 should default off; config={conn.get('config')}"
        )

    def test_ssh_x11_toggle_on_persists(self):
        # X11 defaults off, so a single click turns it ON; that must persist as
        # true — the automatable half of the guided-manual X11 test (#957), so
        # the manual test only confirms the forwarded window.
        self.open_new_connection_editor()
        self.select_connection_type("ssh")
        self.wait(
            lambda: self.field_visible("enableX11Forwarding"),
            what="the X11-forwarding field",
        )
        name = unique_name("x11-on")
        self.driver.type(self.EDITOR_NAME, name)
        self.driver.type("field-host", "127.0.0.1")
        self.driver.type("field-username", "tester")
        self.expand_form_group("advanced")  # X11 lives in the collapsed Advanced group
        self.driver.click("field-enableX11Forwarding")  # off → on
        # Gate on the form reporting itself valid before saving (see the
        # defaults-on test); the aria-disabled Save button would otherwise
        # silently no-op if clicked before validity settles.
        self._click_editor_save(False)
        conn = self.require_connection(name)
        cfg = (conn.get("config") or {}).get("config") or {}
        assert cfg.get("enableX11Forwarding") is True, (
            f"toggling X11 on did not persist; config={conn.get('config')}"
        )

    # ── Serial form fields ─────────────────────────────────────────────────────
    def test_serial_fields_visible(self):
        self.open_new_connection_editor()
        self.select_connection_type("serial")
        self.wait(lambda: self.field_visible("baudRate"), what="the serial fields")
        for key in ("baudRate", "dataBits", "stopBits", "parity", "flowControl"):
            assert self.field_visible(key), f"expected field-{key} to render for serial"

    # ── Telnet form fields ─────────────────────────────────────────────────────
    def test_telnet_fields_visible(self):
        self.open_new_connection_editor()
        self.select_connection_type("telnet")
        self.wait(lambda: self.field_visible("host"), what="the telnet fields")
        assert self.field_visible("port")

    def test_telnet_default_port_is_23(self):
        self.open_new_connection_editor()
        self.select_connection_type("telnet")
        self.wait(lambda: self.field_visible("port"), what="the telnet port field")
        assert self.driver.get_value("field-port") == "23"
