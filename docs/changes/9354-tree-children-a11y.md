### Fixed

- Sidebar: the Remote agents, Connections and Favorites trees no longer break for screen
  readers (#9354). A row's star and Connect button are pointer-only, like its "…"; the row
  menu adds or removes the favorite and connects. An agent's loading, empty, load-failed,
  not-connected, no-match and stalled-setup lines are read with the agent's row, and its
  menu lists the stalled setup's Show setup and Cancel setup. The selection count line in an
  agent's tree is hidden; its rows say they are selected and Escape clears them.
