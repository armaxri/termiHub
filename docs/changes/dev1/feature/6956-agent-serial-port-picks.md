### Added

- **Serial port not found** on an agent-hosted serial tab lists the agent host's ports as one-click
  **Use …** actions, the same USB device first when it was seen on that host earlier in the
  session. The chosen port reconnects the agent session; tick **Save the chosen port to the
  connection** to write it to the agent's saved connection (#6956).

### Changed

- An agent-hosted serial tab whose port is missing stops at **Serial port not found** at once
  instead of retrying the same port for about two minutes (#6956).
