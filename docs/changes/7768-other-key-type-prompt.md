### Changed

- SSH host keys: when `known_hosts` records a host only with keys of another
  type, the **Host key changed** prompt now says that keys of a different type
  are already known for this host, as OpenSSH does, and names the recorded and
  the presented key type. The man-in-the-middle warning stays (#7768).
