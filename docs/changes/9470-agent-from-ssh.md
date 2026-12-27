### Added

- Remote agents: a saved SSH connection's row menu (right-click and "…") offers
  **Use as remote agent…**, and the command palette offers **Use SSH connection as
  remote agent…**. Either opens New remote agent filled with the connection's host,
  port, user, sign-in method, key path and shared credential, so only a name is left
  to type. The agent gets its own copy, and its editor says where it came from.
  Passwords are never copied. A connection that goes through a jump host or proxy
  says the agent connects to its host directly (#9470).
- Remote agents: the remote agent editor has **Fill from ~/.ssh/config…** beside
  Host, the same control the SSH editor uses (#9470).

### Fixed

- Connection editor: **Fill from ~/.ssh/config…** now shows the imported host, user
  and port in the form; before, the fields kept their old values (#9470).

<!-- system-test-gap: #9490 real-app test of Use as remote agent… and the agent editor's ~/.ssh/config import -->
