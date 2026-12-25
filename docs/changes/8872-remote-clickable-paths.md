### Added

- Terminal: file paths in SSH and agent tabs are links too. `Cmd`+click (macOS) or `Ctrl`+click
  (Windows, Linux) on `src/main.rs:42:7` opens the remote file in termiHub's editor at that line,
  through the session's own file access. Relative paths are read from the folder the remote shell
  reports; without it only absolute paths are links. OSC 8 `file://` links naming the remote host
  open the same way (#8872).
- Terminal: a folder path or OSC 8 folder link opens the file browser at that folder, in local and
  remote tabs. Right-click a path for **Reveal in file browser** (#8872).

<!-- system-test-gap: #8940 resolution, remote stat and open, folder reveal and the menu row are covered by vitest; a live-app SSH run is still to write -->
