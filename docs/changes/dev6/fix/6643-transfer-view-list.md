### Changed

- The file transfer view's panes now match the Files sidebar list: each has a filter
  box, Name / Modified / Size sort headers, a hidden-files toggle and a Modified
  column, and large folders stay fast because only the visible rows are drawn.
- Right-click a row in a transfer pane (or press Shift+F10) to open a folder, rename
  or delete entries, or create a folder; F2 renames and Delete (Cmd+Backspace on
  macOS) deletes there too.

### Fixed

- Dropping rows on a folder row in the other transfer pane now copies them into that
  folder, which highlights while the drag is over it, instead of into the pane's
  current folder.
