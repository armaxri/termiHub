### Fixed

- File copies: copying a file onto one that already exists on this computer (a drop onto the
  local pane or a local paste), or between two sessions, now replaces it only when you confirmed
  Replace. Otherwise the copy is refused with "already exists" and the file is left as it was,
  also for a name in another case on a case-insensitive disk and after a retry or a restart, and
  a drop refused this way asks again (#7743).
