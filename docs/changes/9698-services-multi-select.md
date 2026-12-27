### Added

- Services: select several tunnels or several file servers at once, as in Connections,
  Automations and Workspaces. Ctrl/Cmd+click toggles a row, Shift+click selects a range, and
  the keys are the same. A selection stays within one group. A "N selected · Clear" line shows
  the count. The menu of a selected row moves the whole selection to a folder or deletes it,
  after one confirmation that names which services are running and will be stopped, with one
  Undo that brings them all back (#9698).

<!-- system-test-gap: #9699 the real-app journey is not written yet; component tests cover range select, toggle, bulk move and bulk delete with Undo in Services as in the other lists -->
