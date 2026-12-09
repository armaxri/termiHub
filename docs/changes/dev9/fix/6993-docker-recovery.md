### Fixed

- Docker / Podman: a connection that attaches to a stopped container now offers
  **Start container and connect** on its failure screen. termiHub starts the
  container, then attaches; when the engine refuses the start, the screen says
  "Couldn't start the container" and shows the engine's reply (#6993).
- Docker / Podman: an unreachable runtime is named after the runtime the
  connection uses ("Podman is not running", or "Docker or Podman is not
  running" when it detects), and on macOS and Windows a Podman connection gets
  the `podman machine start` command to copy. The connection editor's container
  picker says the same and keeps the engine's text behind Details (#6993).
