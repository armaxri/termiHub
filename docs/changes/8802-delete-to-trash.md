### Changed

- Deleting files on this computer now moves them to the Trash (the Recycle Bin on Windows), so a
  wrong delete can be undone from there. **Move to Trash**, the **Delete** key and Ctrl/Cmd+Backspace
  do it without asking. **Delete permanently…**, **Shift+Delete** and Ctrl/Cmd+Alt+Backspace skip
  the Trash and ask first. When the Trash can't take a file (a network drive, a disk without a
  Trash), termiHub says why and offers the permanent delete instead. A delete on a remote host still
  asks, and its confirmation now says plainly that the host has no Trash (#8802).

### Fixed

- Deleting several files in a transfer-view pane no longer stops at the first file that fails. It
  deletes every file it can and names the ones that failed, as the File browser does (#8802).
