### Changed

- Workspaces: after importing a workspace whose tabs carry commands or connections, the notice is
  a short warning ("2 tabs wait for your confirmation before they run or connect.") with
  **Review…**, which opens the workspace editor at **Imported commands and connections** (or the
  workspace list when several workspaces were imported). It no longer lists every tab in the
  toast, and one tab no longer reads "1 imported tab carry" (#8545).
- Workspaces: an imported tab that points at a connection that does not exist here is reported
  in plain words, naming the workspace and the connection (#8545).
- Workspaces: a workspace whose imported commands or connections still wait for confirmation
  carries the **Blocked** mark in the sidebar until all are confirmed (#8545).
