### Fixed

- Notifications: a button that takes you somewhere is now always the link under
  the message, never the grey action button: Reveal in Finder on a finished
  download and on saved diagnostics, Show on a saved workspace, Show plugin on a
  blocked plugin request, Show in Trash, Show monitor on a monitor that went
  down, Show in Keyboard after a restore, Show error on an agent's failed
  connect, and Show tab on a partial restore (#9226).
- Remote agents: "Couldn't connect" from the command palette or Favorites now
  offers Retry, with Show agent as its link. A failed Retry replaces the
  notification instead of adding another (#9226).
