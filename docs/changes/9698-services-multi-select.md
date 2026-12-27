### Added

- Services: select several tunnels or several file servers at once, as in Connections,
  Automations and Workspaces. Ctrl/Cmd+click toggles a row, Shift+click selects a range, and
  the keys are the same. A selection stays within one group. A "N selected · Clear" line shows
  the count. The menu of a selected row moves the whole selection to a folder or deletes it,
  after one confirmation that names which services are running and will be stopped, with one
  Undo that brings them all back (#9698).

<!-- system-test: tests/system/tests/test_list_multi_select.py -->
