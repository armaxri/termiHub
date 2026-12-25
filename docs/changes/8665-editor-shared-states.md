### Changed

- File editor: its loading, failed-open and large-file panes and its notices (connection, changed on
  disk, deleted or moved, grew too large, save error, read-only, sudo, FTP, encoding, line endings)
  now look and behave like the rest of the app's empty states and pane notices (#8665). Notices
  show in a fixed order with at most one advisory at a time, so they no longer stack into a wall
  above a short file.

### Fixed

- File editor: no state is a dead end any more (#8665). Loading offers **Cancel** and
  **Close tab**; the large-file guard adds **Download** (remote) or **Show in folder** (local) and
  **Close tab**; a restored remote tab whose connection was deleted says it can't reopen and offers
  **Close tab** instead of waiting forever.
