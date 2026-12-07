### Fixed

- Switching tabs, selecting connections and dragging in the connections sidebar no longer slow
  down with hundreds of connections in one folder: only the rows that change are redrawn, and each
  folder's names are cut once instead of every name against every other on each redraw (#6585).
