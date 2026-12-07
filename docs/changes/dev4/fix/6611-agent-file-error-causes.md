### Fixed

- File operations in a session hosted by a remote agent now say why they
  failed, as they do for a direct connection: a full disk, a folder where a
  file was expected, a file too large to open and an operation that timed out
  on the agent host each get their own message instead of a generic failure.
  The agent needs this release too; an older agent still shows the generic
  message.
