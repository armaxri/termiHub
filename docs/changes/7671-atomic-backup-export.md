### Fixed

- Backup: saving a backup over an existing file can no longer destroy it.
  termiHub now writes the new backup next to the old one, reads it back to
  check it, and only then replaces the old file. If the disk fills up or a USB
  stick or network share drops out during the save, the old backup stays as it
  was and the dialog says why the save failed, instead of reporting success
  (#7671).
