### Fixed

- Services: **Undo** of a deleted SSH tunnel puts it back at its place in its group and folder,
  with its chained hop, instead of at the end of the group. A tunnel or file server that was
  running when it was deleted starts again on **Undo**, and both show the same "Deleting …" and
  "Deleted …" notifications (#9553).
