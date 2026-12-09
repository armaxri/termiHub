### Added

- On Windows, the local file browser and the transfer view's local pane start their path bar
  with a "This PC" drive menu: it lists every drive (local disks, USB sticks, mapped network
  drives) with its label, and picking one opens it (#7185).

### Fixed

- On Windows, files and folders with the hidden attribute (`NTUSER.DAT`, `AppData`,
  `desktop.ini`) are now treated as hidden like dotfiles: dimmed in the list, and left out
  when "Show hidden files" is off (#7185).
