### Fixed

- Log Viewer Copy entry, Copy all logs and Save logs, and Settings "Copy debug info" now mask
  host names, IP addresses, usernames and home paths as well as secrets, the same as Export
  diagnostics. The debug info shows the log file under `~` instead of a path with your OS
  username, and every one of these says what is masked in the same words (#7017).
