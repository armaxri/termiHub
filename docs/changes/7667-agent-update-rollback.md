### Fixed

- Remote agents: when an agent update installs a new version that does not
  start, the previous agent is put back. A new version that cannot start at
  all is caught before the agent restarts on it. One that crashes while
  starting up is replaced by the previous version on the next connect, and
  a later deploy from the desktop also finds and restores the previous agent
  (#7667).
