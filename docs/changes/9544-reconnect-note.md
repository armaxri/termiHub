### Changed

- Remote desktop: when an RDP or VNC session drops on a connection with Auto-reconnect off, the
  "Session ended" screen now says so, with the same **Turn on auto-reconnect…** link the
  terminal's strip has. When termiHub retried until it gave up, both the remote desktop and the
  terminal now say "termiHub tried N times and stopped", and the remote desktop keeps the last
  error behind **Details** (#9544).
