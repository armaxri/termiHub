### Added

- Settings ▸ Import & migration ▸ From another tool can now import saved PuTTY sessions: SSH (user,
  port, key file, SOCKS/HTTP proxy, SSH jump host), Telnet and Serial, plus the SSH host keys PuTTY
  accepted (opt-in). On Windows they are read from this computer, and the section says "Found N
  PuTTY sessions on this computer." and moves to the top; on any computer you can pick a `.reg`
  export instead. Passwords are never imported (#6583).
