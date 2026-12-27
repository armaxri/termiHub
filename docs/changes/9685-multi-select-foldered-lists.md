### Added

- Automations and Workspaces: select several rows at once, as in Connections. Ctrl/Cmd+click
  toggles a row and Shift+click selects a range. Shift+Up/Down extends the selection,
  Ctrl/Cmd+Space toggles the focused row, Ctrl/Cmd+A selects every visible row and Escape
  clears the selection. A "N selected · Clear" line shows the count. The menu of a selected
  row moves the whole selection to a folder or deletes it, after one confirmation, with one
  Undo for all of them. Services will follow (#9698) (#9685).

<!-- system-test-gap: #9699 the real-app journey is not written yet; component tests cover range select, toggle, bulk move and bulk delete with Undo in both lists -->
