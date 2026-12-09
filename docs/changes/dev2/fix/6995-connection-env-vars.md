### Fixed

- Connection editor: a connection's environment variables (local shell, WSL,
  Docker) now use the workspace editor's rows. Each row has labelled Name and
  Value fields; an invalid name (empty, with spaces or `=`, starting with a
  digit) or a duplicate is marked on its row and blocks Save. A name that looks
  like a secret is flagged, the list notes that values are stored in plain
  text, and a local shell's list says it overrides a workspace variable of the
  same name. A row added and left blank is no longer saved. A local shell or
  WSL session skips a stored variable with an invalid name, with a warning in
  the log, instead of passing it on (#6995).
