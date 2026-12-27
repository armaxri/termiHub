### Fixed

- Connection editor: the local Shell field names the picked shell as its list
  does ("Git Bash", "PowerShell 7"), not by its id (`gitbash`, `pwsh`). A typed
  path still shows exactly as typed, and a typed shell name is saved as that
  shell (#9654).
- Connection editor: an empty local Shell now means the default shell, as an
  empty Docker Shell means Auto. The field says which shell that is
  ("Default (Zsh)"), Save is no longer blocked by "Shell is required", and the
  default shell is saved for it (#9654).
