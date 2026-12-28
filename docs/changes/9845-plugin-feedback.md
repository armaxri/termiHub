### Changed

- Switching a plugin on or off, or uninstalling it, no longer shows an "Enabling…", "Disabling…"
  or "Uninstalling…" toast over its row: the row and the plugin's page show the change, as for
  tunnels and file servers. When switching on or off fails while the Plugins view or the plugin's
  page is on screen, the row says why with Retry and the failure goes to Recent notifications
  without a toast; elsewhere it toasts "Couldn't switch on “X”" (#9845).
- A failed plugin install or update now says so inside the install dialog, naming the plugin and
  the reason ("Couldn't update “Docker Exec”: …"), with Cancel and the install button still there
  to try again. It no longer shows only an unnamed "Couldn't install plugin" toast behind the
  dialog (#9844).
