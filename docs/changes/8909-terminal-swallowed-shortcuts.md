### Fixed

- Keyboard shortcuts: recording `Ctrl+<letter>`, `Ctrl+\`, `Ctrl+[`, `Ctrl+]` or `Alt+<letter>`
  for an app action now says that the shell keeps that key while a terminal has the focus (with
  **Pass through shell keys when terminal is focused** on), in the same words as the automation
  hotkey field, and offers **Use Ctrl+Shift+…** when that key is free (#8909). Rows whose
  binding the shell keeps carry the "Not in a focused terminal" note, which follows the
  pass-through switch.
