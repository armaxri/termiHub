### Changed

- Workspaces and "Restore last session": a file transfer view paired with a
  saved connection keeps that pairing across a restart. It comes back waiting
  for the connection, with a Connect button, and pairs with it as soon as a
  session of that connection is connected. A network tool tab that ran on an
  agent still runs on that agent after a restart. If the connection or the
  agent no longer exists, the tab is named in the restore notice instead of
  being opened unpaired or running on this computer. Only the connection, the
  directories and the agent are saved, never a session or a result (#7071).
