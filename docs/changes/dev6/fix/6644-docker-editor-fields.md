### Fixed

- Docker connections: Image and Remove on exit now show only in New container
  mode. They no longer appear for an existing container or a Compose service,
  where termiHub never removes the container. Image is required in New
  container mode, so the editor names it under "Still needed" instead of
  failing at connect. The Shell placeholder now shows `/bin/sh`, the shell an
  empty field uses (#6644).
