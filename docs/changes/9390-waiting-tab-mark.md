### Fixed

- A tab whose serial device is unplugged no longer reads "Reconnecting", and a tab waiting for its
  agent no longer reads "Connecting". Both now show a steady waiting mark named as their pane names
  it: "Waiting for <device>" or "Waiting for agent". The tab list, the command palette's open tabs
  and the agent's session rows show the same mark.
