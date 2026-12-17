### Fixed

- The **Unverified** agent badge now clears after every update that installs a signature-verified
  agent: an update the agent applies once its sessions close, the agent's own self-update, and a
  verified update from a dev build. An unsigned dev-build update keeps the badge (#7810).
