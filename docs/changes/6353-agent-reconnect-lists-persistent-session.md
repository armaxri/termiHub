### Fixed

- Remote agents: after a reconnect, a persistent session that kept running on
  the agent now always shows under the agent again. Before, the agent could
  briefly mistake its own session check for another desktop holding the
  session and leave it out of the list until the next Refresh (#6353).
