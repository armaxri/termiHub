### Fixed

- Workspaces: two workspaces can no longer share a name. Renaming a workspace in the list, or
  saving it in the workspace editor, refuses a name another workspace already has, ignoring case
  and spaces around it, and says "A workspace named “Ops” already exists." The editor shows it on
  the Name field and keeps Save unavailable until the name is free, the same as for connections
  (#8955).
