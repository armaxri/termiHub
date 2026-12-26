### Fixed

- After a toast with a button, such as **Undo**, a screen reader now hears the key that jumps
  straight to it: `Ctrl+Shift+F8` (`Cmd+Option+T` on macOS). It used to name `Ctrl+F6`, which
  steps to the next region and, from a sidebar, landed in the terminal area first.
- **Reset to default** and **Reset this page** in Settings are spoken once, by their Undo
  toast, instead of twice.
