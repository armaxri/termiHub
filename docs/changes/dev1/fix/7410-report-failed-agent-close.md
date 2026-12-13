### Fixed

- Remote agents: stopping a background session no longer reports it stopped
  when the agent refused the stop or never answered. The session stays listed,
  a message says it is still running, and Retry stops it on the agent. Closing
  the tab of a session on an agent likewise tells you when the agent did not
  confirm the close: the tab closes, and the session, which may still be
  running, is listed under the agent's Active sessions to stop there. A session
  that had already ended on the agent closes quietly as before (#7410).
