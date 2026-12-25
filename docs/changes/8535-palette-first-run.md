### Changed

- Command palette: while no connection is saved, the list opens on **Get
  started**: New connection…, New terminal, New service…, Import from another
  tool…, Restore from backup… and, with experimental features on, New remote
  agent. Without a search the list shows only what can run here; a search still
  finds the rest with the reason it cannot run (#8535).
- Command palette: "Import from another tool…" and "Restore from backup…" are
  commands, opening Settings ▸ Import & migration and Settings ▸ Backup &
  restore. "New service…" picks what the new service does (#8535).
- Command palette search ranks commands, connections, tabs, services, agents
  and settings together by how well each matches: a match at the start of a
  word beats one inside a word, and scattered letters rank last. "theme" and
  "dark" find the Theme setting first, "help" and "docs" find Documentation,
  and "ssh" finds New connection…. Release notes are found by "changelog",
  Report a problem by "bug" or "feedback", About by "version" and the
  shortcuts by "hotkeys" (#8536).
