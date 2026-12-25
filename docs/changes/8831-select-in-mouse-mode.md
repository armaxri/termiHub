### Fixed

- Terminal: on macOS, text can be selected again while a program uses the
  mouse (tmux, vim, htop): hold Alt (Option) while you drag. Shift+drag still
  does this on Windows and Linux. The first time a program in a tab turns
  mouse reporting on, a short note in the terminal's corner names the key to
  select with and says that Shift+right-click opens the terminal menu (#8831).
