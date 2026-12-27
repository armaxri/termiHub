### Fixed

- Keyboard shortcuts: a key bound to a command that can't run right now, such as
  Leave workspace outside a workspace or Review plugin updates with none
  waiting, now says why in one short notice ("Leave workspace: you're not in a
  workspace") instead of silently doing nothing. The key and the command
  palette use the same availability check (#9653).
