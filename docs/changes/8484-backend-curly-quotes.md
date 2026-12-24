### Changed

- Error and status messages from the backend now quote names with curly
  quotes, like the rest of the app: “/dev/ttyUSB0”, “Ubuntu-22.04”, “web”.
  This covers connect failures (serial, Docker, WSL, jump hosts, host lookup),
  network tool input errors, imports, backup and restore, shared credentials,
  workspaces and local programs (#8484).
