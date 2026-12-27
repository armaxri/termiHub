### Changed

- Transfer progress no longer updates a second, per-window copy of the transfer
  list in each window. Every transfer view already reads the shared transfer
  list, so a busy transfer now redraws less of the app (#9440).
