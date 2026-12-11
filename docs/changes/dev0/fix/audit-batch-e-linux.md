### Fixed

- Linux AppImage: local terminals, VS Code, the file manager, Docker and
  Podman, and programs an automation runs no longer inherit the AppImage's
  private library, Python and GTK settings. `python3` starts again inside a
  termiHub terminal, and host programs use the system's own libraries and
  theme (#7305).
