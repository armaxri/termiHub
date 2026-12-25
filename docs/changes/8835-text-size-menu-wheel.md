### Added

- Terminal: the tab menu and the terminal's right-click menu offer **Increase terminal text size**
  and **Decrease terminal text size**, and **Reset terminal text size** while the tab's size differs
  from the setting, with their shortcuts. `Cmd`+wheel (macOS), `Ctrl`+wheel (Windows, Linux) and a
  trackpad pinch over a terminal change its text size too, unless the program in it uses the mouse.
  A tab whose text size differs shows it ("13 px") after the level chip fades; click it to reset
  (#8835).

<!-- system-test: tests/system/tests/test_terminal_text_size.py -->
