### Fixed

- System monitoring of a Windows host over SSH (Git Bash login shell) no longer shows a
  nonsense disk usage such as "Disk 26552424%": the disk figure is read correctly when the
  root filesystem's name contains spaces (`C:/Program Files/Git`). The status bar now shows
  "—" instead of any CPU, memory, disk or swap percentage outside 0–100 (#6391).
