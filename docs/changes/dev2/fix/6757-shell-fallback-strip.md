### Added

- Local shells: when the starting directory is missing, a strip above the terminal now says so and
  names where the shell started. **Edit connection** opens the connection on its starting
  directory, or **Edit workspace** opens the workspace whose default directory it was. The strip
  can be dismissed, and it shows for shells on an agent too (#6757).
- Local shells: when the default shell cannot start, the failure screen has an **Open Settings**
  button that opens Settings ▸ General with the default shell picker focused (#6757).

### Changed

- WSL sessions and shells opened in an existing Docker container now say "Couldn't start the
  shell" instead of "Connection failed" when the shell cannot start (#6757).
