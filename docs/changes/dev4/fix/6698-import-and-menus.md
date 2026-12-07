### Fixed

- Import: importing the same `~/.ssh/config` again no longer adds "web (2)" copies. Hosts
  already in the target folder (same Host alias, or the same user, host, port and jump chain)
  are marked and skipped while "Skip hosts already present in the target folder" is on. Every
  host now starts selected, and a line says what Import will add (#6698).
- Import: the inventory onboard preview counts only the hosts it will add and marks the ones
  already in the folder as skipped; the Add button matches (#6698).
- File browser: the path bar keeps its "…" fold beside a long current folder, so the hidden
  parent folders stay one click away (#6698).
- File browser: the "…" menu names its two terminal commands by direction ("Show the
  terminal's folder here", "Switch the terminal to this folder"), and "Show hidden files"
  shows an empty check box while off (#6698).
- Settings ▸ Keyboard: changed shortcuts are marked "Custom", a line explains the row states,
  and the clear button reads "Clear" (#6698).
- VNC and RDP editor: with "Use SSH tunnel" on, a note under Host and Port says they name the
  server as seen from the SSH server (#6698).
