### Fixed

- WSL: when termiHub cannot read the list of WSL distributions, the connection form no longer
  says that none are installed and no longer blocks Save (#8848). It names the reason (for
  example, the WSL service failed to start) and lets you type the distribution's name, so the
  connection can be saved and connected. Listing the distributions now gives up after 5 seconds
  instead of waiting on a stuck `wsl.exe`, so a slow WSL start no longer delays loading the
  connection types.
