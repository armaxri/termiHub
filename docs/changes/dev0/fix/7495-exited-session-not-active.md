### Fixed

- Agents: a persistent session whose shell exited no longer stays under
  "Active sessions". It moves to the "Session ended" group, reads "Process
  exited" like its tab, and "Open in a tab" brings that tab forward (#7495).
- Status bar: the "∞ N in background" count no longer counts a persistent
  session whose process exited (#7495).
