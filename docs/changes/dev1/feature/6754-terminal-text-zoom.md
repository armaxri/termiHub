### Changed

- Cmd/Ctrl + = / - / 0 now change the text size of the focused terminal, as in other terminals:
  1 px steps, for that tab and this session only, reset to the effective setting. The new size
  shows briefly in the terminal's corner. The interface size (the whole window) moved to
  Cmd/Ctrl+Shift + = / - / 0, and its actions are now called "Increase/Decrease/Reset interface
  size". A key you chose for the old zoom actions keeps driving the interface size (#6754).
- "Toggle panel zoom" is now called "Maximize panel" (#6754).

### Added

- While the interface size is not 100 %, the status bar shows it ("Interface 120 %"); click it to
  reset (#6754).

### Fixed

- German and similar layouts: Ctrl++ (the unshifted "+" key) increases the terminal text size
  instead of being held back as Ctrl+], and Ctrl+Shift+0 resets the interface size instead of
  increasing it (#6754).
