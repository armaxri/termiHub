### Changed

- A remote agent's header in the Connections sidebar marks an update that is available or waits
  with the same amber dot as a plugin with an update, the status bar and the gear, not the warning
  sign; the warning sign stays for an unverified install. An agent that must be updated before it
  works ("Update required") shows the red failure sign on its row, as its version badge does
  (#8256).
- A failed remote agent's menu now says "Reconnect" with the same glyph as its row's action, and
  every agent menu lists the row's action first ("Set up agent…" first for a host without an
  agent) (#8257).
