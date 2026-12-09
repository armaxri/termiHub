### Fixed

- Docker / Podman: a new-container connection now uses the cached image and
  pulls only when the image is missing, so it connects offline or with the
  registry unreachable. A pull shows as its own "Pull image" step with a
  download and layer progress line, and keeps the connect alive while it makes
  progress, so a long first pull is no longer cut off at the connect timeout.
  An image without a tag pulls `latest` only (#6994).
- Docker / Podman: an empty Shell field now runs bash when the container has
  it, else sh, instead of always `/bin/sh` (on Debian and Ubuntu images that is
  `dash`, without history or completion) (#6994).
