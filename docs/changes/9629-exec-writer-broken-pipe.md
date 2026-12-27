### Fixed

- Docker: copying a file into a read-only container folder now always fails at once with
  "Permission denied". Before, the copy sometimes failed with an unexplained error and was retried
  three times, when the container's write command exited before the first bytes reached it
  (#9629).
