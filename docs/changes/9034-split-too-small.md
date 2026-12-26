### Fixed

- Split views: a panel too small to split is now caught before you try. Split
  right and Split down are judged by the panel's real width and height, so a
  tall, narrow panel can still split down. The toolbar buttons, the terminal
  menu and the command palette turn off a split the panel has no room for and
  say why ("This panel is too narrow to split right"), and a dragged tab no
  longer shows an edge drop zone for a split the drop would refuse. A split
  key pressed anyway shows "This panel is too small to split" with an Even out
  panels action, in place of the old "Pane too small to split further" error
  (#9034).
