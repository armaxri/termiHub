### Changed

- Plugins: installing a plugin that asks for a folder termiHub never grants (such as `~/.ssh`,
  autostart or login-item folders, or termiHub's own install folder) is now refused by every
  install path, including updates and catalog installs, with the same reason the install dialog
  shows (#7715). Nothing is written to disk.
