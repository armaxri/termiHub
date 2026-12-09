### Fixed

- Remote desktop: a desktop's tab now shows its state like a terminal's tab
  (connecting, reconnecting, connection failed, session ended), also in the
  tab list, so a background desktop that dropped is visible without clicking
  through. Once a session is not up, the status bar shows its state after
  `host:port` instead of the last resolution (#7112).
