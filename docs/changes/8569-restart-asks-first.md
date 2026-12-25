### Fixed

- **Restart to update** (the update popup, Settings ▸ Updates and the "Update downloaded" toast),
  **Restore and restart** and **Undo and restart** no longer end local shells, serial sessions
  and unsaved editors without a word. When something would be lost, termiHub first shows the
  same list a quit shows, in every window, worded for the restart; **Cancel** keeps everything
  open and installs or restores nothing. With only background sessions or nothing open, the
  restart happens straight away.
