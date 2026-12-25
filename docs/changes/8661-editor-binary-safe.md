### Fixed

- Editor: opening a file can no longer corrupt it (#8661). A binary file, local or remote, shows a
  "binary file" pane with **Download** (remote) or **Show in folder** (local) and **Close tab**,
  instead of garbled editable text whose save wrote replacement characters back to the server, or
  a raw "stream did not contain valid UTF-8" error with Retry. Text that is not UTF-8 (Latin-1 /
  Windows-1252, UTF-16) opens read-only with a notice. A UTF-8 byte order mark is kept on save, the
  status bar names the detected encoding, and mixed line endings load unchanged with a notice
  saying what a save after an edit writes. Double-clicking a binary file in the file browser shows
  it in its folder or offers a download instead of opening the editor.
