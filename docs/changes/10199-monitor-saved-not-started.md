### Fixed

- Monitors: a new HTTP monitor whose agent refuses to start it (the agent is
  offline, or turns the start down) now opens as saved, with "Saved, but not
  started" and the agent's reason. Before, the form said the monitor could not
  be saved although it was listed, and each Retry saved another copy (#10199).
