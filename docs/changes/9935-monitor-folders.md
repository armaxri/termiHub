### Added

- Monitors: folders, multi-select and bulk actions, the same as in Services (#9935). The
  toolbar's **…** ▸ **New folder** makes a folder; a folder's row menu has **New monitor**,
  **New subfolder**, **Sort by name** and **Delete**, and a monitor's row menu has
  **Move to folder ▸**. Shift- and Ctrl/Cmd-click select monitors; the selection's menu
  starts, pauses, stops, moves or deletes them all at once, with one Undo. Each monitor's
  folder is stored in `http-monitors.json`; existing monitors start at the top level.

<!-- system-test-gap: #9954 no system test drives monitor folders in the built app yet; Rust storage, store, sidebar and visual tests cover them -->
