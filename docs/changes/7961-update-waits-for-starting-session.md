### Fixed

- Remote agents: an agent update asked for while a session on that agent is
  still starting now waits for that session like for any open one. Before,
  the agent restarted at once and the tab that was connecting lost its session
  (#7961).
