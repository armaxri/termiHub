### Fixed

- Closing: when Save on an editor row of a close dialog can't finish (the editor isn't open, its
  save failed, the file changed on disk, or it needs a password), the row now offers **Show
  editor**. It cancels the close, so nothing is lost, and brings that editor to the front in its
  group and panel with the focus in it (#9231).
- File editor: closing a file with unsaved changes while its connection is lost or reconnecting,
  or while the file is read-only or not UTF-8, no longer offers **Save and close** as if it could
  work. The dialog says why saving is off and what to do instead (#9231).
