### Fixed

- Broadcast groups and "Open in termiHub" entries keep pointing at a connection
  after it is renamed or moved. Before, the next settings change could put the
  old name back, and the connection dropped out of its group (#7337).
- When the connections file is found damaged while termiHub is running, the
  message about it (and about the backup that was kept) appears at once. Before,
  connections could vanish from the list with no explanation until the next
  start (#7336).
- After a downgrade, an older termiHub no longer rewrites the list of saved
  passwords it keeps for the OS keychain in the older format (#7336).
