### Fixed

- SSH: a session no longer freezes when input is typed or pasted faster than
  it is sent while the host echoes it back. termiHub kept sending without
  reading the host's output, and once the SSH library's queue for that output
  was full, neither side moved on.
