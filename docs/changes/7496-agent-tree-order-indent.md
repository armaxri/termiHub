### Fixed

- A remote agent's saved connections keep their order across refreshes. Folders and connections
  are sorted by name at every level instead of changing order each time the list reloads (#7496).
- A remote agent's root connections line up with its root folders, so they no longer look like
  children of the folder above them. An expanded empty folder on an agent now says it is empty
  (#7496).
