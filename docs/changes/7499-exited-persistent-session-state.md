### Fixed

- Agents: a persistent session whose process exited on the agent is now reported
  stopped by the desktop, so the "∞ N in background" count and the sidebar drop
  it even after its tab is closed. The agent marks it `exited` and removes it
  from its saved state, so a restarted agent no longer lists it (#7499).
