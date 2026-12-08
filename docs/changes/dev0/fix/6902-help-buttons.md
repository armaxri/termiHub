### Changed

- Every "?" help button now works the same way (#6902). A click, Enter or
  Space opens the help beside the "?" and it stays open until you click the
  "?" again, press Escape, click elsewhere or move on. Resting the mouse on a
  "?" shows the help too. Screen readers name each one "More about <field>"
  and read the help when it opens. The connection editor's field help no
  longer opens a dialog.
- The explanation under a connection setting's choice (for example a serial
  port's parity or a VNC encoding) now opens from a "More about <choice>"
  link, so it no longer looks like a "?" help button.

### Fixed

- Settings: clicking a "?" no longer closes its help the moment it appears,
  and it can now be opened by touch (#6902).
