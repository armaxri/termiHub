### Fixed

- Startup recovery: after you close the "older than your data" dialog, termiHub
  no longer looks like a fresh install. The empty window and the Connections,
  Services and Workspaces lists say that their data was saved by a newer
  termiHub and is hidden in this version, with **Get the latest version**,
  **Show in folder** and **What happened?**, which reopens the dialog. The
  first-run welcome and its import offers no longer appear while connections
  are locked, and creating a connection, SSH tunnel, file server or workspace
  in a locked list is refused up front with the reason instead of failing on
  save (#9368).
