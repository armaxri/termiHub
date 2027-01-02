### Fixed

- Monitors: a new HTTP monitor whose agent is offline and so did not start now
  reads like every other monitor on an offline agent. Its page and sidebar row
  say "Offline" and name the agent, Connect agent is the next step, and Start
  is held back until the agent is connected. The saved line and the reason use
  the same tone. Before, it read "Not started" in the failure tone and offered
  only a Start that the agent refused again (#10222).
