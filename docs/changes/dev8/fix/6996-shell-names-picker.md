### Changed

- Shells now have the same names everywhere: the connection editor's Shell
  list and the Session Picker ("Open in termiHub") show "Git Bash",
  "PowerShell 7" and "Command Prompt", as Settings already did, instead of
  `gitbash`, `pwsh` and `cmd` (#6996).
- The Session Picker preselects the shell chosen in Settings ▸ General ▸
  Default shell and marks it "(default)". A new local shell connection also
  starts on that shell (#6996).

### Fixed

- The Session Picker no longer hides Docker or Podman when it is installed but
  not running. It shows a disabled "Docker — not running" or "Podman — not
  running" row instead (#6996).
- The Session Picker no longer says "No spawn targets were found on this
  host." while it lists Docker or Podman rows (#6996).
