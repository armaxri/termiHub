### Changed

- Workspaces and "Restore last session": an editor tab showing a file on a
  remote session now comes back after a restart instead of being named in the
  restore notice. It waits for its saved connection, with a Connect button,
  and loads the file as soon as a session of that connection is connected. A
  file that no longer exists on the remote is named in a notice and its tab is
  not opened empty. Only the connection and the remote path are saved, never
  the file content (#7070).
