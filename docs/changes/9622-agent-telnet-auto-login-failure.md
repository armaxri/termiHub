### Fixed

- Agent: a telnet session on a remote agent whose auto-login is rejected, or whose login prompt
  does not appear in time, now shows the auto-login failure strip, as a direct telnet session
  does (#9622). A desktop that re-attaches to the session afterwards is told again.
