### Fixed

- Swiss German (and other layouts where "+" needs Shift on a digit key): Ctrl++, pressed as
  Ctrl+Shift+1 (Cmd+Shift+1 on macOS), now increases the terminal text size like Ctrl+- and
  Ctrl+0. Increase interface size has no natural key there; use Ctrl+Shift+Numpad +, the command
  palette or a rebind (#6782).
- French AZERTY (Windows/Linux): decrease interface size has no natural key, because
  Ctrl+Shift+6 stays with the terminal for Ctrl+^. The docs and the interface size hint now say
  so and point to Ctrl+Shift+Numpad -, the command palette or a rebind (#6783).
