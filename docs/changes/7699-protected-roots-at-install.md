### Changed

- Plugins: the install dialog now says before approval when a plugin asks for a folder termiHub
  never grants (such as `~/.ssh`, autostart or login-item folders, or termiHub's own install
  folder), names each folder with the reason, and offers no install action (#7699). Before, such a
  plugin could be approved and then failed to load.
