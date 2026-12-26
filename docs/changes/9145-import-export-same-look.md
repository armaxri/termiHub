### Changed

- Settings: theme, shortcut, settings, connection, automation and workspace
  files are imported and exported with one shared Import / Export pair on
  Appearance, Keyboard and Import & migration alike: **Import …** first, then
  **Export …**, with the same icons and "…". On Appearance and Keyboard the pair
  now sits in its own **Import / export** row, like on Import & migration. The
  "from another tool" imports use one import icon (#9145).

### Fixed

- Settings: **Export shortcuts…** is off, with the reason, while every shortcut
  uses its default, instead of writing an empty shortcuts file that reported
  success. **Export automations…** and **Export workspaces…** say why they are
  off when there is nothing to export (#9145).
