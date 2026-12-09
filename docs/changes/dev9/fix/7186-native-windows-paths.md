### Fixed

- On Windows, Copy path, the path bar's tooltip and the path editor now show and copy local
  paths with native backslashes (`C:\Users\me`, `\\wsl$\Ubuntu`), so a copied path works in
  `cmd.exe` and Windows dialogs. The path editor accepts either separator (#7186).
