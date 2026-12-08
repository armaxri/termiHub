### Changed

- Connections tree multi-select is safer and visible. A selection now only holds rows the tree
  shows: rows hidden by the filter or a collapsed folder drop out, so a bulk delete or move can no
  longer reach a row you cannot see. A "3 selected · Clear" line shows the count, the row menu
  reads "Delete 3 connections" and "Move 3 to folder", and the delete confirmation names the
  connections (the first five, then "+N more"). With a selection, the menu leaves out Duplicate
  and Move up / down, which act on one row only (#6838).

### Added

- Keyboard multi-select in the Connections tree: Shift+Up/Down extends the selection,
  Ctrl/Cmd+Space adds or removes the focused row, and Ctrl/Cmd+A selects every connection the tree
  shows (#6838).
