### Fixed

- Connection, tunnel, file-server and workspace editors: edits made while the editor is maximized
  are kept after Restore, and the tab's unsaved mark matches them (#9250). A password or token
  typed but not saved is kept when the tab is split or moved inside the same window. It stays in
  that window's memory only: it is never saved, and a tab moved to another window still opens
  with the field empty.
