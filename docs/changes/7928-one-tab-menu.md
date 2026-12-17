### Changed

- A terminal tab's right-click menu and the menu inside the terminal now offer
  the same tab items, in the same order and words ("Rename", "Save to file…",
  "Set color…"), with the same key hints. The menu inside the terminal also
  gains Pin tab, Run automation…, End session, Open in editor and Close tab.

### Fixed

- A session that ended, dropped or failed can be brought back from either
  menu: both offer Reconnect (Restart for a local shell, Start new shell for a
  session that could not be recovered) at the top of the tab's items, so a
  session in a background panel no longer has to be opened first.
