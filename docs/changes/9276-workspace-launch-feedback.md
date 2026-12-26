### Fixed

- Workspaces: a launch now shows where it is. Only the launching row is marked **Launching** with
  a spinner, the status bar reads "Launching "name"…" for every launch, also from the command
  palette and `--workspace`, and the other rows' Launch says why it is disabled. A launch started
  during another one shows a notice that it was ignored, instead of doing nothing (#9276).
- Workspaces: the empty Workspaces view no longer offers **Save current layout** while only
  Settings tabs are open, matching the toolbar (#9277).
- Workspaces: a workspace that would open nothing (no tabs, or all its connections deleted) is
  marked with the warning mark. Launching it says why nothing opened and offers **Edit
  workspace** (#9277).
