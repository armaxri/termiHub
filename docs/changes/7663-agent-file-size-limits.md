### Fixed

- Remote agent: opening or saving a large file on an agent-hosted connection no longer drops
  the agent connection or hangs (#7663). Files over 8 MiB open, and files over 640 KiB save,
  in slices; a file too large to open shows "the file is too large to open here" in place
  instead of disconnecting every terminal on that agent. A save the agent cannot take fails
  at once as too large instead of after a 60-second wait. The agent now refuses to read
  device files and named pipes such as `/dev/zero` instead of running out of memory or
  hanging.
