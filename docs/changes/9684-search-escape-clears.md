### Fixed

- Search: Escape now works the same in every search field. With text in the
  field, Escape clears it and keeps the dialog, popover or menu around it
  open; a second Escape on the empty field closes it. Before, the Keyboard,
  File types, Language packages, Plugin catalog and Trusted hosts searches,
  the access log, the process table, the language picker, the shortcuts
  overlay and the connection, icon and ssh_config host pickers ignored
  Escape or closed their dialog and lost the query (#9684).
