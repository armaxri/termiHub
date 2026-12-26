### Fixed

- Open ports: a list that could not see everything now says so. On macOS,
  where only your own ports can be listed without administrator rights, an
  amber notice says the system's and other users' ports are missing and how to
  see them (from an agent whose user has those rights). On Linux, where other
  users' processes cannot be read, the notice says how many ports have a
  hidden process, and each blank PID and Process cell explains why.
- Open ports: the footer no longer counts a partial list as complete
  ("5 listening ports (only yours)", "3 listening ports (2 processes
  hidden)") and uses a real plural instead of "port(s)".
