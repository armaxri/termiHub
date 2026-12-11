### Fixed

- `termihub install-shell-integration` and `termihub uninstall-shell-integration`
  no longer change the settings while termiHub is running. The running app
  would have overwritten the change on its next save. The command now changes
  nothing, exits with an error and tells you to use Settings in the running
  app. Commands that only read, such as `--list-workspaces`, still work while
  the app runs (#7336).
