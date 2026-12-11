### Fixed

- Linux AppImage: local terminals, VS Code, the file manager, Docker and
  Podman, and programs an automation runs no longer inherit the AppImage's
  private library, Python and GTK settings. `python3` starts again inside a
  termiHub terminal, and host programs use the system's own libraries and
  theme (#7305).
- Linux (XFCE): registering "Open in termiHub" can no longer wipe your own
  Thunar custom actions. A `uca.xml` that termiHub cannot read completely (not
  UTF-8, or cut off) now stops the registration with an error and stays
  untouched, and the file is replaced in one step instead of being rewritten
  in place (#7316).
