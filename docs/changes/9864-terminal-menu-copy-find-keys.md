### Changed

- Terminal: the right-click menu always starts with **Copy selection**. Without a selection it is
  off and says "Select text to copy", as Paste says why it is off. On a link, path or marked
  command the menu leads with that row's own copy instead, and Copy selection shows only while text
  is selected, so the menu still fits an 800x600 window whole.
- Terminal: **Open link** and **Open file** in the right-click menu show the faster path,
  `Cmd+click` on macOS and `Ctrl+click` on Windows and Linux.
- Terminal: **Find next in terminal** and **Find previous in terminal** step through the find bar's
  matches while focus stays in the terminal: `Cmd+G` / `Cmd+Shift+G` on macOS. Windows and Linux
  have no default key (those keys belong to the terminal's programs); bind one in Settings ▸
  Keyboard. A closed find bar opens on the first press.
