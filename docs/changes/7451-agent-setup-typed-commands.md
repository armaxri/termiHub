### Fixed

- Agent setup on a Linux or macOS host no longer types its commands into your
  login shell. A question that shell asks at login, such as the oh-my-zsh
  update prompt, used to swallow the first character, so a successful setup
  showed "command not found: cho" and a red mark. The setup tab now runs a
  plain `sh` for the install, so nothing at login can read what setup types,
  and the tab shows only the setup's own commands and output.
