### Fixed

- Agent updates: after an agent refuses an update (signature check failed, an older version, not
  allowed, no write access) or the new version does not start, the update strip under the agent
  row no longer offers the same update again (#7882). It names the refused version and offers
  one next step that can work: **Set up agent…**, or only **Dismiss** when the agent already runs
  a newer version. It offers updates again once another version is available. A refused
  downgrade or a missing permission no longer says to reconnect, which changed nothing.
- A full disk on the agent's host is named as such, says to free space before updating again,
  and no longer offers **Retry**. A missing write access points to an install path in the home
  folder.
- When an update rolled back or reports another version, its error offers **Export
  diagnostics…**, which bundles the agent's log; when the new version does not start, the error
  names where the log is on the host.
