### Fixed

- A failed connection now shows what went wrong in the backend's own words,
  without stacked "Failed to spawn terminal: Spawn failed:" prefixes. The same
  applies to the reason shown for a tunnel that did not start.
- Attaching a Docker connection to a missing container now shows the
  "Container not found" hint. A stopped container shows "Container not running"
  with a hint to start it.
- When Docker (or Podman) is not running, the connection screen says so
  ("Docker is not running") and tells you to start it and retry. The technical
  text stays available under Details.
