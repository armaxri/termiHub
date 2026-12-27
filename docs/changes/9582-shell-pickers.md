### Changed

- Connection editor: a local connection's Shell and a Docker connection's Shell
  now use the same picker as the serial port, container and WSL fields. The local
  list shows the detected shells with the default marked, the program the picked
  shell runs, how many were found and a refresh button. For a shell termiHub did
  not detect, type its path into the same field: the separate "Custom..." entry
  and Shell executable path field are gone, the path is checked as you type, and
  saved custom shells open as before. A saved shell that is no longer installed
  says so instead of going missing. Docker's suggestions mark Auto as the
  default (#9582).
