### Fixed

- Remote agents with self-update enabled no longer install an agent release
  again after it failed to start and was rolled back, so connected clients no
  longer see a needless restart every day. A later release is still installed,
  and an update you start from the desktop still installs the release (#7702).
