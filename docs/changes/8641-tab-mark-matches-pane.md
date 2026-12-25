### Fixed

- Tabs: a terminal tab's status mark now says what its pane says. A tab
  another window took over shows the take-over mark and names that window,
  not a green "Connected"; an agent session retrying its first connect reads
  "Reconnecting", not "Connection failed"; a tab waiting for its agent reads
  "Connecting"; a tab restoring its background session reads "Restoring
  session"; and a lost session reads "Session lost", not "Session ended". The
  command palette's open tabs, the agent's session rows and the "N more"
  button follow the tab (#8641).
