### Added

- Automations, Workspaces and Schedules keep the order you give them. Drag a row
  onto another, press Ctrl/Cmd+Shift+Up/Down, or choose **Move up** / **Move
  down** in the row's menu, the same way as in Connections. The order is saved
  and survives a restart; new items are added at the end, and a search keeps
  the order (#7906).

### Changed

- Connections, folders, remote agents, automations, workspaces and schedules
  show one drop line and dim the dragged row the same way, and screen readers
  hear where a moved row went (#7906).

<!-- system-test-gap: #7978 the reorder is covered by component, store and Rust persistence tests; a real-app reorder-and-restart test is filed -->
