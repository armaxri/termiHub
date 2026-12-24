### Fixed

- Terminal: the first scroll after a text size change moves from where the terminal was (#8515).
  Scrolled up into the history, a mouse wheel tick, a jump to a command mark or search result, or
  a jump to the latest output used to land dozens of lines off after the text size changed.
