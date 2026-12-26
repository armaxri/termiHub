### Fixed

- Terminal: file paths in an SSH or agent tab to a Windows host are links too (#8975). `C:\x`,
  `C:/x` and Git Bash's `/c/x` open the remote file, and relative paths are read from the `C:/…`
  folder the shell reports. OSC 8 `file:///C:/…` links naming that host open the same way.
