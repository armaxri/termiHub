### Changed

- A rejected sign-in now names itself like every other connect failure: the
  failure screen reads "Sign-in rejected", or "Key not accepted" when the SSH
  server refused the key, instead of "Connection failed". This holds for SSH,
  Telnet, FTP, RDP and VNC tabs, and for an agent connection.
- After a rejected sign-in, "Update credentials" now leads the one action row,
  ahead of Retry and Close tab, instead of sitting on a row of its own. Once
  the form is open, its "Reconnect" is the only retry button, and the form
  keeps the screen's centred column instead of spanning the whole tab.
