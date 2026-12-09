### Fixed

- Connections: a connection's Log to file, log timestamps, line height and
  syntax-highlighting settings now apply to its tab. Before, only the font,
  scrollback, cursor and line-ending settings reached the tab, so logging
  never started on its own and the highlighting override was ignored. Tabs
  restored from a workspace or the last session, and tabs moved to another
  window, keep these settings too (#7132).
