### Changed

- Restore backup and Restore passwords from an older export ask the same way what to do with
  items saved differently here: radios **Keep the versions saved here** and **Use the versions
  in the file**, the names of the items that differ, and a warning that says what the second
  replaces (#8702).
- Both dialogs keep **Preview** off until a file is chosen; the passphrase is checked on click.

### Fixed

- Restore backup: picking an older password export and choosing to restore its passwords now
  opens that dialog with the file already chosen, so only the passphrase is left to enter.
