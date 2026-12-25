### Fixed

- Backup: **Back up…** asks for the master password once. When saved passwords are locked, the
  master password typed in the last step unlocks them; the Unlock dialog no longer asks again
  (#8703).
- Backup: **Save backup…** asks where to save first, and only then shows the system
  authentication (Touch ID, Windows Hello, polkit). Cancelling the save location no longer wastes
  an authentication, and "Backup canceled — no file was written." shows in the dialog instead of
  a notification over it (#8703).
- Backup: after a cancelled or failed system authentication, the dialog offers **Back up without
  passwords**, which leaves out the saved passwords and saves to the location already chosen
  (#8703).
