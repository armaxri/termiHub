### Fixed

- Remote agents: an update downloads and verifies the new agent before it
  stops the running one, so a failed download, a refused signature or a
  cancel leaves the agent running. This is the update every Windows host
  uses. The Update agent dialog reports success only when the agent then
  reports the expected version, and says so in place when it does not
  (#7668).
