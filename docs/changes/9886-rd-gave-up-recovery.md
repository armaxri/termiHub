### Fixed

- When a remote desktop (RDP/VNC) stops reconnecting after its last attempt, the "Session ended"
  screen now names why the attempts failed in plain words (the raw error stays behind Details) and
  offers Edit connection and, for a host that does not answer, Ping host after Reconnect, like the
  reconnecting screen and a terminal tab whose reconnect gave up (#9886).
