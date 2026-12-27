### Fixed

- Quick connect (Recent ▸ Quick connect… and the Connections search's Connect to …) now signs in
  with SSH keys like a new saved SSH connection: the default identity files, or Settings ▸ Default
  SSH key, and Settings ▸ Default user (#9356). It used to send an empty password. A port outside
  1–65535 or a space in the host is refused with the reason under the field instead of becoming
  part of the host name, and a target with no user asks for `user@` or a default user instead of
  signing in with an empty user name.
