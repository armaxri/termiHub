### Added

- Services: SSH tunnels and file servers keep the order you give them inside their group. Drag a
  row onto another of its group, press Ctrl/Cmd+Shift+Up/Down, or choose **Move up** / **Move
  down** in the row's menu. Each group also has folders that look and work like connection and
  automation folders: **New ▾ ▸ Folder for SSH tunnels** or **Folder for file servers**, F2 to
  rename, nesting, **Move to folder** and dragging into a folder, the arrow keys, and **Collapse
  all**, **Expand all** and **Sort by name** in the toolbar's **⋯**. Deleting a folder asks first,
  can be undone, and moves what it held a level up. The order and the folders are saved and
  survive a restart. Existing tunnels and file servers keep showing in name order, without
  folders, until you move one (#9278).

### Changed

- Services: rows no longer jump to the top of their group when they need a look, so the list
  does not move under the pointer. Press a count above the list (for example "2 errors") to see
  only those services (#9278).

<!-- system-test-gap: #9310 the order and folders are covered by Rust, store, sidebar and visual tests; the bridge-harness suite is tracked there -->
