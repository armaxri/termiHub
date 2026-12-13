### Fixed

- After an agent reconnects, a re-attached tab shows the host's CPU, Mem and
  Disk chips in the status bar again, and its Files sidebar works again.
  Before, the re-attach forgot what the session could do, so the chips
  disappeared without a word.
- A session that keeps running on the agent after you disconnect the agent is
  now linked to its tab under "Active sessions". The row shows a disconnected
  marker while the tab is disconnected, and clicking it brings that tab
  forward, where Reconnect resumes the session.
