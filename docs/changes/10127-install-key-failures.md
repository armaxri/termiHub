### Fixed

- SSH keys: "Install on server…" now tells its failures apart. A wrong password
  asks again in the same words as the connect screen. A server that doesn't
  accept password sign-in ends on Copy public key instead of asking for the
  password over and over. Other failures, such as an unreachable host or a
  host key that was not accepted, get the same heading and hint as on the
  connect screen, with the server's own words under Details. The "Key not
  accepted" screen now offers Install on server… beside Copy public key, and
  after an install its Close becomes Reconnect (#10127).
