### Fixed

- Status bar: Docker and Podman tabs now get a session chip, like every other session type
  (#10267). It names the runtime and what the shell runs in, as the connect screen does:
  "Docker: shop-web-1" for a container, "Docker: shop/web" for a Compose service, the image
  for a new container, and "Podman: …" on Podman. Its tooltip adds the shell, the user, the
  start directory and, for a container on a remote agent, the agent. While the session is down
  the chip greys and says so ("Process exited", "Reconnecting"), as the other session chips do.
