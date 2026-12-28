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
- Plugin surfaces now use the same words as the Plugins view: the install dialog says a
  switched-off plugin "stays off", Settings ▸ Plugins says "Switch them on or off, or uninstall
  them", and turning off native plugins asks "Switch off native plugins?". A plugin switched off
  after crashes offers one word, **Switch on**, on its row, menu and terminal strip; the strip no
  longer repeats what its button does (#9850).
