### Changed

- SSH host keys: when a connection is refused because its host key is marked
  `@revoked` in `known_hosts`, the failure screen now shows which key was
  refused: its type and SHA-256 fingerprint, with a button to copy the
  fingerprint for the server's administrator. Edit connection is now a
  secondary action. The same key shows in the file-browser tab, the Services
  list and the agent's error dialog (#7859).
