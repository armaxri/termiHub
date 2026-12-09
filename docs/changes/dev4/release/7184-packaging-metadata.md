### Changed

- The Linux package is now called `termihub` (was `termi-hub`): uninstall it with
  `sudo apt remove termihub` or `sudo dnf remove termihub`. Installing the new
  package replaces an installed `termi-hub` (#7184).

### Fixed

- The Linux packages and installers show termiHub's own details instead of the
  Tauri template's: `apt show` and `dnf info` describe termiHub instead of "A
  Tauri App" by "you", the app menu entry has a description and sits under
  System / Terminal Emulator, and Windows Apps & features shows the publisher
  as "termiHub" (#7184).
