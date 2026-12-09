### Added

- **Quit termiHub** on Windows and Linux, at the bottom of the gear menu and
  in the command palette. It asks one "Quit termiHub?" question for all open
  windows, like Cmd+Q on macOS, instead of closing each window in turn. It
  ships without a key; bind one in Settings ▸ Keyboard (#7187).
- **New window** in the gear menu (#7187).

### Changed

- On Windows and Linux the window's title bar follows the app theme (and the
  OS for the System theme), and a window opens in the saved theme's colour
  instead of flashing dark first. Each window is titled after its active tab
  or workspace, e.g. "build-box — termiHub", so Alt+Tab and the taskbar tell
  windows apart (#7187).
