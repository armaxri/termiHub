### Fixed

- Remote desktop: after a timed-out or unreachable connect, Enter now retries
  instead of opening Ping host, which moved after Retry. On "Session ended",
  Reconnect is the primary, focused action. Every ended session has the one
  heading "Session ended" with a plain cause line under it: the server's
  reason, "The server closed the connection.", or "You disconnected this
  session." after your own Disconnect (#7113).
