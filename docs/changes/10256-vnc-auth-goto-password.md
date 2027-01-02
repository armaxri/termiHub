### Fixed

- Connections: a rejected sign-in on a connection with no user name, such as a
  VNC server that signs in with a password only, now offers "Go to Password".
  Before, it pointed at the empty Username field (#10256).
