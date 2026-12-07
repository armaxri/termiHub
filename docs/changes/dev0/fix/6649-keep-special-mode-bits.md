### Fixed

- Change permissions no longer clears the setuid, setgid and sticky bits. The file list
  shows them as `s`/`S`/`t`/`T`, the dialog has a Special row to keep or change them, and
  Apply without a change leaves the file untouched (#6649).
