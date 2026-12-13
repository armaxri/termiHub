### Fixed

- Pressing Stop on a server or HTTP monitor that a remote agent is still
  starting now reaches the agent at once: the row reads stopped as soon as the
  agent confirms, instead of waiting for the start to finish or time out.
