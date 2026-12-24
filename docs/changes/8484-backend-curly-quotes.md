### Changed

- Error and status messages from the backend now quote names with curly
  quotes, like the rest of the app: “/dev/ttyUSB0”, “Ubuntu-22.04”, “web”.
  This covers connect failures (serial, Docker, WSL, jump hosts, host lookup),
  network tool input errors, imports, backup and restore, shared credentials,
  workspaces, local programs and remote-desktop connect errors (#8484).
- Keyboard settings: the notice for a shortcut that another action already
  uses quotes both names with curly quotes too: “Ctrl+Tab” is already used by
  “Next tab” (#8484).
