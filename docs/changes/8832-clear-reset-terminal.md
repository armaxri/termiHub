### Added

- Terminal: **Reset terminal** fixes a terminal a program left garbled: line-drawing characters
  instead of text, a stuck mouse mode, a hidden cursor or a full-screen program's screen left
  behind. It keeps the scrollback and the session and makes the program redraw. It is in the tab
  menu, the terminal's right-click menu and the command palette, and ships without a shortcut
  (bind one under Settings → Keyboard) (#8832).

<!-- system-test: tests/system/tests/test_terminal_clear_reset.py -->

### Fixed

- Terminal: **Clear terminal** keeps the prompt line, and anything typed on it, at the top instead
  of blanking the pane, as Terminal.app, iTerm2 and VS Code do. While a full-screen program such as
  vim, htop or less runs, Clear leaves its screen alone and says why (#8832).
