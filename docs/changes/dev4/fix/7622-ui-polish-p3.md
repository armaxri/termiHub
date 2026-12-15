### Fixed

- A serial session on a remote agent whose reconnect you stopped no longer stays
  under the agent's "Active sessions", and its tab shows the same "Session
  ended" strip (cause line, Reconnect and close) as an SSH or telnet tab.
- The agent setup tab's strip heading names the agent's state while it
  reconnects ("Agent installed · Reconnecting"), and the tab spins instead of
  keeping the green check.
- The restore preview says once what ticking Settings does, and credentials the
  backup holds none of count among the empty kinds instead of a ticked row.
- The import preview shows the folder of missing key files on its own line, cut
  in its middle, with the full path in a tooltip.
- The file browser's "…" menu groups its two terminal-folder commands under
  "Terminal": "Go to the terminal's folder" and "cd the terminal here".
- The remote desktop's unavailable Files button stays reachable with the
  keyboard and says why it is unavailable on focus and to screen readers.
