### Fixed

- Connect: a serial port the system will not open now reads "No permission to
  open /dev/ttyUSB0" instead of "Connection failed". The hint leads (on Linux,
  the command that adds you to the dialout group) and the system's text moves
  behind **Details**. On macOS the hint no longer guesses that another program
  holds the port (#8754).
- Connect: a Docker or Podman image that cannot be pulled (a mistyped name or
  tag, or a private registry you are not signed in to) now reads "Couldn't get
  image “name”", with a hint to check the name and to sign in with
  `docker login` or `podman login`. **Edit connection** opens the editor on the
  Image setting. A registry that cannot be reached reads as an unreachable host
  (#8754).
- Connect: a WSL distribution that does not start in time now says so, notes
  that a first start can take a minute, and offers the `wsl -d <name>` command
  to see why it stalls. Before, it showed advice about the local shell setting
  (#8754).
- Connect: a Podman connection that times out now names Podman, not Docker
  (#8754).
