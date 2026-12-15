### Added

- Plugins: a manifest can declare folders the plugin may only read, in `filesystemReadPaths`
  (#7698). termiHub serves reads, file details and listings there and refuses every write. The
  install dialog and the plugin details mark these folders **Read-only**, and an update that turns a
  read-only folder writable asks for consent again.
