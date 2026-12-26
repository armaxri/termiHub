### Fixed

- Workspaces: double-clicking the active workspace (or pressing Enter on it, or choosing its first
  menu item) no longer launches it again and ends every session. It shows its tabs instead. Once
  its tabs differ from the saved workspace, **Revert to saved…** reopens it as saved, after a
  confirm that says how many sessions end (#9152).
- Workspaces: **Save current layout** is disabled while no tab is open, with the reason, instead
  of saving a workspace with nothing to launch (#9152).

### Changed

- Workspaces: **Open in new window** opens a workspace in a new window and keeps the open tabs
  and their sessions running. It is in each workspace's right-click menu, on **Alt+Enter** in the
  command palette, and in the launch confirm, where it is the main choice while live sessions
  would end (#9152).
