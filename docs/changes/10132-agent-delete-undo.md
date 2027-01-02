### Changed

- Deleting a remote agent now works like deleting any other saved item (#10132): the agent hides
  at once and the toast offers Undo, which brings the agent back with its saved connections and
  folders. It is removed only when the Undo window ends. A connected agent still always asks;
  a disconnected one asks with "Don't ask again". Stop and delete keeps its own confirm; the
  sessions it stops cannot come back, and its toast says so. The confirm now also says that the
  connections saved on the agent stay on its host and come back if the agent is added again.
