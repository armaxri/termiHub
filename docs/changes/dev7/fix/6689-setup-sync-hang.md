### Fixed

- Remote agent: setting up an agent on a macOS host no longer hangs forever at
  "Copying the new agent". The setup no longer flushes every disk of the host,
  and a disk flush that stalls on a Linux host can no longer stop the setup
  either: after 20 seconds it reports the stall and continues (#6689).
