### Fixed

- SSH: with **Command marks (shell hook)** on, a host whose login shell is dash or another
  plain `sh` no longer shows the typed setup line or waits for it to finish (#9524). The
  hook now runs only under bash or zsh, and the line ends with a mark every POSIX shell
  prints. Docker sessions type the same line.
