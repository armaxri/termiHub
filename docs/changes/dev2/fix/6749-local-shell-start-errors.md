### Fixed

- Local shells: a starting directory that does not exist no longer opens home silently on macOS
  and Linux, or fails with a raw "os error 267" on Windows. On every OS the shell starts in home
  and the terminal says so in a dim first line (#6749).
- Local shells: a missing or non-executable shell shows "Couldn't start the shell" instead of
  "Connection failed", with a hint that names the program and points at the connection's Shell
  setting or the default shell in Settings ▸ General. Edit connection opens the shell field
  (#6749).
