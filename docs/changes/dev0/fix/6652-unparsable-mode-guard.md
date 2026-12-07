### Fixed

- Change permissions no longer starts from `000` when a file's permissions cannot be read. The
  dialog shows the raw string, keeps the checkboxes and Apply disabled, and applies only a
  full octal mode you type in (#6652).
