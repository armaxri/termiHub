### Changed

- Deleting a connection, or a selection of connections, now shows an Undo toast for 10 seconds,
  like deleting a folder. Undo brings the connections back exactly, with their folder, order and
  saved credentials; nothing is removed until the toast ends (or the app quits). Deleting several
  connections, or one that other connections use as a jump host or file route, still asks first.
  A single plain delete asks unless "Don't ask again" was ticked (#6837).
