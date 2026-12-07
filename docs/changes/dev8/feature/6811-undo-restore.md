### Added

- A restore can now be undone. Before restoring a backup, termiHub saves an encrypted safety copy
  of everything the restore changes, credentials included, as
  `restore-safety/termihub-before-restore-<date>-<id>.json` in the config folder. After the
  restart a notice says what was restored and offers **Undo restore**, **Show file**, **Keep** and
  **Delete copy**. Undo puts the previous parts back with Replace, puts changed credentials back
  and removes the ones the restore added, then restarts. The copy is kept until the next restore
  or for 30 days. The restore preview has a "Save a safety copy first" option (on by default); the
  Replace warning only says "This cannot be undone" when it is turned off (#6811).
